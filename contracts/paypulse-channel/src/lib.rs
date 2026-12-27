#![no_std]

//! PayPulse streaming payment channels for Stellar Soroban.
//!
//! One deployed contract holds many unidirectional channels (buyer -> provider).
//! The buyer locks a deposit and signs cumulative off-chain commitments
//! ("vouchers") with an Ed25519 key bound at open. Only the provider can redeem
//! them, so a buyer can never close early on a stale or zero commitment.
//!
//! Safety model (aligned with `stellar-experimental/one-way-channel`):
//! - `settle` / `close_cooperative`: provider-only, verifies the buyer's
//!   commitment, pays only the difference above what was already withdrawn.
//! - `close_timeout`: once `expiry_ledger` passes, anyone can return the
//!   unredeemed balance to the buyer. The provider must redeem before expiry.
//! - The commitment key cannot be rotated after open.
//! - The admin and token allowlist are fixed in the constructor, so nobody can
//!   front-run initialization.

use soroban_sdk::{
    contract, contracterror, contractimpl, contracttype, symbol_short, token, xdr::ToXdr, Address,
    Bytes, BytesN, Env, Vec,
};

/// Domain separator for commitment payloads.
/// Canonical payload (115 bytes):
///   "PAYPULSE_V2"                 (11 bytes)
///   || network_id                 (32 bytes, SHA-256 of the network passphrase)
///   || contract address as ScVal  (40 bytes XDR, binds the commitment to this contract)
///   || channel_id                 (u64 big-endian, 8 bytes)
///   || cumulative_amount          (i128 big-endian, 16 bytes, token base units)
///   || nonce                      (u64 big-endian, 8 bytes)
const VOUCHER_DOMAIN_PREFIX: &[u8] = b"PAYPULSE_V2";

/// Storage lifetime bump (~30 days at ~5s/ledger).
const LIFETIME_THRESHOLD: u32 = 17_280;
const BUMP_AMOUNT: u32 = 518_400;

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum Error {
    InvalidAmount = 1,
    InvalidExpiry = 2,
    ChannelNotFound = 3,
    ChannelNotOpen = 4,
    AmountExceedsDeposit = 5,
    InvalidNonce = 6,
    ChannelNotExpired = 7,
    TokenNotAllowed = 8,
    SameParty = 11,
    AmountBelowWithdrawn = 12,
    ChannelExpired = 13,
}

#[contracttype]
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum ChannelStatus {
    Open = 0,
    ClosedCooperative = 1,
    ClosedTimeout = 2,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Channel {
    pub id: u64,
    pub buyer: Address,
    pub provider: Address,
    pub token: Address,
    /// Total deposited (initial deposit plus top-ups).
    pub deposit: i128,
    /// Cumulative amount already paid to the provider.
    pub settled_amount: i128,
    /// Amount returned to the buyer at close.
    pub refunded_amount: i128,
    /// Highest commitment nonce redeemed so far.
    pub nonce: u64,
    pub expiry_ledger: u32,
    pub status: ChannelStatus,
    pub buyer_pubkey: BytesN<32>,
}

#[contracttype]
#[derive(Clone)]
pub enum DataKey {
    Admin,
    AllowedToken(Address),
    ChannelCount,
    Channel(u64),
}

#[contract]
pub struct PaymentChannel;

#[contractimpl]
impl PaymentChannel {
    /// Set the admin and the allowlisted token contracts (e.g. XLM and USDC SACs)
    /// atomically at deploy time.
    pub fn __constructor(env: Env, admin: Address, allowed_tokens: Vec<Address>) {
        env.storage().instance().set(&DataKey::Admin, &admin);
        for token in allowed_tokens.iter() {
            env.storage()
                .instance()
                .set(&DataKey::AllowedToken(token), &true);
        }
        Self::bump_instance(&env);
    }

    pub fn admin(env: Env) -> Address {
        env.storage().instance().get(&DataKey::Admin).unwrap()
    }

    /// Admin-only: add or remove an allowlisted token contract.
    pub fn set_token_allowed(env: Env, token: Address, allowed: bool) {
        Self::admin(env.clone()).require_auth();
        env.storage()
            .instance()
            .set(&DataKey::AllowedToken(token), &allowed);
        Self::bump_instance(&env);
    }

    pub fn is_token_allowed(env: Env, token: Address) -> bool {
        env.storage()
            .instance()
            .get(&DataKey::AllowedToken(token))
            .unwrap_or(false)
    }

    /// Open a channel, escrow `amount` of `token` from `buyer`, and bind the
    /// buyer's Ed25519 commitment key. The key is fixed for the channel's life.
    pub fn open_channel_with_key(
        env: Env,
        buyer: Address,
        provider: Address,
        token: Address,
        amount: i128,
        expiry_ledger: u32,
        buyer_pubkey: BytesN<32>,
    ) -> Result<u64, Error> {
        buyer.require_auth();

        if buyer == provider {
            return Err(Error::SameParty);
        }
        if amount <= 0 {
            return Err(Error::InvalidAmount);
        }
        if expiry_ledger <= env.ledger().sequence() {
            return Err(Error::InvalidExpiry);
        }
        if !Self::is_token_allowed(env.clone(), token.clone()) {
            return Err(Error::TokenNotAllowed);
        }

        let next_id: u64 = Self::get_channel_count(env.clone()) + 1;
        env.storage()
            .instance()
            .set(&DataKey::ChannelCount, &next_id);
        Self::bump_instance(&env);

        token::Client::new(&env, &token).transfer(
            &buyer,
            &env.current_contract_address(),
            &amount,
        );

        let channel = Channel {
            id: next_id,
            buyer: buyer.clone(),
            provider: provider.clone(),
            token: token.clone(),
            deposit: amount,
            settled_amount: 0,
            refunded_amount: 0,
            nonce: 0,
            expiry_ledger,
            status: ChannelStatus::Open,
            buyer_pubkey,
        };
        Self::save_channel(&env, &channel);

        env.events().publish(
            (symbol_short!("opened"), next_id),
            (buyer, provider, token, amount, expiry_ledger),
        );
        Ok(next_id)
    }

    /// Buyer adds funds to an open, unexpired channel (long-lived agent sessions).
    pub fn top_up(env: Env, channel_id: u64, amount: i128) -> Result<i128, Error> {
        let mut channel = Self::load_channel(&env, channel_id)?;
        if channel.status != ChannelStatus::Open {
            return Err(Error::ChannelNotOpen);
        }
        if env.ledger().sequence() >= channel.expiry_ledger {
            return Err(Error::ChannelExpired);
        }
        if amount <= 0 {
            return Err(Error::InvalidAmount);
        }
        channel.buyer.require_auth();

        token::Client::new(&env, &channel.token).transfer(
            &channel.buyer,
            &env.current_contract_address(),
            &amount,
        );
        channel.deposit = channel
            .deposit
            .checked_add(amount)
            .ok_or(Error::InvalidAmount)?;
        Self::save_channel(&env, &channel);

        env.events()
            .publish((symbol_short!("topup"), channel_id), (amount, channel.deposit));
        Ok(channel.deposit)
    }

    /// Provider withdraws earned funds with the latest commitment, keeping the
    /// channel open. Pays only `cumulative_amount - settled_amount`.
    pub fn settle(
        env: Env,
        channel_id: u64,
        cumulative_amount: i128,
        nonce: u64,
        buyer_sig: BytesN<64>,
    ) -> Result<i128, Error> {
        let mut channel = Self::load_channel(&env, channel_id)?;
        if channel.status != ChannelStatus::Open {
            return Err(Error::ChannelNotOpen);
        }
        if env.ledger().sequence() >= channel.expiry_ledger {
            return Err(Error::ChannelExpired);
        }
        let payout = Self::redeem(&env, &mut channel, cumulative_amount, nonce, &buyer_sig)?;
        Self::save_channel(&env, &channel);

        if payout > 0 {
            token::Client::new(&env, &channel.token).transfer(
                &env.current_contract_address(),
                &channel.provider,
                &payout,
            );
        }
        env.events().publish(
            (symbol_short!("settle"), channel_id),
            (payout, cumulative_amount, nonce),
        );
        Ok(payout)
    }

    /// Provider closes the channel with the latest commitment in one atomic
    /// transaction: pays what is owed above prior withdrawals, refunds the rest.
    /// Returns `(total_paid_to_provider, refunded_to_buyer)`.
    pub fn close_cooperative(
        env: Env,
        channel_id: u64,
        cumulative_amount: i128,
        nonce: u64,
        buyer_sig: BytesN<64>,
    ) -> Result<(i128, i128), Error> {
        let mut channel = Self::load_channel(&env, channel_id)?;
        if channel.status != ChannelStatus::Open {
            return Err(Error::ChannelNotOpen);
        }
        if env.ledger().sequence() >= channel.expiry_ledger {
            return Err(Error::ChannelExpired);
        }
        let payout = Self::redeem(&env, &mut channel, cumulative_amount, nonce, &buyer_sig)?;

        let refund_amount = channel.deposit - channel.settled_amount;
        channel.status = ChannelStatus::ClosedCooperative;
        channel.refunded_amount = refund_amount;
        Self::save_channel(&env, &channel);

        let token_client = token::Client::new(&env, &channel.token);
        let contract_addr = env.current_contract_address();
        if payout > 0 {
            token_client.transfer(&contract_addr, &channel.provider, &payout);
        }
        if refund_amount > 0 {
            token_client.transfer(&contract_addr, &channel.buyer, &refund_amount);
        }

        env.events().publish(
            (symbol_short!("settled"), channel_id),
            (channel.settled_amount, refund_amount, nonce),
        );
        Ok((channel.settled_amount, refund_amount))
    }

    /// After `expiry_ledger`, anyone can return the unredeemed balance to the
    /// buyer. Protects the buyer if the provider disappears.
    pub fn close_timeout(env: Env, channel_id: u64) -> Result<i128, Error> {
        let mut channel = Self::load_channel(&env, channel_id)?;
        if channel.status != ChannelStatus::Open {
            return Err(Error::ChannelNotOpen);
        }
        if env.ledger().sequence() < channel.expiry_ledger {
            return Err(Error::ChannelNotExpired);
        }

        let refund_amount = channel.deposit - channel.settled_amount;
        channel.status = ChannelStatus::ClosedTimeout;
        channel.refunded_amount = refund_amount;
        Self::save_channel(&env, &channel);

        if refund_amount > 0 {
            token::Client::new(&env, &channel.token).transfer(
                &env.current_contract_address(),
                &channel.buyer,
                &refund_amount,
            );
        }
        env.events()
            .publish((symbol_short!("timeout"), channel_id), refund_amount);
        Ok(refund_amount)
    }

    pub fn get_channel(env: Env, channel_id: u64) -> Result<Channel, Error> {
        Self::load_channel(&env, channel_id)
    }

    pub fn get_channel_count(env: Env) -> u64 {
        env.storage()
            .instance()
            .get(&DataKey::ChannelCount)
            .unwrap_or(0)
    }

    /// The exact bytes the buyer signs for a commitment (see module docs).
    pub fn build_voucher_message(
        env: Env,
        channel_id: u64,
        cumulative_amount: i128,
        nonce: u64,
    ) -> Bytes {
        let mut msg = Bytes::new(&env);
        msg.extend_from_slice(VOUCHER_DOMAIN_PREFIX);
        msg.extend_from_array(&env.ledger().network_id().to_array());
        msg.append(&env.current_contract_address().to_xdr(&env));
        msg.extend_from_array(&channel_id.to_be_bytes());
        msg.extend_from_array(&cumulative_amount.to_be_bytes());
        msg.extend_from_array(&nonce.to_be_bytes());
        msg
    }

    /// Shared checks for `settle` and `close_cooperative`. Requires provider
    /// auth, verifies the buyer commitment, advances the nonce and returns the
    /// payout still owed to the provider.
    fn redeem(
        env: &Env,
        channel: &mut Channel,
        cumulative_amount: i128,
        nonce: u64,
        buyer_sig: &BytesN<64>,
    ) -> Result<i128, Error> {
        channel.provider.require_auth();

        if cumulative_amount < 0 {
            return Err(Error::InvalidAmount);
        }
        if cumulative_amount > channel.deposit {
            return Err(Error::AmountExceedsDeposit);
        }
        if cumulative_amount < channel.settled_amount {
            return Err(Error::AmountBelowWithdrawn);
        }
        if nonce <= channel.nonce {
            return Err(Error::InvalidNonce);
        }

        let message =
            Self::build_voucher_message(env.clone(), channel.id, cumulative_amount, nonce);
        // Traps the transaction if the signature is invalid.
        env.crypto()
            .ed25519_verify(&channel.buyer_pubkey, &message, buyer_sig);

        let payout = cumulative_amount - channel.settled_amount;
        channel.settled_amount = cumulative_amount;
        channel.nonce = nonce;
        Ok(payout)
    }

    fn bump_instance(env: &Env) {
        env.storage()
            .instance()
            .extend_ttl(LIFETIME_THRESHOLD, BUMP_AMOUNT);
    }

    fn load_channel(env: &Env, channel_id: u64) -> Result<Channel, Error> {
        let key = DataKey::Channel(channel_id);
        let channel: Channel = env
            .storage()
            .persistent()
            .get(&key)
            .ok_or(Error::ChannelNotFound)?;
        env.storage()
            .persistent()
            .extend_ttl(&key, LIFETIME_THRESHOLD, BUMP_AMOUNT);
        Ok(channel)
    }

    fn save_channel(env: &Env, channel: &Channel) {
        let key = DataKey::Channel(channel.id);
        env.storage().persistent().set(&key, channel);
        env.storage()
            .persistent()
            .extend_ttl(&key, LIFETIME_THRESHOLD, BUMP_AMOUNT);
    }
}

#[cfg(test)]
mod test;
