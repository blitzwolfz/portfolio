#!/usr/bin/env node
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import path from 'node:path';

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const wasmPath = path.join(root, 'assets', 'galaxy_engine.wasm');
const ckptPath = path.join(root, 'assets', 'stories260K.bin');
const tokPath = path.join(root, 'assets', 'tok512.bin');
const refBin = process.argv[2];

const wasmBytes = fs.readFileSync(wasmPath);
const ckptBytes = fs.readFileSync(ckptPath);
const tokBytes = fs.readFileSync(tokPath);

const { instance } = await WebAssembly.instantiate(wasmBytes, {});
const ex = instance.exports;

const simd = ex.has_simd128();
console.log(`WASM loaded (${wasmBytes.length} bytes), SIMD128 enabled: ${simd === 1}`);
if (simd !== 1) throw new Error('Expected WASM SIMD128 to be enabled!');

function copyToWasm(bytes) {
  const ptr = ex.alloc(bytes.length);
  new Uint8Array(ex.memory.buffer, ptr, bytes.length).set(bytes);
  return ptr;
}

const ckptPtr = copyToWasm(ckptBytes);
const rcModel = ex.init_model(ckptPtr, ckptBytes.length);
ex.dealloc(ckptPtr, ckptBytes.length);
if (rcModel !== 0) throw new Error(`init_model failed: ${rcModel}`);

const tokPtr = copyToWasm(tokBytes);
const rcTok = ex.init_tokenizer(tokPtr, tokBytes.length);
ex.dealloc(tokPtr, tokBytes.length);
if (rcTok !== 0) throw new Error(`init_tokenizer failed: ${rcTok}`);

console.log(
  `Config: dim=${ex.get_dim()} hidden=${ex.get_hidden_dim()} layers=${ex.get_n_layers()} ` +
  `heads=${ex.get_n_heads()} kv_heads=${ex.get_n_kv_heads()} vocab=${ex.get_vocab_size()} ` +
  `seq_len=${ex.get_seq_len()} shared=${ex.get_shared_weights()} total_weights=${ex.get_total_weights()}`
);

function generateWasm(prompt, steps, temp, seed) {
  ex.reset_kv_cache();
  ex.set_rng_seed(seed >>> 0, Math.floor(seed / 0x100000000) >>> 0);

  const enc = new TextEncoder();
  const dec = new TextDecoder();
  const promptBytes = enc.encode(prompt);
  const pPtr = copyToWasm(promptBytes);
  const maxToks = promptBytes.length + 16;
  const outPtr = ex.alloc(maxToks * 4);
  const nPrompt = ex.encode_prompt(pPtr, promptBytes.length, 1, 0, outPtr, maxToks);
  const promptTokens = Array.from(new Int32Array(ex.memory.buffer, outPtr, nPrompt));
  ex.dealloc(pPtr, promptBytes.length);
  ex.dealloc(outPtr, maxToks * 4);

  const decBuf = ex.alloc(64);
  let token = promptTokens[0];
  let out = '';

  for (let pos = 0; pos < steps; pos++) {
    const rc = ex.forward_token(token, pos);
    if (rc !== 0) throw new Error(`forward_token failed: ${rc}`);

    let next;
    if (pos < promptTokens.length - 1) {
      next = promptTokens[pos + 1];
    } else {
      next = ex.sample_token(temp, 0.9);
    }
    if (next === 1) break;

    const nBytes = ex.decode_token(token, next, decBuf, 64);
    const slice = new Uint8Array(ex.memory.buffer, decBuf, nBytes);
    if (!(nBytes === 1 && !(slice[0] >= 32 && slice[0] <= 126) && ![9, 10, 11, 12, 13].includes(slice[0]))) {
      out += dec.decode(slice);
    }
    token = next;
  }
  ex.dealloc(decBuf, 64);
  return out;
}

const tests = [
  { prompt: 'Once upon a time', steps: 80, temp: 0.0, seed: 42 },
  { prompt: 'One day, a little dog', steps: 80, temp: 0.0, seed: 42 },
  { prompt: 'The sun was bright', steps: 60, temp: 0.8, seed: 1337 },
  { prompt: '', steps: 50, temp: 0.0, seed: 42 },
];

let allPassed = true;
for (const t of tests) {
  const wasmOut = generateWasm(t.prompt, t.steps, t.temp, t.seed);
  if (refBin) {
    const refArgs = [ckptPath, '-z', tokPath, '-t', String(t.temp), '-n', String(t.steps), '-s', String(t.seed), '-i', t.prompt];
    const refOut = execFileSync(refBin, refArgs, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).replace(/\r?\n$/, '');
    const match = wasmOut === refOut;
    console.log(`\n[prompt=${JSON.stringify(t.prompt)} temp=${t.temp} seed=${t.seed}] match=${match}`);
    if (!match) {
      allPassed = false;
      console.log('  WASM:', JSON.stringify(wasmOut));
      console.log('  REF :', JSON.stringify(refOut));
    } else {
      console.log('  OUT :', wasmOut.slice(0, 110) + (wasmOut.length > 110 ? '…' : ''));
    }
  } else {
    console.log(`[prompt=${JSON.stringify(t.prompt)}]`, wasmOut);
  }
}

// Also verify black-hole weight zeroing mutates output and restoration restores exact parity!
const baseline = generateWasm('Once upon a time', 40, 0.0, 42);
const bhIndices = new Uint32Array(25000);
for (let i = 0; i < bhIndices.length; i++) bhIndices[i] = 32768 + i; // zero early layers
const idxPtr = ex.alloc(bhIndices.byteLength);
new Uint32Array(ex.memory.buffer, idxPtr, bhIndices.length).set(bhIndices);
ex.apply_black_hole_indices(idxPtr, bhIndices.length);
ex.dealloc(idxPtr, bhIndices.byteLength);
const damaged = generateWasm('Once upon a time', 40, 0.0, 42);
ex.restore_all_weights();
const restored = generateWasm('Once upon a time', 40, 0.0, 42);

console.log('\n[Black hole test]');
console.log('  Baseline:', baseline);
console.log('  Damaged :', damaged);
console.log('  Restored matches baseline:', restored === baseline);
if (damaged === baseline) {
  allPassed = false;
  console.error('ERROR: Black hole zeroing did not alter output!');
}
if (restored !== baseline) {
  allPassed = false;
  console.error('ERROR: Weight restoration did not recover exact baseline!');
}

// Verify telemetry buffers are non-zero after forward pass
const attLen = ex.get_att_weights_len();
const actLen = ex.get_act_inputs_len();
const att = new Float32Array(ex.memory.buffer, ex.get_att_weights_ptr(), attLen);
const act = new Float32Array(ex.memory.buffer, ex.get_act_inputs_ptr(), actLen);
const attSumL0H0 = att.slice(0, 40).reduce((a, b) => a + b, 0);
const actEnergy = act.reduce((a, b) => a + Math.abs(b), 0);
console.log(`\n[Telemetry] act_inputs len=${actLen} energy=${actEnergy.toFixed(2)}, L0H0 att sum=${attSumL0H0.toFixed(4)}`);
if (!(attSumL0H0 > 0.99 && attSumL0H0 < 1.01 && actEnergy > 10)) {
  allPassed = false;
  console.error('ERROR: Telemetry buffers unexpected!');
}

if (!allPassed) process.exit(1);
console.log('\nALL VERIFICATION CHECKS PASSED!');
