#![no_std]

use soroban_sdk::{
    contract, contracterror, contractimpl, contracttype, symbol_short, token, Address, Bytes,
    BytesN, Env,
};

/// Domain separator prefix shared identically with the TypeScript metering proxy & CLI.
/// Canonical voucher payload (75 bytes total):
///   "PAYPULSE_V1" (11 bytes)
///   || network_id (32 bytes, SHA-256 of Stellar network passphrase)
///   || channel_id (u64 big-endian, 8 bytes)
///   || final_amount (i128 big-endian, 16 bytes, in 7-decimal stroops)
///   || nonce (u64 big-endian, 8 bytes)
const VOUCHER_DOMAIN_PREFIX: &[u8] = b"PAYPULSE_V1";

/// Storage lifetime bump (~30 days at ~5s/ledger).
const INSTANCE_LIFETIME_THRESHOLD: u32 = 17_280;
const INSTANCE_BUMP_AMOUNT: u32 = 518_400;
const PERSISTENT_LIFETIME_THRESHOLD: u32 = 17_280;
const PERSISTENT_BUMP_AMOUNT: u32 = 518_400;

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
    AlreadyInitialized = 9,
    Unauthorized = 10,
    SameParty = 11,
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
    pub deposit: i128,
    pub settled_amount: i128,
    pub refunded_amount: i128,
    pub nonce: u64,
    pub expiry_ledger: u32,
    pub status: ChannelStatus,
    pub buyer_pubkey: Option<BytesN<32>>,
}

#[contracttype]
#[derive(Clone)]
pub enum DataKey {
    Admin,
    AssetAllowlistEnabled,
    AllowedToken(Address),
    ChannelCount,
    Channel(u64),
}

#[contract]
pub struct PaymentChannel;

#[contractimpl]
impl PaymentChannel {
    /// Optionally configure the contract admin and allowlist the supported Stellar
    /// stablecoin SAC addresses (USDC, EURC, USDT0). When initialized, only allowlisted
    /// token contracts may be deposited into new payment channels.
    pub fn init_assets(
        env: Env,
        admin: Address,
        usdc: Address,
        eurc: Address,
        usdt0: Address,
    ) -> Result<(), Error> {
        if env.storage().instance().has(&DataKey::Admin) {
            return Err(Error::AlreadyInitialized);
        }
        admin.require_auth();

        env.storage().instance().set(&DataKey::Admin, &admin);
        env.storage()
            .instance()
            .set(&DataKey::AssetAllowlistEnabled, &true);
        env.storage()
            .instance()
            .set(&DataKey::AllowedToken(usdc), &true);
        env.storage()
            .instance()
            .set(&DataKey::AllowedToken(eurc), &true);
        env.storage()
            .instance()
            .set(&DataKey::AllowedToken(usdt0), &true);

        env.storage()
            .instance()
            .extend_ttl(INSTANCE_LIFETIME_THRESHOLD, INSTANCE_BUMP_AMOUNT);
        Ok(())
    }

    /// Admin helper to add or remove a supported stablecoin SAC contract.
    pub fn set_token_allowed(env: Env, token: Address, allowed: bool) -> Result<(), Error> {
        let admin: Address = env
            .storage()
            .instance()
            .get(&DataKey::Admin)
            .ok_or(Error::Unauthorized)?;
        admin.require_auth();

        env.storage()
            .instance()
            .set(&DataKey::AllowedToken(token), &allowed);
        env.storage()
            .instance()
            .extend_ttl(INSTANCE_LIFETIME_THRESHOLD, INSTANCE_BUMP_AMOUNT);
        Ok(())
    }

    /// Check whether a token contract is permitted for new channels.
    /// If `init_assets` has not been called yet, returns true so local sandboxes work
    /// seamlessly with any Soroban Asset Contract (USDC/EURC/USDT0).
    pub fn is_token_allowed(env: Env, token: Address) -> bool {
        let enabled: bool = env
            .storage()
            .instance()
            .get(&DataKey::AssetAllowlistEnabled)
            .unwrap_or(false);
        if !enabled {
            return true;
        }
        env.storage()
            .instance()
            .get(&DataKey::AllowedToken(token))
            .unwrap_or(false)
    }

    /// Open a unidirectional MPP payment channel and escrow `amount` of `token`
    /// (USDC, EURC, or USDT0 SAC) from `buyer` into this contract.
    ///
    /// To enable permissionless off-chain Ed25519 voucher settlement via
    /// `close_cooperative`, bind the buyer's 32-byte Ed25519 public key using
    /// `register_voucher_key` or call `open_channel_with_key`.
    pub fn open_channel(
        env: Env,
        buyer: Address,
        provider: Address,
        token: Address,
        amount: i128,
        expiry_ledger: u32,
    ) -> Result<u64, Error> {
        Self::open_internal(env, buyer, provider, token, amount, expiry_ledger, None)
    }

    /// Atomically open a payment channel and bind the buyer's 32-byte Ed25519 public key
    /// used to verify rolling off-chain micro-vouchers during `close_cooperative`.
    pub fn open_channel_with_key(
        env: Env,
        buyer: Address,
        provider: Address,
        token: Address,
        amount: i128,
        expiry_ledger: u32,
        buyer_pubkey: BytesN<32>,
    ) -> Result<u64, Error> {
        Self::open_internal(
            env,
            buyer,
            provider,
            token,
            amount,
            expiry_ledger,
            Some(buyer_pubkey),
        )
    }

    /// Bind or rotate the buyer's Ed25519 voucher signing key for an open channel.
    /// Requires buyer authorization so no third party can substitute a signing key.
    pub fn register_voucher_key(
        env: Env,
        channel_id: u64,
        buyer_pubkey: BytesN<32>,
    ) -> Result<(), Error> {
        let mut channel = Self::load_channel(&env, channel_id)?;
        if channel.status != ChannelStatus::Open {
            return Err(Error::ChannelNotOpen);
        }
        channel.buyer.require_auth();
        channel.buyer_pubkey = Some(buyer_pubkey.clone());
        Self::save_channel(&env, &channel);

        env.events()
            .publish((symbol_short!("key_set"), channel_id), buyer_pubkey);
        Ok(())
    }

    /// Cooperatively settle and close a payment channel in a **single atomic transaction**.
    ///
    /// - Verifies the buyer's Ed25519 signature over the canonical 75-byte voucher payload
    ///   (`PAYPULSE_V1 || network_id || channel_id || final_amount || nonce`) when a voucher
    ///   signing key is bound to the channel; otherwise requires direct `buyer.require_auth()`.
    /// - Enforces strict replay protection (`nonce > channel.nonce`).
    /// - Caps payout at `channel.deposit`.
    /// - Transfers `final_amount` to `provider` and refunds `deposit - final_amount` to `buyer`.
    pub fn close_cooperative(
        env: Env,
        channel_id: u64,
        final_amount: i128,
        nonce: u64,
        buyer_sig: BytesN<64>,
    ) -> Result<(i128, i128), Error> {
        let mut channel = Self::load_channel(&env, channel_id)?;
        if channel.status != ChannelStatus::Open {
            return Err(Error::ChannelNotOpen);
        }
        if final_amount < 0 {
            return Err(Error::InvalidAmount);
        }
        if final_amount > channel.deposit {
            return Err(Error::AmountExceedsDeposit);
        }
        if nonce <= channel.nonce {
            return Err(Error::InvalidNonce);
        }

        // Verify cryptographic authorization from the buyer's rolling micro-voucher.
        match &channel.buyer_pubkey {
            Some(pubkey) => {
                let message = Self::build_voucher_message(env.clone(), channel_id, final_amount, nonce);
                // Panics cleanly with host crypto error if the Ed25519 signature is invalid.
                env.crypto().ed25519_verify(pubkey, &message, &buyer_sig);
            }
            None => {
                // Fail closed if no off-chain signing key was bound: require on-chain buyer auth.
                channel.buyer.require_auth();
            }
        }

        let refund_amount = channel
            .deposit
            .checked_sub(final_amount)
            .ok_or(Error::AmountExceedsDeposit)?;

        // Effects before external token transfers.
        channel.status = ChannelStatus::ClosedCooperative;
        channel.nonce = nonce;
        channel.settled_amount = final_amount;
        channel.refunded_amount = refund_amount;
        Self::save_channel(&env, &channel);

        let token_client = token::Client::new(&env, &channel.token);
        let contract_addr = env.current_contract_address();

        if final_amount > 0 {
            token_client.transfer(&contract_addr, &channel.provider, &final_amount);
        }
        if refund_amount > 0 {
            token_client.transfer(&contract_addr, &channel.buyer, &refund_amount);
        }

        env.events().publish(
            (symbol_short!("settled"), channel_id),
            (final_amount, refund_amount, nonce),
        );

        Ok((final_amount, refund_amount))
    }

    /// Reclaim the full escrowed float after `expiry_ledger` has elapsed.
    /// Protects the buyer if the AI provider disappears without settling.
    pub fn close_timeout(env: Env, channel_id: u64) -> Result<i128, Error> {
        let mut channel = Self::load_channel(&env, channel_id)?;
        if channel.status != ChannelStatus::Open {
            return Err(Error::ChannelNotOpen);
        }
        if env.ledger().sequence() < channel.expiry_ledger {
            return Err(Error::ChannelNotExpired);
        }

        // Permissionless after expiry since funds always return strictly to channel.buyer.
        let refund_amount = channel.deposit;

        channel.status = ChannelStatus::ClosedTimeout;
        channel.settled_amount = 0;
        channel.refunded_amount = refund_amount;
        Self::save_channel(&env, &channel);

        let token_client = token::Client::new(&env, &channel.token);
        let contract_addr = env.current_contract_address();
        if refund_amount > 0 {
            token_client.transfer(&contract_addr, &channel.buyer, &refund_amount);
        }

        env.events()
            .publish((symbol_short!("timeout"), channel_id), refund_amount);

        Ok(refund_amount)
    }

    /// Fetch the full state of a payment channel.
    pub fn get_channel(env: Env, channel_id: u64) -> Result<Channel, Error> {
        Self::load_channel(&env, channel_id)
    }

    /// Return the total number of channels ever opened.
    pub fn get_channel_count(env: Env) -> u64 {
        env.storage()
            .instance()
            .get(&DataKey::ChannelCount)
            .unwrap_or(0)
    }

    /// Construct the exact 75-byte canonical voucher payload signed off-chain by the buyer:
    /// `PAYPULSE_V1 || network_id(32) || channel_id(u64 BE) || final_amount(i128 BE) || nonce(u64 BE)`.
    pub fn build_voucher_message(
        env: Env,
        channel_id: u64,
        final_amount: i128,
        nonce: u64,
    ) -> Bytes {
        let mut msg = Bytes::new(&env);
        msg.extend_from_slice(VOUCHER_DOMAIN_PREFIX);
        msg.extend_from_array(&env.ledger().network_id().to_array());
        msg.extend_from_array(&channel_id.to_be_bytes());
        msg.extend_from_array(&final_amount.to_be_bytes());
        msg.extend_from_array(&nonce.to_be_bytes());
        msg
    }

    fn open_internal(
        env: Env,
        buyer: Address,
        provider: Address,
        token: Address,
        amount: i128,
        expiry_ledger: u32,
        buyer_pubkey: Option<BytesN<32>>,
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
        env.storage()
            .instance()
            .extend_ttl(INSTANCE_LIFETIME_THRESHOLD, INSTANCE_BUMP_AMOUNT);

        // Lock the buyer's stablecoin float in the contract escrow.
        let token_client = token::Client::new(&env, &token);
        token_client.transfer(&buyer, &env.current_contract_address(), &amount);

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

    fn load_channel(env: &Env, channel_id: u64) -> Result<Channel, Error> {
        let key = DataKey::Channel(channel_id);
        let channel: Channel = env
            .storage()
            .persistent()
            .get(&key)
            .ok_or(Error::ChannelNotFound)?;
        env.storage().persistent().extend_ttl(
            &key,
            PERSISTENT_LIFETIME_THRESHOLD,
            PERSISTENT_BUMP_AMOUNT,
        );
        Ok(channel)
    }

    fn save_channel(env: &Env, channel: &Channel) {
        let key = DataKey::Channel(channel.id);
        env.storage().persistent().set(&key, channel);
        env.storage().persistent().extend_ttl(
            &key,
            PERSISTENT_LIFETIME_THRESHOLD,
            PERSISTENT_BUMP_AMOUNT,
        );
    }
}

#[cfg(test)]
mod test;
