#!/usr/bin/env bash
# Builds Stellar's reference one-way-channel (the contract behind @stellar/mpp channel mode)
# at a pinned commit, uploads the channel WASM and deploys its factory on Testnet.
# Prints MPP_FACTORY_ID and MPP_CHANNEL_WASM_HASH for backend/.env.
set -euo pipefail
COMMIT="25dea1b303495a7a4184af7605bbb7671ff08da6"
KEY_ALIAS="${PAYPULSE_DEPLOYER_KEY:-paypulse-provider}"
WORK="$(mktemp -d)"
git clone --quiet https://github.com/stellar-experimental/one-way-channel.git "${WORK}/owc"
git -C "${WORK}/owc" checkout --quiet "${COMMIT}"
(cd "${WORK}/owc" && stellar contract build >/dev/null)
WASM="${WORK}/owc/target/wasm32v1-none/release"
HASH="$(stellar contract upload --wasm "${WASM}/channel.wasm" --source "${KEY_ALIAS}" --network testnet | tail -n 1)"
FACTORY="$(stellar contract deploy --wasm "${WASM}/channel_factory.wasm" --source "${KEY_ALIAS}" --network testnet \
  -- --admin "$(stellar keys address "${KEY_ALIAS}")" --wasm_hash "${HASH}" | tail -n 1)"
echo "MPP_FACTORY_ID=${FACTORY}"
echo "MPP_CHANNEL_WASM_HASH=${HASH}"
echo "Local build sha256: $(shasum -a 256 "${WASM}/channel.wasm" | cut -d' ' -f1) (clients compare factory.wasm_hash() to this)"
