#!/bin/sh
# Builds the Replay lab's replay reader: boxcars (MIT) compiled to WebAssembly.
#   npm run build:replay-reader  →  public/vendor/replay-reader.wasm (+ boxcars' licence next to it)
# Needs Rust with the wasm32 target (rustup target add wasm32-unknown-unknown).
# The .wasm is committed, so Amplify builds don't need Rust. Rebuild after a
# Rocket League update breaks reading new replays: bump boxcars in
# tools/replay-reader/Cargo.toml (cargo update -p boxcars) and run this again.
set -e
cd "$(dirname "$0")/.."
PATH="$HOME/.cargo/bin:$PATH"
cargo build --release --target wasm32-unknown-unknown --manifest-path tools/replay-reader/Cargo.toml
mkdir -p public/vendor
cp tools/replay-reader/target/wasm32-unknown-unknown/release/replay_reader.wasm public/vendor/replay-reader.wasm
# Ship boxcars' licence with the compiled code (MIT asks for it). The crate on
# crates.io has no licence file, so a copy from its GitHub repository is kept here.
version=$(cargo pkgid --manifest-path tools/replay-reader/Cargo.toml boxcars | sed 's/.*[@#]//')
{ echo "public/vendor/replay-reader.wasm contains boxcars $version (https://github.com/nickbabcock/boxcars), under this licence:"; echo; cat tools/replay-reader/BOXCARS-LICENSE.txt; } > public/vendor/replay-reader.LICENSE.txt
ls -l public/vendor/
