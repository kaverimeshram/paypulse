#![cfg(test)]

use super::*;
use ed25519_dalek::{Signer, SigningKey};
use rand_core::OsRng;
use soroban_sdk::{
    testutils::{Address as _, Ledger},
    token::{Client as TokenClient, StellarAssetClient},
    Address, BytesN, Env,
};

struct TestFixture {
    env: Env,
    contract_id: Address,
    token_id: Address,
    buyer: Address,
    provider: Address,
}

impl TestFixture {
    fn client(&self) -> PaymentChannelClient<'_> {
        PaymentChannelClient::new(&self.env, &self.contract_id)
    }

    fn token(&self) -> TokenClient<'_> {
        TokenClient::new(&self.env, &self.token_id)
    }
}

fn setup() -> TestFixture {
    let env = Env::default();
    env.mock_all_auths();

    let contract_id = env.register(PaymentChannel, ());

    let token_admin = Address::generate(&env);
    let token_contract = env.register_stellar_asset_contract_v2(token_admin);
    let token_id = token_contract.address();
    let sac = StellarAssetClient::new(&env, &token_id);

    let buyer = Address::generate(&env);
    let provider = Address::generate(&env);

    // Mint 100.0000000 USDC (7 decimals) to buyer.
    sac.mint(&buyer, &1_000_000_000);

    TestFixture {
        env,
        contract_id,
        token_id,
        buyer,
        provider,
    }
}

fn sign_voucher(
    env: &Env,
    client: &PaymentChannelClient<'_>,
    signing_key: &SigningKey,
    channel_id: u64,
    final_amount: i128,
    nonce: u64,
) -> BytesN<64> {
    let msg = client.build_voucher_message(&channel_id, &final_amount, &nonce);
    let mut buf = [0u8; 75];
    assert_eq!(msg.len(), 75);
    msg.copy_into_slice(&mut buf);
    let sig = signing_key.sign(&buf);
    BytesN::from_array(env, &sig.to_bytes())
}

#[test]
fn test_open_and_cooperative_close_with_ed25519_voucher() {
    let f = setup();
    let client = f.client();
    let token = f.token();
    let signing_key = SigningKey::generate(&mut OsRng);
    let buyer_pubkey = BytesN::from_array(&f.env, &signing_key.verifying_key().to_bytes());

    let deposit: i128 = 500_000; // $0.0500000 USDC
    let expiry = f.env.ledger().sequence() + 1_000;

    let channel_id = client.open_channel(&f.buyer, &f.provider, &f.token_id, &deposit, &expiry);
    assert_eq!(channel_id, 1);
    assert_eq!(token.balance(&f.contract_id), deposit);

    // Bind buyer's Ed25519 voucher signing key.
    client.register_voucher_key(&channel_id, &buyer_pubkey);

    // Simulate 3 rolling off-chain micro-vouchers; settle only with the highest nonce (#3).
    let final_amount: i128 = 120_000; // $0.0120000 (600 tokens @ $0.00002/tok)
    let nonce: u64 = 3;
    let sig = sign_voucher(&f.env, &client, &signing_key, channel_id, final_amount, nonce);

    let (paid, refunded) = client.close_cooperative(&channel_id, &final_amount, &nonce, &sig);

    assert_eq!(paid, 120_000);
    assert_eq!(refunded, 380_000);
    assert_eq!(token.balance(&f.provider), 120_000);
    assert_eq!(token.balance(&f.buyer), 1_000_000_000 - 120_000);
    assert_eq!(token.balance(&f.contract_id), 0);

    let ch = client.get_channel(&channel_id);
    assert_eq!(ch.status, ChannelStatus::ClosedCooperative);
    assert_eq!(ch.nonce, 3);
    assert_eq!(ch.settled_amount, 120_000);
    assert_eq!(ch.refunded_amount, 380_000);
}

#[test]
fn test_open_channel_with_key_and_zero_refund_full_spend() {
    let f = setup();
    let client = f.client();
    let token = f.token();
    let signing_key = SigningKey::generate(&mut OsRng);
    let buyer_pubkey = BytesN::from_array(&f.env, &signing_key.verifying_key().to_bytes());

    let deposit: i128 = 100_000;
    let expiry = f.env.ledger().sequence() + 500;
    let channel_id = client.open_channel_with_key(
        &f.buyer,
        &f.provider,
        &f.token_id,
        &deposit,
        &expiry,
        &buyer_pubkey,
    );

    let sig = sign_voucher(&f.env, &client, &signing_key, channel_id, deposit, 1);
    let (paid, refunded) = client.close_cooperative(&channel_id, &deposit, &1, &sig);

    assert_eq!(paid, deposit);
    assert_eq!(refunded, 0);
    assert_eq!(token.balance(&f.provider), deposit);
    assert_eq!(token.balance(&f.contract_id), 0);
}

#[test]
#[should_panic]
fn test_close_cooperative_rejects_invalid_signature() {
    let f = setup();
    let client = f.client();
    let real_key = SigningKey::generate(&mut OsRng);
    let attacker_key = SigningKey::generate(&mut OsRng);
    let buyer_pubkey = BytesN::from_array(&f.env, &real_key.verifying_key().to_bytes());

    let deposit: i128 = 500_000;
    let expiry = f.env.ledger().sequence() + 500;
    let channel_id = client.open_channel_with_key(
        &f.buyer,
        &f.provider,
        &f.token_id,
        &deposit,
        &expiry,
        &buyer_pubkey,
    );

    // Forged signature produced by attacker's keypair must be rejected by Soroban host crypto.
    let bad_sig = sign_voucher(&f.env, &client, &attacker_key, channel_id, 50_000, 1);
    client.close_cooperative(&channel_id, &50_000, &1, &bad_sig);
}

#[test]
fn test_close_cooperative_rejects_over_deposit_and_replay_close() {
    let f = setup();
    let client = f.client();
    let signing_key = SigningKey::generate(&mut OsRng);
    let buyer_pubkey = BytesN::from_array(&f.env, &signing_key.verifying_key().to_bytes());

    let deposit: i128 = 200_000;
    let expiry = f.env.ledger().sequence() + 500;
    let channel_id = client.open_channel_with_key(
        &f.buyer,
        &f.provider,
        &f.token_id,
        &deposit,
        &expiry,
        &buyer_pubkey,
    );

    let over_sig = sign_voucher(&f.env, &client, &signing_key, channel_id, 250_000, 1);
    let err = client.try_close_cooperative(&channel_id, &250_000, &1, &over_sig);
    assert_eq!(err, Err(Ok(Error::AmountExceedsDeposit)));

    let zero_nonce_sig = sign_voucher(&f.env, &client, &signing_key, channel_id, 50_000, 0);
    let err_nonce = client.try_close_cooperative(&channel_id, &50_000, &0, &zero_nonce_sig);
    assert_eq!(err_nonce, Err(Ok(Error::InvalidNonce)));

    let ok_sig = sign_voucher(&f.env, &client, &signing_key, channel_id, 50_000, 2);
    client.close_cooperative(&channel_id, &50_000, &2, &ok_sig);

    let replay = client.try_close_cooperative(&channel_id, &50_000, &2, &ok_sig);
    assert_eq!(replay, Err(Ok(Error::ChannelNotOpen)));
}

#[test]
fn test_close_timeout_recovery_after_expiry() {
    let f = setup();
    let client = f.client();
    let token = f.token();
    let deposit: i128 = 750_000;
    let expiry = f.env.ledger().sequence() + 100;

    let channel_id = client.open_channel(&f.buyer, &f.provider, &f.token_id, &deposit, &expiry);

    // Too early: must fail with ChannelNotExpired.
    let early = client.try_close_timeout(&channel_id);
    assert_eq!(early, Err(Ok(Error::ChannelNotExpired)));

    // Advance ledger past expiry.
    f.env.ledger().with_mut(|li| {
        li.sequence_number = expiry;
    });

    let refunded = client.close_timeout(&channel_id);
    assert_eq!(refunded, deposit);
    assert_eq!(token.balance(&f.buyer), 1_000_000_000);
    assert_eq!(token.balance(&f.contract_id), 0);
    assert_eq!(client.get_channel(&channel_id).status, ChannelStatus::ClosedTimeout);
}

#[test]
fn test_asset_allowlist_supports_usdc_eurc_usdt0() {
    let f = setup();
    let client = f.client();
    let admin = Address::generate(&f.env);
    let eurc = Address::generate(&f.env);
    let usdt0 = Address::generate(&f.env);
    let unknown = Address::generate(&f.env);

    client.init_assets(&admin, &f.token_id, &eurc, &usdt0);
    assert!(client.is_token_allowed(&f.token_id));
    assert!(client.is_token_allowed(&eurc));
    assert!(client.is_token_allowed(&usdt0));
    assert!(!client.is_token_allowed(&unknown));

    let err = client.try_open_channel(
        &f.buyer,
        &f.provider,
        &unknown,
        &100_000,
        &(f.env.ledger().sequence() + 100),
    );
    assert_eq!(err, Err(Ok(Error::TokenNotAllowed)));
}
