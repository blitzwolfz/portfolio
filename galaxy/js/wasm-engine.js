// Clean wrapper around the compiled Rust WASM SIMD128 inference engine.
// Supports progressive streaming of stories260K.bin so the first stars appear
// while loading instead of showing a spinner.

const HEADER_BYTES = 28;
const FLOAT_BYTES = 4;

export class GalaxyEngine {
  constructor() {
    this.instance = null;
    this.ex = null;
    this.config = null;
    this.vocab = [];
    this.decBufPtr = 0;
    this.idxBufPtr = 0;
    this.idxBufCap = 0;
    this.textEncoder = new TextEncoder();
    this.textDecoder = new TextDecoder();
  }

  /**
   * Load WASM, tokenizer, and checkpoint with progressive chunk callbacks for
   * the checkpoint floats so the renderer can materialize stars as bytes arrive.
   */
  async load({ wasmUrl, ckptUrl, tokUrl, onHeader, onWeightsChunk }) {
    const [wasmResp, tokResp, ckptResp] = await Promise.all([
      fetch(wasmUrl),
      fetch(tokUrl),
      fetch(ckptUrl),
    ]);

    if (!wasmResp.ok) throw new Error(`Failed to fetch WASM (${wasmResp.status})`);
    if (!tokResp.ok) throw new Error(`Failed to fetch tokenizer (${tokResp.status})`);
    if (!ckptResp.ok) throw new Error(`Failed to fetch model checkpoint (${ckptResp.status})`);

    // Instantiate WASM and read tokenizer in parallel while streaming checkpoint
    const wasmPromise = (async () => {
      if (WebAssembly.instantiateStreaming) {
        try {
          const { instance } = await WebAssembly.instantiateStreaming(wasmResp.clone(), {});
          return instance;
        } catch {
          // Fallback if server MIME type isn't application/wasm
        }
      }
      const bytes = await wasmResp.arrayBuffer();
      const { instance } = await WebAssembly.instantiate(bytes, {});
      return instance;
    })();

    const tokPromise = tokResp.arrayBuffer();

    // Stream checkpoint bytes progressively so stars appear while downloading
    const ckptBytes = await this._streamCheckpoint(ckptResp, { onHeader, onWeightsChunk });
    const [instance, tokBuf] = await Promise.all([wasmPromise, tokPromise]);

    this.instance = instance;
    this.ex = instance.exports;

    // Upload checkpoint & initialize Transformer in WASM
    const ckptPtr = this._copyToWasm(ckptBytes);
    const rcModel = this.ex.init_model(ckptPtr, ckptBytes.byteLength);
    this.ex.dealloc(ckptPtr, ckptBytes.byteLength);
    if (rcModel !== 0) throw new Error(`Model initialization failed (${rcModel})`);

    // Upload tokenizer & initialize BPE vocabulary
    const tokU8 = new Uint8Array(tokBuf);
    const tokPtr = this._copyToWasm(tokU8);
    const rcTok = this.ex.init_tokenizer(tokPtr, tokU8.byteLength);
    this.ex.dealloc(tokPtr, tokU8.byteLength);
    if (rcTok !== 0) throw new Error(`Tokenizer initialization failed (${rcTok})`);

    this.config = {
      dim: this.ex.get_dim(),
      hiddenDim: this.ex.get_hidden_dim(),
      nLayers: this.ex.get_n_layers(),
      nHeads: this.ex.get_n_heads(),
      nKvHeads: this.ex.get_n_kv_heads(),
      vocabSize: this.ex.get_vocab_size(),
      seqLen: this.ex.get_seq_len(),
      sharedWeights: this.ex.get_shared_weights() === 1,
      totalWeights: this.ex.get_total_weights(),
      hasSimd128: this.ex.has_simd128() === 1,
    };

    this.decBufPtr = this.ex.alloc(128);
    this._cacheVocabStrings();
    return this.config;
  }

  async _streamCheckpoint(resp, { onHeader, onWeightsChunk }) {
    const contentLen = parseInt(resp.headers.get('content-length') || '0', 10);
    const expectedTotal = contentLen > 0 ? contentLen : 1056540;

    // Fallback when ReadableStream isn't exposed
    if (!resp.body || !resp.body.getReader) {
      const buf = new Uint8Array(await resp.arrayBuffer());
      const cfg = parseHeader(buf);
      if (onHeader) onHeader(cfg);
      if (onWeightsChunk) {
        const floats = new Float32Array(
          buf.buffer,
          buf.byteOffset + HEADER_BYTES,
          cfg.totalWeights
        );
        onWeightsChunk(0, floats);
      }
      return buf;
    }

    const reader = resp.body.getReader();
    let full = new Uint8Array(expectedTotal);
    let received = 0;
    let headerParsed = false;
    let cfg = null;
    let emittedFloats = 0;

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (received + value.byteLength > full.byteLength) {
        const grown = new Uint8Array(Math.max(full.byteLength * 2, received + value.byteLength));
        grown.set(full.subarray(0, received), 0);
        full = grown;
      }
      full.set(value, received);
      received += value.byteLength;

      if (!headerParsed && received >= HEADER_BYTES) {
        headerParsed = true;
        cfg = parseHeader(full);
        if (onHeader) onHeader(cfg);
      }

      if (headerParsed && onWeightsChunk) {
        const availFloats = Math.min(
          cfg.totalWeights,
          Math.floor((received - HEADER_BYTES) / FLOAT_BYTES)
        );
        if (availFloats > emittedFloats) {
          const count = availFloats - emittedFloats;
          const startByte = HEADER_BYTES + emittedFloats * FLOAT_BYTES;
          // Copy aligned slice so Float32Array works regardless of byte offset
          const sliceBytes = full.slice(startByte, startByte + count * FLOAT_BYTES);
          const chunkFloats = new Float32Array(sliceBytes.buffer);
          onWeightsChunk(emittedFloats, chunkFloats);
          emittedFloats = availFloats;
        }
      }
    }

    return received === full.byteLength ? full : full.subarray(0, received);
  }

  _copyToWasm(u8) {
    const ptr = this.ex.alloc(u8.byteLength);
    new Uint8Array(this.ex.memory.buffer, ptr, u8.byteLength).set(u8);
    return ptr;
  }

  _cacheVocabStrings() {
    const v = this.config.vocabSize;
    this.vocab = new Array(v);
    for (let i = 0; i < v; i++) {
      const n = this.ex.get_vocab_token(i, this.decBufPtr, 128);
      if (n > 0) {
        const bytes = new Uint8Array(this.ex.memory.buffer, this.decBufPtr, n);
        this.vocab[i] = this.textDecoder.decode(bytes);
      } else {
        this.vocab[i] = '';
      }
    }
  }

  getVocabLabel(tokenId) {
    const raw = this.vocab[tokenId] ?? '';
    if (tokenId === 0) return '<unk>';
    if (tokenId === 1) return 'start of story';
    if (tokenId === 2) return 'end of story';
    if (/^<0x[0-9A-Fa-f]{2}>$/.test(raw)) {
      const code = parseInt(raw.slice(3, 5), 16);
      if (code === 10) return 'newline';
      if (code === 32) return 'space';
      if (code >= 33 && code <= 126) return String.fromCharCode(code);
      return `byte ${raw}`;
    }
    return raw;
  }

  getOrigWeightsView() {
    return new Float32Array(
      this.ex.memory.buffer,
      this.ex.get_orig_weights_ptr(),
      this.config.totalWeights
    );
  }

  getLiveWeightsView() {
    return new Float32Array(
      this.ex.memory.buffer,
      this.ex.get_weights_ptr(),
      this.config.totalWeights
    );
  }

  getActInputsView() {
    return new Float32Array(
      this.ex.memory.buffer,
      this.ex.get_act_inputs_ptr(),
      this.ex.get_act_inputs_len()
    );
  }

  getAttWeightsView() {
    return new Float32Array(
      this.ex.memory.buffer,
      this.ex.get_att_weights_ptr(),
      this.ex.get_att_weights_len()
    );
  }

  getLogitsView() {
    return new Float32Array(
      this.ex.memory.buffer,
      this.ex.get_logits_ptr(),
      this.config.vocabSize
    );
  }

  getProbsView() {
    return new Float32Array(
      this.ex.memory.buffer,
      this.ex.get_probs_ptr(),
      this.config.vocabSize
    );
  }

  resetKvCache() {
    this.ex.reset_kv_cache();
  }

  setSeed(seed) {
    const s = Number(seed) || 1;
    this.ex.set_rng_seed(s >>> 0, Math.floor(s / 0x100000000) >>> 0);
  }

  encode(prompt, bos = true, eos = false) {
    const bytes = this.textEncoder.encode(prompt);
    const pPtr = bytes.length > 0 ? this._copyToWasm(bytes) : 0;
    const maxToks = bytes.length + 16;
    const outPtr = this.ex.alloc(maxToks * 4);
    const n = this.ex.encode_prompt(pPtr, bytes.length, bos ? 1 : 0, eos ? 1 : 0, outPtr, maxToks);
    const tokens = Array.from(new Int32Array(this.ex.memory.buffer, outPtr, Math.max(0, n)));
    if (pPtr) this.ex.dealloc(pPtr, bytes.length);
    this.ex.dealloc(outPtr, maxToks * 4);
    return tokens;
  }

  decode(prevToken, token) {
    const n = this.ex.decode_token(prevToken, token, this.decBufPtr, 128);
    if (n <= 0) return '';
    const slice = new Uint8Array(this.ex.memory.buffer, this.decBufPtr, n);
    // Filter non-printable raw control bytes (matching llama2.c safe_printf)
    if (n === 1) {
      const b = slice[0];
      const ok = (b >= 32 && b <= 126) || b === 9 || b === 10 || b === 13;
      if (!ok) return '';
    }
    return this.textDecoder.decode(slice);
  }

  forward(token, pos) {
    const rc = this.ex.forward_token(token, pos);
    if (rc !== 0) throw new Error(`forward_token failed (${rc})`);
  }

  sample(temperature = 0.65, topp = 0.9) {
    return this.ex.sample_token(temperature, topp);
  }

  restoreAllWeights() {
    this.ex.restore_all_weights();
  }

  applyBlackHoleIndices(indicesUint32, count) {
    if (!count || count <= 0) {
      this.ex.restore_all_weights();
      return;
    }
    if (count > this.idxBufCap) {
      if (this.idxBufPtr) this.ex.dealloc(this.idxBufPtr, this.idxBufCap * 4);
      this.idxBufCap = Math.max(count, Math.ceil(count * 1.5));
      this.idxBufPtr = this.ex.alloc(this.idxBufCap * 4);
    }
    new Uint32Array(this.ex.memory.buffer, this.idxBufPtr, count).set(
      indicesUint32.subarray(0, count)
    );
    this.ex.apply_black_hole_indices(this.idxBufPtr, count);
  }
}

export function parseHeader(u8) {
  const dv = new DataView(u8.buffer, u8.byteOffset, HEADER_BYTES);
  const dim = dv.getInt32(0, true);
  const hiddenDim = dv.getInt32(4, true);
  const nLayers = dv.getInt32(8, true);
  const nHeads = dv.getInt32(12, true);
  const nKvHeads = dv.getInt32(16, true);
  const vocabRaw = dv.getInt32(20, true);
  const seqLen = dv.getInt32(24, true);
  const sharedWeights = vocabRaw > 0;
  const vocabSize = Math.abs(vocabRaw);
  const headSize = dim / nHeads;
  const kvDim = (dim * nKvHeads) / nHeads;

  let totalWeights =
    vocabSize * dim +
    nLayers * dim +
    nLayers * dim * (nHeads * headSize) +
    nLayers * dim * kvDim +
    nLayers * dim * kvDim +
    nLayers * (nHeads * headSize) * dim +
    nLayers * dim +
    nLayers * dim * hiddenDim +
    nLayers * hiddenDim * dim +
    nLayers * dim * hiddenDim +
    dim;

  if (!sharedWeights) {
    totalWeights += vocabSize * dim;
  }

  return {
    dim,
    hiddenDim,
    nLayers,
    nHeads,
    nKvHeads,
    vocabSize,
    seqLen,
    sharedWeights,
    totalWeights,
  };
}
