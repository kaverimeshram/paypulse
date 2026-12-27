#![cfg(test)]

use super::*;
use ed25519_dalek::{Signer, SigningKey};
use rand_core::OsRng;
use soroban_sdk::{
    testutils::{Address as _, Ledger},
    token::{Client as TokenClient, StellarAssetClient},
    vec, Address, BytesN, Env,
};

const MINTED: i128 = 1_000_000_000;

struct Fixture {
    env: Env,
    contract_id: Address,
    token_id: Address,
    admin: Address,
    buyer: Address,
    provider: Address,
    key: SigningKey,
}

impl Fixture {
    fn client(&self) -> PaymentChannelClient<'_> {
        PaymentChannelClient::new(&self.env, &self.contract_id)
    }

    fn token(&self) -> TokenClient<'_> {
        TokenClient::new(&self.env, &self.token_id)
    }

    fn pubkey(&self) -> BytesN<32> {
        BytesN::from_array(&self.env, &self.key.verifying_key().to_bytes())
    }

    fn open(&self, deposit: i128, ledgers: u32) -> u64 {
        let expiry = self.env.ledger().sequence() + ledgers;
        self.client().open_channel_with_key(
            &self.buyer,
            &self.provider,
            &self.token_id,
            &deposit,
            &expiry,
            &self.pubkey(),
        )
    }

    fn sign(&self, channel_id: u64, amount: i128, nonce: u64) -> BytesN<64> {
        sign_with(&self.env, &self.client(), &self.key, channel_id, amount, nonce)
    }
}

fn sign_with(
    env: &Env,
    client: &PaymentChannelClient<'_>,
    key: &SigningKey,
    channel_id: u64,
    amount: i128,
    nonce: u64,
) -> BytesN<64> {
    let msg = client.build_voucher_message(&channel_id, &amount, &nonce);
    let mut buf = [0u8; 115];
    assert_eq!(msg.len(), 115);
    msg.copy_into_slice(&mut buf);
    BytesN::from_array(env, &key.sign(&buf).to_bytes())
}

fn setup() -> Fixture {
    let env = Env::default();
    env.mock_all_auths();

    let token_admin = Address::generate(&env);
    let token_id = env
        .register_stellar_asset_contract_v2(token_admin)
        .address();
    let admin = Address::generate(&env);
    let contract_id = env.register(PaymentChannel, (admin.clone(), vec![&env, token_id.clone()]));

    let buyer = Address::generate(&env);
    let provider = Address::generate(&env);
    StellarAssetClient::new(&env, &token_id).mint(&buyer, &MINTED);

    Fixture {
        env,
        contract_id,
        token_id,
        admin,
        buyer,
        provider,
        key: SigningKey::generate(&mut OsRng),
    }
}

#[test]
fn provider_closes_with_latest_commitment_and_buyer_gets_refund() {
    let f = setup();
    let id = f.open(500_000, 1_000);
    assert_eq!(f.token().balance(&f.contract_id), 500_000);

    let sig = f.sign(id, 120_000, 3);
    let (paid, refunded) = f.client().close_cooperative(&id, &120_000, &3, &sig);

    // The provider, not the buyer, authorized the close.
    let auths = f.env.auths();
    assert_eq!(auths.len(), 1);
    assert_eq!(auths[0].0, f.provider);

    assert_eq!((paid, refunded), (120_000, 380_000));
    assert_eq!(f.token().balance(&f.provider), 120_000);
    assert_eq!(f.token().balance(&f.buyer), MINTED - 120_000);
    assert_eq!(f.token().balance(&f.contract_id), 0);

    let ch = f.client().get_channel(&id);
    assert_eq!(ch.status, ChannelStatus::ClosedCooperative);
    assert_eq!(ch.nonce, 3);
    assert_eq!(ch.settled_amount, 120_000);
    assert_eq!(ch.refunded_amount, 380_000);
}

/// Attack: the buyer holds the commitment key, signs "0 owed" with a huge nonce
/// and tries to close before the provider redeems. Without provider auth it fails.
#[test]
fn buyer_cannot_close_with_self_signed_zero_commitment() {
    let f = setup();
    let id = f.open(500_000, 1_000);

    let sig = f.sign(id, 0, u64::MAX);
    f.env.set_auths(&[]); // nobody's auth is mocked any more
    let res = f.client().try_close_cooperative(&id, &0, &u64::MAX, &sig);
    assert!(res.is_err());

    // Funds stay locked for the provider to redeem.
    assert_eq!(f.token().balance(&f.contract_id), 500_000);
    assert_eq!(f.client().get_channel(&id).status, ChannelStatus::Open);
}

#[test]
fn settle_also_requires_provider_auth() {
    let f = setup();
    let id = f.open(500_000, 1_000);
    let sig = f.sign(id, 10_000, 1);
    f.env.set_auths(&[]);
    assert!(f.client().try_settle(&id, &10_000, &1, &sig).is_err());
}

#[test]
fn forged_commitment_is_rejected() {
    let f = setup();
    let id = f.open(500_000, 1_000);
    let attacker = SigningKey::generate(&mut OsRng);
    let bad = sign_with(&f.env, &f.client(), &attacker, id, 500_000, 1);
    assert!(f.client().try_close_cooperative(&id, &500_000, &1, &bad).is_err());
    assert_eq!(f.token().balance(&f.contract_id), 500_000);
}

/// A commitment signed for one PayPulse deployment cannot be replayed on another.
#[test]
fn commitment_is_bound_to_contract_address() {
    let f = setup();
    let id = f.open(500_000, 1_000);

    let other_id = f
        .env
        .register(PaymentChannel, (f.admin.clone(), vec![&f.env, f.token_id.clone()]));
    let other = PaymentChannelClient::new(&f.env, &other_id);
    assert_ne!(
        f.client().build_voucher_message(&id, &1, &1),
        other.build_voucher_message(&id, &1, &1)
    );

    let sig_for_other = sign_with(&f.env, &other, &f.key, id, 100_000, 1);
    assert!(f
        .client()
        .try_close_cooperative(&id, &100_000, &1, &sig_for_other)
        .is_err());
}

#[test]
fn partial_settle_then_close_pays_only_the_difference() {
    let f = setup();
    let id = f.open(500_000, 1_000);

    let paid_now = f.client().settle(&id, &100_000, &1, &f.sign(id, 100_000, 1));
    assert_eq!(paid_now, 100_000);
    assert_eq!(f.token().balance(&f.provider), 100_000);
    assert_eq!(f.client().get_channel(&id).status, ChannelStatus::Open);

    // An older, lower commitment can't claw back or re-pay.
    let lower = f.client().try_settle(&id, &50_000, &2, &f.sign(id, 50_000, 2));
    assert_eq!(lower, Err(Ok(Error::AmountBelowWithdrawn)));
    // A replayed nonce is rejected.
    let replay = f.client().try_settle(&id, &150_000, &1, &f.sign(id, 150_000, 1));
    assert_eq!(replay, Err(Ok(Error::InvalidNonce)));

    let (total, refunded) = f
        .client()
        .close_cooperative(&id, &180_000, &5, &f.sign(id, 180_000, 5));
    assert_eq!((total, refunded), (180_000, 320_000));
    assert_eq!(f.token().balance(&f.provider), 180_000);
    assert_eq!(f.token().balance(&f.buyer), MINTED - 180_000);
    assert_eq!(f.token().balance(&f.contract_id), 0);

    let again = f.client().try_close_cooperative(&id, &180_000, &6, &f.sign(id, 180_000, 6));
    assert_eq!(again, Err(Ok(Error::ChannelNotOpen)));
}

#[test]
fn full_spend_leaves_no_refund_and_over_deposit_is_rejected() {
    let f = setup();
    let id = f.open(100_000, 500);

    let over = f.client().try_close_cooperative(&id, &100_001, &1, &f.sign(id, 100_001, 1));
    assert_eq!(over, Err(Ok(Error::AmountExceedsDeposit)));

    let (paid, refunded) = f
        .client()
        .close_cooperative(&id, &100_000, &1, &f.sign(id, 100_000, 1));
    assert_eq!((paid, refunded), (100_000, 0));
}

#[test]
fn top_up_raises_the_cap_for_long_sessions() {
    let f = setup();
    let id = f.open(100_000, 1_000);

    assert_eq!(f.client().top_up(&id, &50_000), 150_000);
    assert_eq!(f.token().balance(&f.contract_id), 150_000);

    let (paid, refunded) = f
        .client()
        .close_cooperative(&id, &140_000, &1, &f.sign(id, 140_000, 1));
    assert_eq!((paid, refunded), (140_000, 10_000));
}

#[test]
fn timeout_refunds_only_the_unredeemed_balance_after_expiry() {
    let f = setup();
    let id = f.open(750_000, 100);
    f.client().settle(&id, &200_000, &1, &f.sign(id, 200_000, 1));

    assert_eq!(f.client().try_close_timeout(&id), Err(Ok(Error::ChannelNotExpired)));

    let expiry = f.client().get_channel(&id).expiry_ledger;
    f.env.ledger().with_mut(|li| li.sequence_number = expiry);

    // After expiry the provider can no longer redeem, and top-ups are refused.
    let late = f.client().try_close_cooperative(&id, &300_000, &2, &f.sign(id, 300_000, 2));
    assert_eq!(late, Err(Ok(Error::ChannelExpired)));
    assert_eq!(f.client().try_top_up(&id, &1), Err(Ok(Error::ChannelExpired)));

    // Permissionless: no auth needed to send funds back to the buyer.
    f.env.set_auths(&[]);
    assert_eq!(f.client().close_timeout(&id), 550_000);
    assert_eq!(f.token().balance(&f.buyer), MINTED - 200_000);
    assert_eq!(f.token().balance(&f.contract_id), 0);
    assert_eq!(f.client().get_channel(&id).status, ChannelStatus::ClosedTimeout);
}

#[test]
fn allowlist_is_fixed_at_deploy_and_admin_only() {
    let f = setup();
    let client = f.client();
    let unknown = Address::generate(&f.env);

    assert_eq!(client.admin(), f.admin);
    assert!(client.is_token_allowed(&f.token_id));
    assert!(!client.is_token_allowed(&unknown));

    let expiry = f.env.ledger().sequence() + 100;
    let err = client.try_open_channel_with_key(
        &f.buyer, &f.provider, &unknown, &100_000, &expiry, &f.pubkey(),
    );
    assert_eq!(err, Err(Ok(Error::TokenNotAllowed)));

    // Only the admin can change the list.
    f.env.set_auths(&[]);
    assert!(client.try_set_token_allowed(&unknown, &true).is_err());
}

#[test]
fn open_rejects_bad_inputs() {
    let f = setup();
    let c = f.client();
    let now = f.env.ledger().sequence();
    let pk = f.pubkey();
    assert_eq!(
        c.try_open_channel_with_key(&f.buyer, &f.buyer, &f.token_id, &1, &(now + 10), &pk),
        Err(Ok(Error::SameParty))
    );
    assert_eq!(
        c.try_open_channel_with_key(&f.buyer, &f.provider, &f.token_id, &0, &(now + 10), &pk),
        Err(Ok(Error::InvalidAmount))
    );
    assert_eq!(
        c.try_open_channel_with_key(&f.buyer, &f.provider, &f.token_id, &1, &now, &pk),
        Err(Ok(Error::InvalidExpiry))
    );
}
