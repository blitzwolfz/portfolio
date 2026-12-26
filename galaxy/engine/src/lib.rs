//! Galaxy — From-scratch Llama-2 Transformer inference engine in pure Rust
//! compiled to WebAssembly with explicit 128-bit SIMD (`f32x4`), zero ML libraries,
//! and full per-layer activation, actual-input, and attention-weight introspection.

use std::alloc::{alloc as std_alloc, dealloc as std_dealloc, Layout};
use std::cell::UnsafeCell;
use std::cmp::Ordering;

#[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
use core::arch::wasm32::*;

// ---------------------------------------------------------------------------
// Configuration & Architecture
// ---------------------------------------------------------------------------

#[derive(Clone, Copy, Debug)]
pub struct Config {
    pub dim: usize,
    pub hidden_dim: usize,
    pub n_layers: usize,
    pub n_heads: usize,
    pub n_kv_heads: usize,
    pub vocab_size: usize,
    pub seq_len: usize,
    pub shared_weights: bool,
}

impl Config {
    #[inline]
    pub fn head_size(&self) -> usize {
        self.dim / self.n_heads
    }

    #[inline]
    pub fn kv_dim(&self) -> usize {
        (self.dim * self.n_kv_heads) / self.n_heads
    }

    #[inline]
    pub fn kv_mul(&self) -> usize {
        self.n_heads / self.n_kv_heads
    }

    pub fn weight_offsets(&self) -> WeightOffsets {
        let head_size = self.head_size();
        let kv_dim = self.kv_dim();
        let mut off = 0usize;

        let token_embedding_table = off;
        off += self.vocab_size * self.dim;

        let rms_att_weight = off;
        off += self.n_layers * self.dim;

        let wq = off;
        off += self.n_layers * self.dim * (self.n_heads * head_size);

        let wk = off;
        off += self.n_layers * self.dim * kv_dim;

        let wv = off;
        off += self.n_layers * self.dim * kv_dim;

        let wo = off;
        off += self.n_layers * (self.n_heads * head_size) * self.dim;

        let rms_ffn_weight = off;
        off += self.n_layers * self.dim;

        let w1 = off;
        off += self.n_layers * self.dim * self.hidden_dim;

        let w2 = off;
        off += self.n_layers * self.hidden_dim * self.dim;

        let w3 = off;
        off += self.n_layers * self.dim * self.hidden_dim;

        let rms_final_weight = off;
        off += self.dim;

        let total_trainable_without_unshared_cls = off;
        let wcls = if self.shared_weights {
            token_embedding_table
        } else {
            let p = off;
            off += self.vocab_size * self.dim;
            p
        };
        let total_weights = off;

        WeightOffsets {
            token_embedding_table,
            rms_att_weight,
            wq,
            wk,
            wv,
            wo,
            rms_ffn_weight,
            w1,
            w2,
            w3,
            rms_final_weight,
            wcls,
            total_weights,
            total_trainable_without_unshared_cls,
        }
    }
}

#[derive(Clone, Copy, Debug)]
pub struct WeightOffsets {
    pub token_embedding_table: usize,
    pub rms_att_weight: usize,
    pub wq: usize,
    pub wk: usize,
    pub wv: usize,
    pub wo: usize,
    pub rms_ffn_weight: usize,
    pub w1: usize,
    pub w2: usize,
    pub w3: usize,
    pub rms_final_weight: usize,
    pub wcls: usize,
    pub total_weights: usize,
    pub total_trainable_without_unshared_cls: usize,
}

// ---------------------------------------------------------------------------
// SIMD-accelerated numeric kernels
// ---------------------------------------------------------------------------

#[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
#[inline]
unsafe fn dot_f32_simd(a: *const f32, b: *const f32, n: usize) -> f32 {
    let mut i = 0usize;
    let mut acc0 = f32x4_splat(0.0);
    let mut acc1 = f32x4_splat(0.0);

    while i + 8 <= n {
        let va0 = v128_load(a.add(i) as *const v128);
        let vb0 = v128_load(b.add(i) as *const v128);
        acc0 = f32x4_add(acc0, f32x4_mul(va0, vb0));

        let va1 = v128_load(a.add(i + 4) as *const v128);
        let vb1 = v128_load(b.add(i + 4) as *const v128);
        acc1 = f32x4_add(acc1, f32x4_mul(va1, vb1));
        i += 8;
    }

    let mut acc = f32x4_add(acc0, acc1);
    while i + 4 <= n {
        let va = v128_load(a.add(i) as *const v128);
        let vb = v128_load(b.add(i) as *const v128);
        acc = f32x4_add(acc, f32x4_mul(va, vb));
        i += 4;
    }

    let mut sum = f32x4_extract_lane::<0>(acc)
        + f32x4_extract_lane::<1>(acc)
        + f32x4_extract_lane::<2>(acc)
        + f32x4_extract_lane::<3>(acc);

    while i < n {
        sum += *a.add(i) * *b.add(i);
        i += 1;
    }
    sum
}

#[inline]
fn dot_f32(a: &[f32], b: &[f32]) -> f32 {
    debug_assert_eq!(a.len(), b.len());
    let n = a.len();
    #[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
    unsafe {
        dot_f32_simd(a.as_ptr(), b.as_ptr(), n)
    }
    #[cfg(not(all(target_arch = "wasm32", target_feature = "simd128")))]
    {
        let mut sum = 0.0f32;
        for i in 0..n {
            sum += a[i] * b[i];
        }
        sum
    }
}

/// Computes RMSNorm:
///   inv_rms = 1 / sqrt(mean(x^2) + 1e-5)
///   norm_out[j] = inv_rms * x[j]        (the actual input multiplied by each weight[j])
///   out[j]      = weight[j] * norm_out[j]
fn rmsnorm_with_input(out: &mut [f32], norm_out: &mut [f32], x: &[f32], weight: &[f32]) {
    let n = x.len();
    let ss = dot_f32(x, x) / (n as f32) + 1e-5f32;
    let inv_rms = 1.0f32 / ss.sqrt();

    #[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
    unsafe {
        let v_inv = f32x4_splat(inv_rms);
        let mut i = 0usize;
        let xp = x.as_ptr();
        let wp = weight.as_ptr();
        let np = norm_out.as_mut_ptr();
        let op = out.as_mut_ptr();
        while i + 4 <= n {
            let vx = v128_load(xp.add(i) as *const v128);
            let vw = v128_load(wp.add(i) as *const v128);
            let vn = f32x4_mul(vx, v_inv);
            let vo = f32x4_mul(vw, vn);
            v128_store(np.add(i) as *mut v128, vn);
            v128_store(op.add(i) as *mut v128, vo);
            i += 4;
        }
        while i < n {
            let nv = *xp.add(i) * inv_rms;
            *np.add(i) = nv;
            *op.add(i) = *wp.add(i) * nv;
            i += 1;
        }
    }

    #[cfg(not(all(target_arch = "wasm32", target_feature = "simd128")))]
    {
        for j in 0..n {
            let nv = x[j] * inv_rms;
            norm_out[j] = nv;
            out[j] = weight[j] * nv;
        }
    }
}

/// Matrix-vector multiply: W (d, n) @ x (n,) -> out (d,)
fn matmul(out: &mut [f32], x: &[f32], w: &[f32], n: usize, d: usize) {
    debug_assert_eq!(x.len(), n);
    debug_assert_eq!(out.len(), d);
    debug_assert!(w.len() >= d * n);

    #[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
    unsafe {
        let xp = x.as_ptr();
        let wp = w.as_ptr();
        let op = out.as_mut_ptr();
        for i in 0..d {
            *op.add(i) = dot_f32_simd(wp.add(i * n), xp, n);
        }
    }

    #[cfg(not(all(target_arch = "wasm32", target_feature = "simd128")))]
    {
        for i in 0..d {
            let row = &w[i * n..(i + 1) * n];
            let mut val = 0.0f32;
            for j in 0..n {
                val += row[j] * x[j];
            }
            out[i] = val;
        }
    }
}

#[inline]
fn axpy_inplace(dst: &mut [f32], src: &[f32], scale: f32) {
    let n = dst.len();
    #[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
    unsafe {
        let vs = f32x4_splat(scale);
        let mut i = 0usize;
        let dp = dst.as_mut_ptr();
        let sp = src.as_ptr();
        while i + 4 <= n {
            let vd = v128_load(dp.add(i) as *const v128);
            let vx = v128_load(sp.add(i) as *const v128);
            let vo = f32x4_add(vd, f32x4_mul(vs, vx));
            v128_store(dp.add(i) as *mut v128, vo);
            i += 4;
        }
        while i < n {
            *dp.add(i) += scale * *sp.add(i);
            i += 1;
        }
    }
    #[cfg(not(all(target_arch = "wasm32", target_feature = "simd128")))]
    {
        for i in 0..n {
            dst[i] += scale * src[i];
        }
    }
}

#[inline]
fn add_inplace(dst: &mut [f32], src: &[f32]) {
    let n = dst.len();
    #[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
    unsafe {
        let mut i = 0usize;
        let dp = dst.as_mut_ptr();
        let sp = src.as_ptr();
        while i + 4 <= n {
            let vd = v128_load(dp.add(i) as *const v128);
            let vx = v128_load(sp.add(i) as *const v128);
            v128_store(dp.add(i) as *mut v128, f32x4_add(vd, vx));
            i += 4;
        }
        while i < n {
            *dp.add(i) += *sp.add(i);
            i += 1;
        }
    }
    #[cfg(not(all(target_arch = "wasm32", target_feature = "simd128")))]
    {
        for i in 0..n {
            dst[i] += src[i];
        }
    }
}

fn softmax(x: &mut [f32]) {
    if x.is_empty() {
        return;
    }
    let mut max_val = x[0];
    for &v in &x[1..] {
        if v > max_val {
            max_val = v;
        }
    }
    let mut sum = 0.0f32;
    for v in x.iter_mut() {
        *v = (*v - max_val).exp();
        sum += *v;
    }
    let inv = 1.0f32 / sum;
    for v in x.iter_mut() {
        *v *= inv;
    }
}

// ---------------------------------------------------------------------------
// Transformer & Telemetry State
// ---------------------------------------------------------------------------

/// Compact per-layer actual-input layout in `act_inputs`:
/// For each layer l in 0..n_layers (stride = 5*dim + hidden_dim):
///   + 0*dim .. 1*dim              : rms_att_in[l]   (input to rms_att_weight[l])
///   + 1*dim .. 2*dim              : att_qkv_in[l]   (input to wq[l], wk[l], wv[l])
///   + 2*dim .. 3*dim              : att_wo_in[l]    (input to wo[l])
///   + 3*dim .. 4*dim              : rms_ffn_in[l]   (input to rms_ffn_weight[l])
///   + 4*dim .. 5*dim              : ffn_w13_in[l]   (input to w1[l], w3[l])
///   + 5*dim .. 5*dim + hidden_dim : ffn_w2_in[l]    (input to w2[l])
/// After all layers (offset = n_layers * (5*dim + hidden_dim)):
///   + 0*dim .. 1*dim              : rms_final_in    (input to rms_final_weight)
///   + 1*dim .. 2*dim              : final_x         (input to wcls)
pub struct Transformer {
    pub config: Config,
    pub offsets: WeightOffsets,
    pub orig_weights: Vec<f32>,
    pub weights: Vec<f32>,

    // Runtime buffers
    pub x: Vec<f32>,
    pub xb: Vec<f32>,
    pub xb2: Vec<f32>,
    pub hb: Vec<f32>,
    pub hb2: Vec<f32>,
    pub q: Vec<f32>,
    pub key_cache: Vec<f32>,   // (n_layers, seq_len, kv_dim)
    pub value_cache: Vec<f32>, // (n_layers, seq_len, kv_dim)
    pub logits: Vec<f32>,      // (vocab_size,)
    pub probs: Vec<f32>,       // (vocab_size,)

    // Full telemetry exposed per token
    pub att_weights: Vec<f32>, // (n_layers, n_heads, seq_len)
    pub act_inputs: Vec<f32>,  // packed actual inputs to every weight tensor
    pub layer_x: Vec<f32>,     // ((n_layers + 1), dim) residual stream snapshots
    pub last_pos: usize,
    pub last_token: usize,

    // Sampler RNG state
    pub rng_state: u64,
    prob_index: Vec<(f32, usize)>,
}

impl Transformer {
    pub fn from_bytes(data: &[u8]) -> Result<Self, &'static str> {
        if data.len() < 28 {
            return Err("Checkpoint too small for 28-byte header");
        }
        let read_i32 = |idx: usize| -> i32 {
            let b = &data[idx * 4..idx * 4 + 4];
            i32::from_le_bytes([b[0], b[1], b[2], b[3]])
        };

        let dim = read_i32(0) as usize;
        let hidden_dim = read_i32(1) as usize;
        let n_layers = read_i32(2) as usize;
        let n_heads = read_i32(3) as usize;
        let n_kv_heads = read_i32(4) as usize;
        let vocab_raw = read_i32(5);
        let seq_len = read_i32(6) as usize;

        let shared_weights = vocab_raw > 0;
        let vocab_size = vocab_raw.unsigned_abs() as usize;

        if dim == 0 || hidden_dim == 0 || n_layers == 0 || n_heads == 0 || n_kv_heads == 0 || vocab_size == 0 || seq_len == 0 {
            return Err("Invalid checkpoint header values");
        }

        let config = Config {
            dim,
            hidden_dim,
            n_layers,
            n_heads,
            n_kv_heads,
            vocab_size,
            seq_len,
            shared_weights,
        };
        let offsets = config.weight_offsets();
        let head_size = config.head_size();
        let rope_skip = seq_len * head_size; // freq_cis_real + freq_cis_imag in llama2.c v0

        let float_data_bytes = data.len() - 28;
        if float_data_bytes % 4 != 0 {
            return Err("Checkpoint byte size misaligned");
        }
        let total_file_floats = float_data_bytes / 4;
        let needed_file_floats = if shared_weights {
            offsets.total_trainable_without_unshared_cls
        } else {
            offsets.total_trainable_without_unshared_cls + rope_skip + vocab_size * dim
        };
        if total_file_floats < needed_file_floats {
            return Err("Checkpoint file truncated");
        }

        let read_f32_at = |float_idx: usize| -> f32 {
            let off = 28 + float_idx * 4;
            f32::from_le_bytes([data[off], data[off + 1], data[off + 2], data[off + 3]])
        };

        let mut orig_weights = Vec::with_capacity(offsets.total_weights);
        // Copy all weights up through rms_final_weight
        for i in 0..offsets.total_trainable_without_unshared_cls {
            orig_weights.push(read_f32_at(i));
        }
        // If unshared wcls, skip legacy rope freqs and copy wcls
        if !shared_weights {
            let wcls_file_start = offsets.total_trainable_without_unshared_cls + rope_skip;
            for i in 0..(vocab_size * dim) {
                orig_weights.push(read_f32_at(wcls_file_start + i));
            }
        }
        let weights = orig_weights.clone();

        let kv_dim = config.kv_dim();
        let layer_act_stride = 5 * dim + hidden_dim;
        let act_inputs_len = n_layers * layer_act_stride + 2 * dim;

        Ok(Self {
            config,
            offsets,
            orig_weights,
            weights,
            x: vec![0.0; dim],
            xb: vec![0.0; dim],
            xb2: vec![0.0; dim],
            hb: vec![0.0; hidden_dim],
            hb2: vec![0.0; hidden_dim],
            q: vec![0.0; dim],
            key_cache: vec![0.0; n_layers * seq_len * kv_dim],
            value_cache: vec![0.0; n_layers * seq_len * kv_dim],
            logits: vec![0.0; vocab_size],
            probs: vec![0.0; vocab_size],
            att_weights: vec![0.0; n_layers * n_heads * seq_len],
            act_inputs: vec![0.0; act_inputs_len],
            layer_x: vec![0.0; (n_layers + 1) * dim],
            last_pos: 0,
            last_token: 0,
            rng_state: 0x123456789abcdef0,
            prob_index: vec![(0.0, 0); vocab_size],
        })
    }

    pub fn reset_kv_cache(&mut self) {
        self.key_cache.fill(0.0);
        self.value_cache.fill(0.0);
        self.att_weights.fill(0.0);
        self.act_inputs.fill(0.0);
        self.layer_x.fill(0.0);
        self.last_pos = 0;
        self.last_token = 0;
    }

    pub fn restore_all_weights(&mut self) {
        self.weights.copy_from_slice(&self.orig_weights);
    }

    pub fn apply_black_hole_indices(&mut self, indices: &[u32]) {
        self.weights.copy_from_slice(&self.orig_weights);
        let len = self.weights.len();
        for &idx in indices {
            let i = idx as usize;
            if i < len {
                self.weights[i] = 0.0;
            }
        }
    }

    pub fn forward(&mut self, token: usize, pos: usize) -> &[f32] {
        let p = self.config;
        let o = self.offsets;
        let dim = p.dim;
        let kv_dim = p.kv_dim();
        let kv_mul = p.kv_mul();
        let hidden_dim = p.hidden_dim;
        let head_size = p.head_size();
        let layer_act_stride = 5 * dim + hidden_dim;

        let tok = token.min(p.vocab_size - 1);
        let pos = pos.min(p.seq_len - 1);
        self.last_token = tok;
        self.last_pos = pos;

        // 1. Token embedding lookup
        let emb_start = o.token_embedding_table + tok * dim;
        self.x.copy_from_slice(&self.weights[emb_start..emb_start + dim]);
        self.layer_x[0..dim].copy_from_slice(&self.x);

        // 2. Transformer layers
        for l in 0..p.n_layers {
            let act_base = l * layer_act_stride;

            // 2a. Attention RMSNorm (recording normalized input to rms_att_weight)
            let rms_att_w = &self.weights[o.rms_att_weight + l * dim..o.rms_att_weight + (l + 1) * dim];
            rmsnorm_with_input(
                &mut self.xb,
                &mut self.act_inputs[act_base..act_base + dim],
                &self.x,
                rms_att_w,
            );

            // Record actual input to wq, wk, wv
            self.act_inputs[act_base + dim..act_base + 2 * dim].copy_from_slice(&self.xb);

            // Key & Value pointers in KV cache
            let loff = l * p.seq_len * kv_dim;
            let k_off = loff + pos * kv_dim;
            let v_off = loff + pos * kv_dim;

            // QKV matmuls
            matmul(
                &mut self.q,
                &self.xb,
                &self.weights[o.wq + l * dim * dim..o.wq + (l + 1) * dim * dim],
                dim,
                dim,
            );
            matmul(
                &mut self.key_cache[k_off..k_off + kv_dim],
                &self.xb,
                &self.weights[o.wk + l * dim * kv_dim..o.wk + (l + 1) * dim * kv_dim],
                dim,
                kv_dim,
            );
            matmul(
                &mut self.value_cache[v_off..v_off + kv_dim],
                &self.xb,
                &self.weights[o.wv + l * dim * kv_dim..o.wv + (l + 1) * dim * kv_dim],
                dim,
                kv_dim,
            );

            // RoPE relative positional encoding
            let mut i = 0usize;
            while i < dim {
                let head_dim = i % head_size;
                let freq = 1.0f32 / (10000.0f32).powf((head_dim as f32) / (head_size as f32));
                let val = (pos as f32) * freq;
                let fcr = val.cos();
                let fci = val.sin();

                let q0 = self.q[i];
                let q1 = self.q[i + 1];
                self.q[i] = q0 * fcr - q1 * fci;
                self.q[i + 1] = q0 * fci + q1 * fcr;

                if i < kv_dim {
                    let k0 = self.key_cache[k_off + i];
                    let k1 = self.key_cache[k_off + i + 1];
                    self.key_cache[k_off + i] = k0 * fcr - k1 * fci;
                    self.key_cache[k_off + i + 1] = k0 * fci + k1 * fcr;
                }
                i += 2;
            }

            // Multi-head attention across all heads
            let inv_sqrt_hs = 1.0f32 / (head_size as f32).sqrt();
            let att_layer_off = l * p.n_heads * p.seq_len;
            for h in 0..p.n_heads {
                let q_head = &self.q[h * head_size..(h + 1) * head_size];
                let att_off = att_layer_off + h * p.seq_len;
                let att_slice = &mut self.att_weights[att_off..att_off + pos + 1];
                let kv_head_off = (h / kv_mul) * head_size;

                for t in 0..=pos {
                    let kt_start = loff + t * kv_dim + kv_head_off;
                    let k_head = &self.key_cache[kt_start..kt_start + head_size];
                    att_slice[t] = dot_f32(q_head, k_head) * inv_sqrt_hs;
                }

                softmax(att_slice);

                // Zero stale positions after pos for clean telemetry
                if pos + 1 < p.seq_len {
                    // Only clear one slot ahead if needed; caller reads 0..=pos
                    self.att_weights[att_off + pos + 1] = 0.0;
                }

                let xb_head = &mut self.xb[h * head_size..(h + 1) * head_size];
                xb_head.fill(0.0);
                for t in 0..=pos {
                    let a = self.att_weights[att_off + t];
                    let vt_start = loff + t * kv_dim + kv_head_off;
                    let v_head = &self.value_cache[vt_start..vt_start + head_size];
                    axpy_inplace(xb_head, v_head, a);
                }
            }

            // Record actual input to wo
            self.act_inputs[act_base + 2 * dim..act_base + 3 * dim].copy_from_slice(&self.xb);

            // Output projection matmul
            matmul(
                &mut self.xb2,
                &self.xb,
                &self.weights[o.wo + l * dim * dim..o.wo + (l + 1) * dim * dim],
                dim,
                dim,
            );

            // Residual connection
            add_inplace(&mut self.x, &self.xb2);

            // 2b. FFN RMSNorm (recording normalized input to rms_ffn_weight)
            let rms_ffn_w = &self.weights[o.rms_ffn_weight + l * dim..o.rms_ffn_weight + (l + 1) * dim];
            rmsnorm_with_input(
                &mut self.xb,
                &mut self.act_inputs[act_base + 3 * dim..act_base + 4 * dim],
                &self.x,
                rms_ffn_w,
            );

            // Record actual input to w1 and w3
            self.act_inputs[act_base + 4 * dim..act_base + 5 * dim].copy_from_slice(&self.xb);

            // FFN w1 and w3
            matmul(
                &mut self.hb,
                &self.xb,
                &self.weights[o.w1 + l * dim * hidden_dim..o.w1 + (l + 1) * dim * hidden_dim],
                dim,
                hidden_dim,
            );
            matmul(
                &mut self.hb2,
                &self.xb,
                &self.weights[o.w3 + l * dim * hidden_dim..o.w3 + (l + 1) * dim * hidden_dim],
                dim,
                hidden_dim,
            );

            // SwiGLU non-linearity
            for j in 0..hidden_dim {
                let mut val = self.hb[j];
                val *= 1.0f32 / (1.0f32 + (-val).exp());
                val *= self.hb2[j];
                self.hb[j] = val;
            }

            // Record actual input to w2
            self.act_inputs[act_base + 5 * dim..act_base + 5 * dim + hidden_dim]
                .copy_from_slice(&self.hb);

            // FFN w2
            matmul(
                &mut self.xb,
                &self.hb,
                &self.weights[o.w2 + l * dim * hidden_dim..o.w2 + (l + 1) * dim * hidden_dim],
                hidden_dim,
                dim,
            );

            // Residual connection
            add_inplace(&mut self.x, &self.xb);

            // Snapshot post-layer residual stream
            self.layer_x[(l + 1) * dim..(l + 2) * dim].copy_from_slice(&self.x);
        }

        // 3. Final RMSNorm
        let final_act_base = p.n_layers * layer_act_stride;
        let rms_final_w = &self.weights[o.rms_final_weight..o.rms_final_weight + dim];
        rmsnorm_with_input(
            &mut self.xb,
            &mut self.act_inputs[final_act_base..final_act_base + dim],
            &self.x,
            rms_final_w,
        );
        self.x.copy_from_slice(&self.xb);
        self.act_inputs[final_act_base + dim..final_act_base + 2 * dim].copy_from_slice(&self.x);

        // 4. Classifier into logits
        matmul(
            &mut self.logits,
            &self.x,
            &self.weights[o.wcls..o.wcls + p.vocab_size * dim],
            dim,
            p.vocab_size,
        );

        // Also compute probabilities snapshot (temperature 1.0) for telemetry/visuals
        self.probs.copy_from_slice(&self.logits);
        softmax(&mut self.probs);

        &self.logits
    }

    pub fn set_rng_seed(&mut self, seed: u64) {
        self.rng_state = if seed == 0 { 1 } else { seed };
    }

    #[inline]
    fn random_u32(&mut self) -> u32 {
        let mut s = self.rng_state;
        s ^= s >> 12;
        s ^= s << 25;
        s ^= s >> 27;
        self.rng_state = s;
        ((s.wrapping_mul(0x2545F4914F6CDD1Du64)) >> 32) as u32
    }

    #[inline]
    fn random_f32(&mut self) -> f32 {
        ((self.random_u32() >> 8) as f32) / 16777216.0f32
    }

    pub fn sample(&mut self, temperature: f32, topp: f32) -> usize {
        let n = self.config.vocab_size;
        if temperature == 0.0 {
            let mut max_i = 0usize;
            let mut max_v = self.logits[0];
            for i in 1..n {
                if self.logits[i] > max_v {
                    max_v = self.logits[i];
                    max_i = i;
                }
            }
            return max_i;
        }

        // Work on probs buffer so raw logits remain untouched for inspection
        for i in 0..n {
            self.probs[i] = self.logits[i] / temperature;
        }
        softmax(&mut self.probs);
        let coin = self.random_f32();

        if topp <= 0.0 || topp >= 1.0 {
            let mut cdf = 0.0f32;
            for i in 0..n {
                cdf += self.probs[i];
                if coin < cdf {
                    return i;
                }
            }
            return n - 1;
        }

        // Top-p (nucleus) sampling — matching llama2.c exactly
        let cutoff = (1.0f32 - topp) / ((n - 1) as f32);
        let mut n0 = 0usize;
        for i in 0..n {
            if self.probs[i] >= cutoff {
                self.prob_index[n0] = (self.probs[i], i);
                n0 += 1;
            }
        }
        self.prob_index[..n0].sort_unstable_by(|a, b| {
            if a.0 > b.0 {
                Ordering::Less
            } else if a.0 < b.0 {
                Ordering::Greater
            } else {
                Ordering::Equal
            }
        });

        let mut cumulative_prob = 0.0f32;
        let mut last_idx = n0.saturating_sub(1);
        for i in 0..n0 {
            cumulative_prob += self.prob_index[i].0;
            if cumulative_prob > topp {
                last_idx = i;
                break;
            }
        }

        let r = coin * cumulative_prob;
        let mut cdf = 0.0f32;
        for i in 0..=last_idx {
            cdf += self.prob_index[i].0;
            if r < cdf {
                return self.prob_index[i].1;
            }
        }
        self.prob_index[last_idx].1
    }
}

// ---------------------------------------------------------------------------
// BPE Tokenizer (100% parity with llama2.c tok512.bin)
// ---------------------------------------------------------------------------

pub struct Tokenizer {
    pub vocab: Vec<Vec<u8>>,
    pub vocab_scores: Vec<f32>,
    sorted_vocab: Vec<(Vec<u8>, usize)>,
    pub vocab_size: usize,
    pub max_token_length: usize,
}

impl Tokenizer {
    pub fn from_bytes(data: &[u8], vocab_size: usize) -> Result<Self, &'static str> {
        if data.len() < 4 {
            return Err("Tokenizer file too small");
        }
        let max_token_length = i32::from_le_bytes([data[0], data[1], data[2], data[3]]) as usize;
        let mut cursor = 4usize;

        let mut vocab = Vec::with_capacity(vocab_size);
        let mut vocab_scores = Vec::with_capacity(vocab_size);

        for _ in 0..vocab_size {
            if cursor + 8 > data.len() {
                return Err("Tokenizer truncated reading score/len");
            }
            let score = f32::from_le_bytes([
                data[cursor],
                data[cursor + 1],
                data[cursor + 2],
                data[cursor + 3],
            ]);
            let len = i32::from_le_bytes([
                data[cursor + 4],
                data[cursor + 5],
                data[cursor + 6],
                data[cursor + 7],
            ]) as usize;
            cursor += 8;
            if cursor + len > data.len() {
                return Err("Tokenizer truncated reading piece");
            }
            vocab_scores.push(score);
            vocab.push(data[cursor..cursor + len].to_vec());
            cursor += len;
        }

        let mut sorted_vocab: Vec<(Vec<u8>, usize)> = vocab
            .iter()
            .enumerate()
            .map(|(i, bytes)| (bytes.clone(), i))
            .collect();
        sorted_vocab.sort_by(|a, b| a.0.cmp(&b.0));

        Ok(Self {
            vocab,
            vocab_scores,
            sorted_vocab,
            vocab_size,
            max_token_length,
        })
    }

    fn str_lookup(&self, key: &[u8]) -> Option<usize> {
        self.sorted_vocab
            .binary_search_by(|(s, _)| s.as_slice().cmp(key))
            .ok()
            .map(|idx| self.sorted_vocab[idx].1)
    }

    pub fn encode(&self, text: &[u8], bos: bool, eos: bool) -> Vec<usize> {
        let mut tokens = Vec::with_capacity(text.len() + 3);
        if bos {
            tokens.push(1);
        }
        if !text.is_empty() {
            if let Some(dummy_prefix) = self.str_lookup(b" ") {
                tokens.push(dummy_prefix);
            }
        }

        // UTF-8 codepoint scan matching llama2.c exactly
        let mut str_buf = Vec::with_capacity(self.max_token_length * 2 + 4);
        let len = text.len();
        let mut c = 0usize;
        while c < len {
            let b = text[c];
            if (b & 0xC0) != 0x80 {
                str_buf.clear();
            }
            str_buf.push(b);

            if c + 1 < len && (text[c + 1] & 0xC0) == 0x80 && str_buf.len() < 4 {
                c += 1;
                continue;
            }

            if let Some(id) = self.str_lookup(&str_buf) {
                tokens.push(id);
            } else {
                for &byte in &str_buf {
                    tokens.push((byte as usize) + 3);
                }
            }
            str_buf.clear();
            c += 1;
        }

        // Iterative BPE merge loop
        let mut merge_buf = Vec::with_capacity(self.max_token_length * 2 + 4);
        loop {
            let mut best_score = -1e10f32;
            let mut best_id: Option<usize> = None;
            let mut best_idx: Option<usize> = None;

            if tokens.len() >= 2 {
                for i in 0..(tokens.len() - 1) {
                    merge_buf.clear();
                    merge_buf.extend_from_slice(&self.vocab[tokens[i]]);
                    merge_buf.extend_from_slice(&self.vocab[tokens[i + 1]]);
                    if let Some(id) = self.str_lookup(&merge_buf) {
                        let sc = self.vocab_scores[id];
                        if sc > best_score {
                            best_score = sc;
                            best_id = Some(id);
                            best_idx = Some(i);
                        }
                    }
                }
            }

            match (best_idx, best_id) {
                (Some(idx), Some(id)) => {
                    tokens[idx] = id;
                    tokens.remove(idx + 1);
                }
                _ => break,
            }
        }

        if eos {
            tokens.push(2);
        }
        tokens
    }

    pub fn decode_bytes(&self, prev_token: usize, token: usize) -> Vec<u8> {
        if token >= self.vocab_size {
            return Vec::new();
        }
        let mut piece: &[u8] = &self.vocab[token];
        // Following BOS (=1), strip leading space (matches llama2.c PR #89)
        if prev_token == 1 && piece.first() == Some(&b' ') {
            piece = &piece[1..];
        }
        // Check for <0xHH> raw byte token
        if piece.len() == 6
            && piece[0] == b'<'
            && piece[1] == b'0'
            && piece[2] == b'x'
            && piece[5] == b'>'
        {
            if let (Some(hi), Some(lo)) = (hex_val(piece[3]), hex_val(piece[4])) {
                return vec![(hi << 4) | lo];
            }
        }
        piece.to_vec()
    }
}

#[inline]
fn hex_val(b: u8) -> Option<u8> {
    match b {
        b'0'..=b'9' => Some(b - b'0'),
        b'a'..=b'f' => Some(b - b'a' + 10),
        b'A'..=b'F' => Some(b - b'A' + 10),
        _ => None,
    }
}

// ---------------------------------------------------------------------------
// Global Engine Singleton for Single-Threaded WASM C-ABI
// ---------------------------------------------------------------------------

struct EngineSlot {
    inner: UnsafeCell<EngineState>,
}
unsafe impl Sync for EngineSlot {}

struct EngineState {
    model: Option<Transformer>,
    tokenizer: Option<Tokenizer>,
}

static ENGINE: EngineSlot = EngineSlot {
    inner: UnsafeCell::new(EngineState {
        model: None,
        tokenizer: None,
    }),
};

#[inline]
unsafe fn state_mut() -> &'static mut EngineState {
    &mut *ENGINE.inner.get()
}

// ---------------------------------------------------------------------------
// WASM C-ABI Exports
// ---------------------------------------------------------------------------

#[no_mangle]
pub extern "C" fn alloc(size: usize) -> *mut u8 {
    let align = 16usize;
    let size = size.max(1);
    let layout = match Layout::from_size_align(size, align) {
        Ok(l) => l,
        Err(_) => return core::ptr::null_mut(),
    };
    unsafe { std_alloc(layout) }
}

#[no_mangle]
pub extern "C" fn dealloc(ptr: *mut u8, size: usize) {
    if ptr.is_null() {
        return;
    }
    let align = 16usize;
    let size = size.max(1);
    if let Ok(layout) = Layout::from_size_align(size, align) {
        unsafe { std_dealloc(ptr, layout) }
    }
}

#[no_mangle]
pub extern "C" fn init_model(ptr: *const u8, len: usize) -> i32 {
    if ptr.is_null() || len < 28 {
        return -1;
    }
    let slice = unsafe { core::slice::from_raw_parts(ptr, len) };
    match Transformer::from_bytes(slice) {
        Ok(t) => {
            unsafe {
                state_mut().model = Some(t);
            }
            0
        }
        Err(_) => -2,
    }
}

#[no_mangle]
pub extern "C" fn init_tokenizer(ptr: *const u8, len: usize) -> i32 {
    if ptr.is_null() || len < 4 {
        return -1;
    }
    let st = unsafe { state_mut() };
    let vocab_size = match &st.model {
        Some(m) => m.config.vocab_size,
        None => 512,
    };
    let slice = unsafe { core::slice::from_raw_parts(ptr, len) };
    match Tokenizer::from_bytes(slice, vocab_size) {
        Ok(tok) => {
            st.tokenizer = Some(tok);
            0
        }
        Err(_) => -2,
    }
}

#[no_mangle]
pub extern "C" fn get_dim() -> i32 {
    unsafe { state_mut().model.as_ref().map_or(0, |m| m.config.dim as i32) }
}
#[no_mangle]
pub extern "C" fn get_hidden_dim() -> i32 {
    unsafe { state_mut().model.as_ref().map_or(0, |m| m.config.hidden_dim as i32) }
}
#[no_mangle]
pub extern "C" fn get_n_layers() -> i32 {
    unsafe { state_mut().model.as_ref().map_or(0, |m| m.config.n_layers as i32) }
}
#[no_mangle]
pub extern "C" fn get_n_heads() -> i32 {
    unsafe { state_mut().model.as_ref().map_or(0, |m| m.config.n_heads as i32) }
}
#[no_mangle]
pub extern "C" fn get_n_kv_heads() -> i32 {
    unsafe { state_mut().model.as_ref().map_or(0, |m| m.config.n_kv_heads as i32) }
}
#[no_mangle]
pub extern "C" fn get_vocab_size() -> i32 {
    unsafe { state_mut().model.as_ref().map_or(0, |m| m.config.vocab_size as i32) }
}
#[no_mangle]
pub extern "C" fn get_seq_len() -> i32 {
    unsafe { state_mut().model.as_ref().map_or(0, |m| m.config.seq_len as i32) }
}
#[no_mangle]
pub extern "C" fn get_shared_weights() -> i32 {
    unsafe {
        state_mut()
            .model
            .as_ref()
            .map_or(0, |m| if m.config.shared_weights { 1 } else { 0 })
    }
}
#[no_mangle]
pub extern "C" fn get_total_weights() -> i32 {
    unsafe { state_mut().model.as_ref().map_or(0, |m| m.weights.len() as i32) }
}

#[no_mangle]
pub extern "C" fn get_weights_ptr() -> *mut f32 {
    unsafe {
        state_mut()
            .model
            .as_mut()
            .map_or(core::ptr::null_mut(), |m| m.weights.as_mut_ptr())
    }
}

#[no_mangle]
pub extern "C" fn get_orig_weights_ptr() -> *const f32 {
    unsafe {
        state_mut()
            .model
            .as_ref()
            .map_or(core::ptr::null(), |m| m.orig_weights.as_ptr())
    }
}

#[no_mangle]
pub extern "C" fn get_act_inputs_ptr() -> *const f32 {
    unsafe {
        state_mut()
            .model
            .as_ref()
            .map_or(core::ptr::null(), |m| m.act_inputs.as_ptr())
    }
}

#[no_mangle]
pub extern "C" fn get_act_inputs_len() -> i32 {
    unsafe { state_mut().model.as_ref().map_or(0, |m| m.act_inputs.len() as i32) }
}

#[no_mangle]
pub extern "C" fn get_att_weights_ptr() -> *const f32 {
    unsafe {
        state_mut()
            .model
            .as_ref()
            .map_or(core::ptr::null(), |m| m.att_weights.as_ptr())
    }
}

#[no_mangle]
pub extern "C" fn get_att_weights_len() -> i32 {
    unsafe { state_mut().model.as_ref().map_or(0, |m| m.att_weights.len() as i32) }
}

#[no_mangle]
pub extern "C" fn get_logits_ptr() -> *const f32 {
    unsafe {
        state_mut()
            .model
            .as_ref()
            .map_or(core::ptr::null(), |m| m.logits.as_ptr())
    }
}

#[no_mangle]
pub extern "C" fn get_probs_ptr() -> *const f32 {
    unsafe {
        state_mut()
            .model
            .as_ref()
            .map_or(core::ptr::null(), |m| m.probs.as_ptr())
    }
}

#[no_mangle]
pub extern "C" fn get_layer_x_ptr() -> *const f32 {
    unsafe {
        state_mut()
            .model
            .as_ref()
            .map_or(core::ptr::null(), |m| m.layer_x.as_ptr())
    }
}

#[no_mangle]
pub extern "C" fn reset_kv_cache() {
    unsafe {
        if let Some(m) = state_mut().model.as_mut() {
            m.reset_kv_cache();
        }
    }
}

#[no_mangle]
pub extern "C" fn restore_all_weights() {
    unsafe {
        if let Some(m) = state_mut().model.as_mut() {
            m.restore_all_weights();
        }
    }
}

#[no_mangle]
pub extern "C" fn apply_black_hole_indices(ptr: *const u32, count: usize) {
    unsafe {
        if let Some(m) = state_mut().model.as_mut() {
            if ptr.is_null() || count == 0 {
                m.restore_all_weights();
            } else {
                let slice = core::slice::from_raw_parts(ptr, count);
                m.apply_black_hole_indices(slice);
            }
        }
    }
}

#[no_mangle]
pub extern "C" fn set_rng_seed(lo: u32, hi: u32) {
    unsafe {
        if let Some(m) = state_mut().model.as_mut() {
            let seed = (lo as u64) | ((hi as u64) << 32);
            m.set_rng_seed(seed);
        }
    }
}

#[no_mangle]
pub extern "C" fn forward_token(token: i32, pos: i32) -> i32 {
    if token < 0 || pos < 0 {
        return -1;
    }
    unsafe {
        match state_mut().model.as_mut() {
            Some(m) => {
                m.forward(token as usize, pos as usize);
                0
            }
            None => -2,
        }
    }
}

#[no_mangle]
pub extern "C" fn sample_token(temperature: f32, topp: f32) -> i32 {
    unsafe {
        match state_mut().model.as_mut() {
            Some(m) => m.sample(temperature, topp) as i32,
            None => -1,
        }
    }
}

#[no_mangle]
pub extern "C" fn encode_prompt(
    text_ptr: *const u8,
    text_len: usize,
    bos: i32,
    eos: i32,
    out_ptr: *mut i32,
    max_tokens: usize,
) -> i32 {
    if out_ptr.is_null() {
        return -1;
    }
    unsafe {
        let tok = match state_mut().tokenizer.as_ref() {
            Some(t) => t,
            None => return -2,
        };
        let bytes = if text_ptr.is_null() || text_len == 0 {
            &[]
        } else {
            core::slice::from_raw_parts(text_ptr, text_len)
        };
        let encoded = tok.encode(bytes, bos != 0, eos != 0);
        let n = encoded.len().min(max_tokens);
        let out = core::slice::from_raw_parts_mut(out_ptr, n);
        for i in 0..n {
            out[i] = encoded[i] as i32;
        }
        n as i32
    }
}

#[no_mangle]
pub extern "C" fn decode_token(
    prev_token: i32,
    token: i32,
    out_ptr: *mut u8,
    max_len: usize,
) -> i32 {
    if out_ptr.is_null() || token < 0 {
        return -1;
    }
    unsafe {
        let tok = match state_mut().tokenizer.as_ref() {
            Some(t) => t,
            None => return -2,
        };
        let bytes = tok.decode_bytes(prev_token.max(0) as usize, token as usize);
        let n = bytes.len().min(max_len);
        let out = core::slice::from_raw_parts_mut(out_ptr, n);
        out.copy_from_slice(&bytes[..n]);
        n as i32
    }
}

#[no_mangle]
pub extern "C" fn get_vocab_token(token: i32, out_ptr: *mut u8, max_len: usize) -> i32 {
    if out_ptr.is_null() || token < 0 {
        return -1;
    }
    unsafe {
        let tok = match state_mut().tokenizer.as_ref() {
            Some(t) => t,
            None => return -2,
        };
        let t = token as usize;
        if t >= tok.vocab_size {
            return -3;
        }
        let bytes = &tok.vocab[t];
        let n = bytes.len().min(max_len);
        let out = core::slice::from_raw_parts_mut(out_ptr, n);
        out.copy_from_slice(&bytes[..n]);
        n as i32
    }
}

#[no_mangle]
pub extern "C" fn has_simd128() -> i32 {
    #[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
    {
        1
    }
    #[cfg(not(all(target_arch = "wasm32", target_feature = "simd128")))]
    {
        0
    }
}
