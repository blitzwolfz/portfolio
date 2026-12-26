#!/usr/bin/env bash
set -euo pipefail

# Build Galaxy's Rust WASM SIMD128 inference engine and optionally verify
# output parity against karpathy/llama2.c.

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ENGINE_DIR="$ROOT_DIR/engine"
ASSETS_DIR="$ROOT_DIR/assets"

echo "==> Checking Rust wasm32-unknown-unknown target..."
if ! rustup target list --installed | grep -q "^wasm32-unknown-unknown$"; then
  rustup target add wasm32-unknown-unknown
fi

echo "==> Building Rust inference engine with WASM SIMD128..."
(
  cd "$ENGINE_DIR"
  RUSTFLAGS="-C target-feature=+simd128" \
    cargo build --release --target wasm32-unknown-unknown --lib
)

cp "$ENGINE_DIR/target/wasm32-unknown-unknown/release/galaxy_engine.wasm" \
   "$ASSETS_DIR/galaxy_engine.wasm"

echo "==> Built: $ASSETS_DIR/galaxy_engine.wasm ($(wc -c < "$ASSETS_DIR/galaxy_engine.wasm" | tr -d ' ') bytes)"

if command -v node >/dev/null 2>&1; then
  echo "==> Running WASM engine self-check..."
  if [[ -n "${LLAMA2_REF:-}" && -x "$LLAMA2_REF" ]]; then
    node "$ENGINE_DIR/verify_wasm.mjs" "$LLAMA2_REF"
  else
    node "$ENGINE_DIR/verify_wasm.mjs"
  fi
fi

echo "==> Done."
