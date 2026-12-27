#!/usr/bin/env bash
set -euo pipefail

# PayPulse — Deploy Soroban PaymentChannel contract to Stellar Testnet
# Usage: ./scripts/deploy-testnet.sh

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"
CONTRACT_MANIFEST="${REPO_ROOT}/contracts/paypulse-channel/Cargo.toml"
WASM_PATH="${REPO_ROOT}/target/wasm32v1-none/release/paypulse_channel.wasm"
XLM_SAC="${XLM_SAC_ADDRESS:-CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC}"
USDC_SAC="${USDC_SAC_ADDRESS:-CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA}"
KEY_ALIAS="${PAYPULSE_DEPLOYER_KEY:-paypulse-deployer}"
BUYER_KEY_ALIAS="${PAYPULSE_BUYER_KEY:-paypulse-buyer}"
NETWORK="testnet"

echo "==> PayPulse Stellar Testnet Deployer"

# 1. Verify stellar CLI is installed
if ! command -v stellar >/dev/null 2>&1; then
  echo "ERROR: 'stellar' CLI is not installed or not on PATH." >&2
  echo "Install it via:" >&2
  echo "  brew install stellar/tap/stellar-cli" >&2
  echo "  # or: cargo install --locked stellar-cli --features opt" >&2
  exit 1
fi

echo "    stellar CLI : $(stellar --version | head -n 1)"

# 2. Ensure paypulse_channel.wasm exists (build if missing)
if [[ ! -f "${WASM_PATH}" ]]; then
  echo "==> WASM artifact not found at ${WASM_PATH}; building release artifact..."
  if ! command -v cargo >/dev/null 2>&1; then
    echo "ERROR: 'cargo' is required to build the Soroban contract WASM." >&2
    exit 1
  fi
  stellar contract build --manifest-path "${CONTRACT_MANIFEST}"
fi

if [[ ! -f "${WASM_PATH}" ]]; then
  echo "ERROR: Expected WASM file missing after build: ${WASM_PATH}" >&2
  exit 1
fi

WASM_SIZE="$(wc -c < "${WASM_PATH}" | tr -d ' ')"
echo "    WASM artifact: ${WASM_PATH} (${WASM_SIZE} bytes)"

# 3. Check for or generate & fund the deployer/provider keypair on Stellar Testnet
if stellar keys address "${KEY_ALIAS}" >/dev/null 2>&1; then
  echo "==> Using existing Stellar Testnet keypair '${KEY_ALIAS}'."
else
  echo "==> Generating and funding Stellar Testnet keypair '${KEY_ALIAS}'..."
  stellar keys generate "${KEY_ALIAS}" --network "${NETWORK}" --fund
fi

PROVIDER_PUBLIC_KEY="$(stellar keys address "${KEY_ALIAS}")"
PROVIDER_SECRET_KEY="$(stellar keys secret "${KEY_ALIAS}")"
echo "    Provider pub : ${PROVIDER_PUBLIC_KEY}"

# 4. Also check for a separate buyer keypair (contract enforces buyer != provider)
if ! stellar keys address "${BUYER_KEY_ALIAS}" >/dev/null 2>&1; then
  echo "==> Generating and funding separate buyer keypair '${BUYER_KEY_ALIAS}'..."
  stellar keys generate "${BUYER_KEY_ALIAS}" --network "${NETWORK}" --fund
fi

BUYER_PUBLIC_KEY="$(stellar keys address "${BUYER_KEY_ALIAS}")"
BUYER_SECRET_KEY="$(stellar keys secret "${BUYER_KEY_ALIAS}")"
echo "    Buyer pub    : ${BUYER_PUBLIC_KEY}"

# 5. Deploy paypulse_channel.wasm to Stellar Testnet
echo "==> Deploying paypulse_channel.wasm to Stellar Testnet..."
CONTRACT_ID="$(stellar contract deploy \
  --wasm "${WASM_PATH}" \
  --source "${KEY_ALIAS}" \
  --network "${NETWORK}" \
  -- \
  --admin "${PROVIDER_PUBLIC_KEY}" \
  --allowed_tokens "[\"${XLM_SAC}\",\"${USDC_SAC}\"]" | tail -n 1 | tr -d '[:space:]')"
# The constructor sets the admin and the XLM + USDC allowlist in the deploy transaction,
# so nobody can front-run initialization.

if [[ -z "${CONTRACT_ID}" || ! "${CONTRACT_ID}" =~ ^C[A-Z2-7]{55}$ ]]; then
  echo "ERROR: Unexpected CONTRACT_ID returned from stellar contract deploy: '${CONTRACT_ID}'" >&2
  exit 1
fi

echo ""
echo "✅ Deployed PayPulse PaymentChannel to Stellar Testnet!"
echo "   Explorer: https://stellar.expert/explorer/testnet/contract/${CONTRACT_ID}"
echo ""
echo "Paste the following lines into backend/.env:"
echo "--------------------------------------------------------------------"
cat <<EOF
CONTRACT_ID=${CONTRACT_ID}
PROVIDER_PUBLIC_KEY=${PROVIDER_PUBLIC_KEY}
PROVIDER_SECRET_KEY=${PROVIDER_SECRET_KEY}
STELLAR_MODE=live
EOF
echo "--------------------------------------------------------------------"
echo ""
echo "Client-only buyer key (keep out of backend/.env, pass via CLI --buyer-secret or browser):"
echo "PAYPULSE_BUYER_SECRET=${BUYER_SECRET_KEY}"
echo ""
echo "Note: For USDC settlement, ensure both buyer and provider accounts hold a Testnet USDC trustline."
