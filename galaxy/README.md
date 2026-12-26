# Galaxy

A small language model running locally in WebAssembly SIMD and rendered in WebGPU as a pixel-art spiral galaxy, where every star is one real number from `stories260K.bin`.

## How it works

- **Model**: Karpathy's `stories260K` TinyStories checkpoint (`dim=64`, `hidden_dim=172`, `n_layers=5`, `n_heads=8`, `n_kv_heads=4`, `vocab_size=512`, `seq_len=512`; 260,032 weights) with the `tok512` tokenizer.
- **Engine** (`engine/src/lib.rs` -> `assets/galaxy_engine.wasm`):
  - Written from scratch in Rust with `wasm32` `simd128` (`f32x4`), no ML libraries.
  - Exposes per-layer inputs and attention weights on every token, plus live weight zeroing and restoration for the black hole.
- **Renderer** (`js/galaxy-layout.js`, `js/shaders.js`, `js/webgpu-renderer.js`):
  - 260,032 real stars, zero decorative stars.
  - Grouped into 1,412 zoomable star systems: 512 center word systems, 40 attention heads, and 860 neurons (192 stars each), plus outer balance stars.
  - Click or tap any word in the story to inspect it and jump to its top neuron, turn on **Follow along** (`F`) to track the most active neuron, or zoom into any star system directly.
  - Press `?` (or click the `?` icon) for a 5-step interactive guided tour.
  - Top-right **Options** menu includes **How it works** (`?`), **Follow along** (`F`), **Speed** (`0.5×`–`4×`, `,`/`.`), toggleable **Black hole** (`B`) with size controls, **Less motion** (`M`), **High contrast** with `+/−` star shapes (`H`), and **Read aloud** (`V`).
  - Sharing a custom prompt adds `?p=...` to the link so it opens with that opening line.
- **Offline** (`sw.js`, `manifest.webmanifest`):
  - Service worker scoped to `./` (`/galaxy/`). Works offline after the first visit.

## Building

Needs Rust (`rustup`), `wasm32-unknown-unknown`, and Node.js.

```bash
cd galaxy
chmod +x build.sh
./build.sh
```

To check exact output parity against `karpathy/llama2.c`:

```bash
cc -O3 /path/to/llama2.c/run.c -lm -o /tmp/llama2_ref
LLAMA2_REF=/tmp/llama2_ref ./build.sh
```

## Local testing

Serve the portfolio root over HTTP:

```bash
python3 -m http.server 8765 --bind 127.0.0.1 --directory /path/to/portfolio
```

Open `http://localhost:8765/galaxy/`.

- **Controls**: Drag to turn; scroll or pinch to zoom into a neuron; click/tap any star or story word; press and hold (or press `B`) for a black hole.
- **Keyboard**: `Enter` starts, `Space` pauses, `R` restarts, `C` resets view, `Esc` closes, `Arrows`/`WASD` turn, `+`/`−` zoom, `[`/`]` prev/next neuron, `,`/`.` speed, `F` follow along, `B` black hole, `M` less motion, `H` high contrast, `V` read aloud. Shortcuts other than `Enter` and `Esc` turn off while typing.
- **Offline**: Load once online, then switch to Offline in DevTools or Airplane Mode on iPhone and reload.

## Deploying

`/galaxy/` is plain static files with relative paths and no build step. Push `galaxy/` to Cloudflare Pages (or any static host that serves `.wasm` as `application/wasm`). Nothing outside `/galaxy/` is modified.
