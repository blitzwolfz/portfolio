// Galaxy Layout — Strictly 1 star = 1 real float weight in stories260K.bin (260,032 stars).
// Zero fake or decorative stars.
//
// Macro Galaxy: Lush sweeping multi-turn spiral ribbons matching the reference artwork
//   (radiant oval core -> rich magenta-orchid-indigo spiral ribbons -> deep-space norm halo stars).
// Explorable Living Star Systems (1,412 systems):
//   - Systems    0..511  : 512 Core Vocabulary Word Star Systems (64 weights each)
//   - Systems  512..551  : 40 Attention Head Star Systems (8 heads x 5 layers)
//   - Systems  552..1411 : 860 Feed-Forward Neuron Star Systems (172 neurons x 5 layers, 192 weights each)

export const TENSOR_EMB = 0;
export const TENSOR_RMS_ATT = 1;
export const TENSOR_WQ = 2;
export const TENSOR_WK = 3;
export const TENSOR_WV = 4;
export const TENSOR_WO = 5;
export const TENSOR_RMS_FFN = 6;
export const TENSOR_W1 = 7;
export const TENSOR_W2 = 8;
export const TENSOR_W3 = 9;
export const TENSOR_RMS_FINAL = 10;

export const SYS_TYPE_WORD = 0;
export const SYS_TYPE_HEAD = 1;
export const SYS_TYPE_NEURON = 2;

export const SHELL_SUN = 3; // sentinel for a system's strongest real weight (central sun!)

// GPU Star struct: 10 x 32-bit fields = 40 bytes
// [0] posX (f32)
// [1] posY (f32)
// [2] posZ (f32)
// [3] stage (f32, 0..1 causal wave timing)
// [4] weight (f32, real weight from stories260K.bin)
// [5] actIdx (u32, index into act_inputs[] for actual input)
// [6] meta (u32, kind:4 | layer:4 | head:4 | row:10 | col:10)
// [7] scale (f32, calibrated visual/flare scale)
// [8] sysId (u32, 0..1411 or 0xffffffff for deep-space halo/rim norm stars)
// [9] orbitMeta (u32, shell:2 | subIdx:10 | subCount:10 | sysType:2 | macroSparkle:2)
export const STAR_STRIDE_WORDS = 10;
export const STAR_STRIDE_BYTES = STAR_STRIDE_WORDS * 4;

function hashU32(n) {
  let x = (n | 0) ^ 0x9e3779b9;
  x = Math.imul(x ^ (x >>> 16), 0x85ebca6b);
  x = Math.imul(x ^ (x >>> 13), 0xc2b2ae35);
  x = x ^ (x >>> 16);
  return x >>> 0;
}

function hash01(n) {
  return hashU32(n) / 4294967296;
}

function hashSigned(n) {
  return hash01(n) * 2.0 - 1.0;
}

function hashGauss(n) {
  return (hashSigned(n * 3 + 1) + hashSigned(n * 3 + 2) + hashSigned(n * 3 + 3)) * 0.577;
}

// Smooth ~2.1-turn logarithmic-power spiral creating lush concentric glowing ribbons
export function spiralTheta(r) {
  return 10.8 * Math.pow(Math.max(0.0, r), 0.76);
}

export function packMeta(kind, layer, head, row, col) {
  return (
    ((kind & 0xf) << 0) |
    ((layer & 0xf) << 4) |
    ((head & 0xf) << 8) |
    ((row & 0x3ff) << 12) |
    ((col & 0x3ff) << 22)
  ) >>> 0;
}

export function unpackMeta(meta) {
  return {
    kind: meta & 0xf,
    layer: (meta >>> 4) & 0xf,
    head: (meta >>> 8) & 0xf,
    row: (meta >>> 12) & 0x3ff,
    col: (meta >>> 22) & 0x3ff,
  };
}

export function packOrbitMeta(shell, subIdx, subCount, sysType, macroSparkle = 0) {
  return (
    ((shell & 0x3) << 0) |
    ((subIdx & 0x3ff) << 2) |
    ((subCount & 0x3ff) << 12) |
    ((sysType & 0x3) << 22) |
    ((macroSparkle & 0x3) << 24)
  ) >>> 0;
}

export const ORBIT_RADII = [0.056, 0.100, 0.148];
export const ORBIT_TILTS = [-0.24, 0.18, -0.12];
export const ORBIT_YAWS = [0.35, 1.55, 2.75];

/**
 * Exact 3D galaxy-local position of a star orbiting inside its expanded living star system.
 * Uses the 3 live neuron-driven orbital phases & breathing radial scales — matches WGSL 1:1!
 */
export function computeExpandedStarPos(
  sysCenter,
  orbitMeta,
  orbitPhases = [0, 0, 0],
  orbitBreath = [1, 1, 1],
  precession = 0
) {
  const shell = orbitMeta & 0x3;
  if (shell === SHELL_SUN) {
    return [sysCenter[0], sysCenter[1], sysCenter[2]];
  }
  const subIdx = (orbitMeta >>> 2) & 0x3ff;
  const subCount = Math.max(1, (orbitMeta >>> 12) & 0x3ff);
  const sysType = (orbitMeta >>> 22) & 0x3;

  let R = ORBIT_RADII[shell];
  let extraY = 0;
  if (sysType === SYS_TYPE_WORD) {
    R = shell === 0 ? 0.060 : 0.112;
  } else if (sysType === SYS_TYPE_HEAD) {
    const band = ((subIdx * 17) % 13) / 12.0 - 0.5;
    R += band * 0.028;
    extraY = ((((subIdx * 29) % 13) / 12.0) - 0.5) * 0.018;
  }

  R *= orbitBreath[shell] ?? 1.0;

  const angle = (subIdx / subCount) * Math.PI * 2.0 + shell * 0.41 + (orbitPhases[shell] ?? 0);
  const lx = R * Math.cos(angle);
  const lz = R * Math.sin(angle);
  const ly = extraY;

  const tilt = ORBIT_TILTS[shell] + Math.sin(precession + shell * 1.9) * 0.045;
  const yaw = ORBIT_YAWS[shell] + precession * (shell === 1 ? -0.12 : 0.09);
  const ct = Math.cos(tilt);
  const st = Math.sin(tilt);
  const cy = Math.cos(yaw);
  const sy = Math.sin(yaw);

  const ty = ly * ct - lz * st;
  const tz = ly * st + lz * ct;
  const rx = lx * cy + tz * sy;
  const rz = -lx * sy + tz * cy;

  return [sysCenter[0] + rx, sysCenter[1] + ty, sysCenter[2] + rz];
}

export class GalaxyLayout {
  constructor(config) {
    this.config = config;
    this.totalStars = config.totalWeights;
    const { vocabSize, nLayers, nHeads, hiddenDim } = config;

    this.wordSysOffset = 0;
    this.headSysOffset = vocabSize;
    this.neuronSysOffset = vocabSize + nLayers * nHeads;
    this.totalSystems = vocabSize + nLayers * nHeads + nLayers * hiddenDim;

    this.starBuffer = new ArrayBuffer(this.totalStars * STAR_STRIDE_BYTES);
    this.starF32 = new Float32Array(this.starBuffer);
    this.starU32 = new Uint32Array(this.starBuffer);

    this.posX = new Float32Array(this.totalStars);
    this.posY = new Float32Array(this.totalStars);
    this.posZ = new Float32Array(this.totalStars);
    this.weights = new Float32Array(this.totalStars);
    this.meta = new Uint32Array(this.totalStars);
    this.actIdx = new Uint32Array(this.totalStars);
    this.stage = new Float32Array(this.totalStars);
    this.sysId = new Uint32Array(this.totalStars);
    this.orbitMeta = new Uint32Array(this.totalStars);

    this.systems = new Array(this.totalSystems);
    this.systemMembers = new Array(this.totalSystems);
    for (let s = 0; s < this.totalSystems; s++) this.systemMembers[s] = [];

    // Weight offsets for live neuron physics calculations
    const headSize = config.dim / nHeads;
    const kvDim = (config.dim * config.nKvHeads) / nHeads;
    let off = vocabSize * config.dim;
    off += nLayers * config.dim; // rms_att
    off += nLayers * config.dim * (nHeads * headSize); // wq
    off += nLayers * config.dim * kvDim; // wk
    off += nLayers * config.dim * kvDim; // wv
    off += nLayers * (nHeads * headSize) * config.dim; // wo
    off += nLayers * config.dim; // rms_ffn
    this.w1Offset = off;
    off += nLayers * config.dim * hiddenDim;
    this.w2Offset = off;
    off += nLayers * hiddenDim * config.dim;
    this.w3Offset = off;

    // Compact static Pass 1B crisp-star list (halo norms + macro sparkles + wave-sparkle sample)
    this.staticCrispIds = new Uint32Array(0);
    this.staticCrispMask = new Uint8Array(this.totalStars);

    // Polar spatial grid for <0.4ms picking & black-hole sphere queries
    this.gridRings = 22;
    this.gridSectors = 32;
    this.gridMaxR = 2.35;
    this.bucketOffsets = null;
    this.bucketStars = null;
    this._pickVisited = new Uint8Array(this.gridRings * this.gridSectors);

    this._buildGeometry();
  }

  _buildGeometry() {
    const { dim, hiddenDim, nLayers, nHeads, nKvHeads, vocabSize } = this.config;
    const headSize = dim / nHeads;
    const kvDim = (dim * nKvHeads) / nHeads;
    const layerActStride = 5 * dim + hiddenDim;
    const finalActBase = nLayers * layerActStride;

    const f32 = this.starF32;
    const u32 = this.starU32;
    const px = this.posX;
    const py = this.posY;
    const pz = this.posZ;
    const metaArr = this.meta;
    const actArr = this.actIdx;
    const stageArr = this.stage;
    const sysArr = this.sysId;
    const orbArr = this.orbitMeta;

    const writeStar = (idx, x, y, z, stage, actIdx, meta, scale, sysId, orbitMeta) => {
      px[idx] = x;
      py[idx] = y;
      pz[idx] = z;
      stageArr[idx] = stage;
      actArr[idx] = actIdx;
      metaArr[idx] = meta;
      sysArr[idx] = sysId;
      orbArr[idx] = orbitMeta;

      if (sysId < this.totalSystems) {
        this.systemMembers[sysId].push(idx);
      }

      const b = idx * STAR_STRIDE_WORDS;
      f32[b + 0] = x;
      f32[b + 1] = y;
      f32[b + 2] = z;
      f32[b + 3] = stage;
      f32[b + 4] = 0.0;
      u32[b + 5] = actIdx;
      u32[b + 6] = meta;
      f32[b + 7] = scale;
      u32[b + 8] = sysId;
      u32[b + 9] = orbitMeta;
    };

    // ------------------------------------------------------------------
    // Precompute centers for all 1,412 Star Systems
    // ------------------------------------------------------------------

    // A. Radiant solid oval galactic core: 512 Core Word Star Systems (r = 0..0.26)
    const goldenAngle = 2.399963229728653;
    for (let tok = 0; tok < vocabSize; tok++) {
      const tn = (tok + 0.5) / vocabSize;
      const rBase = 0.26 * Math.pow(tn, 0.72);
      const a = tok * goldenAngle;
      const cx = rBase * Math.cos(a) * 1.28;
      const cz = rBase * Math.sin(a) * 0.84;
      const cy = hashGauss(tok * 113 + 7) * (0.036 * Math.exp(-rBase / 0.11) + 0.004);
      this.systems[tok] = {
        id: tok,
        type: SYS_TYPE_WORD,
        layer: 0,
        index: tok,
        center: [cx, cy, cz],
        r: rBase,
        arm: tok & 1,
        stageBase: 0.02,
        sunStarId: -1,
      };
    }

    // B. 40 Attention Head Systems + 860 Neuron Star Systems along continuous lush spiral ribbons
    const layerR0 = (l) => 0.225 + l * 0.172;
    const layerStage0 = (l) => 0.072 + l * 0.168;

    for (let l = 0; l < nLayers; l++) {
      const r0 = layerR0(l);
      const st0 = layerStage0(l);

      for (let h = 0; h < nHeads; h++) {
        const sid = this.headSysOffset + l * nHeads + h;
        const arm = h & 1;
        const slot = h >> 1;
        const u = (slot + 0.5) / 4.0;
        const rh = r0 + u * 0.158;
        const th = spiralTheta(rh) + arm * Math.PI;
        const y = hashSigned(sid * 73 + 9) * 0.007;
        this.systems[sid] = {
          id: sid,
          type: SYS_TYPE_HEAD,
          layer: l,
          index: h,
          center: [rh * Math.cos(th), y, rh * Math.sin(th)],
          r: rh,
          arm,
          stageBase: st0 + 0.038,
          sunStarId: -1,
        };
      }

      for (let j = 0; j < hiddenDim; j++) {
        const sid = this.neuronSysOffset + l * hiddenDim + j;
        const arm = j & 1;
        const jArm = j >> 1;
        const u = (jArm + 0.5) / (hiddenDim / 2);
        const r = r0 + u * 0.172 + hashGauss(sid * 19 + 3) * 0.010;
        const th = spiralTheta(r) + arm * Math.PI + hashGauss(sid * 47 + 11) * 0.08;
        const y = hashGauss(sid * 67 + 13) * 0.007;
        this.systems[sid] = {
          id: sid,
          type: SYS_TYPE_NEURON,
          layer: l,
          index: j,
          center: [r * Math.cos(th), y, r * Math.sin(th)],
          r,
          arm,
          stageBase: st0 + 0.120,
          sunStarId: -1,
        };
      }
    }

    let cur = 0;

    // 1. token_embedding_table (32,768 stars in the radiant oval core)
    for (let tok = 0; tok < vocabSize; tok++) {
      const sys = this.systems[tok];
      const [cx, cy, cz] = sys.center;
      const rBase = sys.r;
      for (let d = 0; d < dim; d++) {
        const sa = (d / dim) * Math.PI * 2.0 + tok * 0.7;
        const sr = 0.003 + 0.017 * hash01(cur * 31 + 5);
        const x = cx + sr * Math.cos(sa);
        const z = cz + sr * Math.sin(sa);
        const y = cy + hashGauss(cur * 59 + 11) * 0.007;
        const stage = 0.006 + 0.056 * Math.min(1.0, rBase / 0.26);
        const shell = d < 32 ? 0 : 1;
        const subIdx = d % 32;
        const meta = packMeta(TENSOR_EMB, 0, 0, tok, d);
        const oMeta = packOrbitMeta(shell, subIdx, 32, SYS_TYPE_WORD, 0);
        writeStar(cur, x, y, z, stage, finalActBase + dim + d, meta, 0.95, tok, oMeta);
        cur++;
      }
    }

    // 2. rms_att_weight (320 real norm weights twinkling cleanly in the deep-space cosmic halo!)
    for (let l = 0; l < nLayers; l++) {
      const st = layerStage0(l) + 0.006;
      const actBase = l * layerActStride;
      for (let d = 0; d < dim; d++) {
        const th = hash01(cur * 37 + 7) * Math.PI * 2.0;
        const rr = 0.45 + hash01(cur * 53 + 11) * 1.75;
        let yy = hashSigned(cur * 71 + 19) * 0.92;
        if (rr < 1.18 && Math.abs(yy) < 0.36) {
          yy = (yy >= 0 ? 0.40 : -0.40) + hashSigned(cur * 13) * 0.35;
        }
        const roll = hash01(cur * 41 + 3);
        const sp = roll > 0.985 ? 2 : roll > 0.945 ? 1 : 0;
        const meta = packMeta(TENSOR_RMS_ATT, l, 0, 0, d);
        const oMeta = packOrbitMeta(0, 0, 1, 0, sp);
        writeStar(cur, rr * Math.cos(th), yy, rr * Math.sin(th), st, actBase + d, meta, 0.55, 0xffffffff, oMeta);
        cur++;
      }
    }

    // 3-6. Attention head weights (wq, wk, wv, wo) smoothly woven into the plush spiral ribbons
    const headShellCounts = new Uint16Array(nLayers * nHeads * 3);
    const placeAttRibbon = (l, h, kind, row, col, actIdx, stage, sc, shell) => {
      const hLinear = l * nHeads + h;
      const sid = this.headSysOffset + hLinear;
      const sys = this.systems[sid];
      const cr = sys.r;
      const dr = hashGauss(cur * 43 + 11) * 0.042;
      const rr = Math.max(0.18, cr + dr);
      const th = spiralTheta(rr) + sys.arm * Math.PI + hashGauss(cur * 23 + 5) * 0.22;
      const y = sys.center[1] + hashGauss(cur * 61 + 13) * 0.007;
      const subIdx = headShellCounts[hLinear * 3 + shell]++;
      const meta = packMeta(kind, l, h, row, col);
      const oMeta = packOrbitMeta(shell, subIdx, 512, SYS_TYPE_HEAD, 0);
      writeStar(cur, rr * Math.cos(th), y, rr * Math.sin(th), stage, actIdx, meta, sc, sid, oMeta);
      cur++;
    };

    for (let l = 0; l < nLayers; l++) {
      const st = layerStage0(l) + 0.022;
      const actBase = l * layerActStride + dim;
      for (let r = 0; r < dim; r++) {
        const h = (r / headSize) | 0;
        for (let c = 0; c < dim; c++) placeAttRibbon(l, h, TENSOR_WQ, r, c, actBase + c, st, 1.05, 0);
      }
    }
    for (let l = 0; l < nLayers; l++) {
      const st = layerStage0(l) + 0.032;
      const actBase = l * layerActStride + dim;
      for (let r = 0; r < kvDim; r++) {
        const kh = (r / headSize) | 0;
        const h = kh * 2 + (r & 1);
        for (let c = 0; c < dim; c++) placeAttRibbon(l, h, TENSOR_WK, r, c, actBase + c, st, 1.12, 1);
      }
    }
    for (let l = 0; l < nLayers; l++) {
      const st = layerStage0(l) + 0.042;
      const actBase = l * layerActStride + dim;
      for (let r = 0; r < kvDim; r++) {
        const kh = (r / headSize) | 0;
        const h = kh * 2 + ((r + 1) & 1);
        for (let c = 0; c < dim; c++) placeAttRibbon(l, h, TENSOR_WV, r, c, actBase + c, st, 1.45, 1);
      }
    }
    for (let l = 0; l < nLayers; l++) {
      const st = layerStage0(l) + 0.064;
      const actBase = l * layerActStride + 2 * dim;
      for (let r = 0; r < dim; r++) {
        for (let c = 0; c < dim; c++) {
          const h = (c / headSize) | 0;
          placeAttRibbon(l, h, TENSOR_WO, r, c, actBase + c, st, 1.40, 2);
        }
      }
    }

    // 7. rms_ffn_weight (320 real norm weights twinkling in the deep-space halo!)
    for (let l = 0; l < nLayers; l++) {
      const st = layerStage0(l) + 0.082;
      const actBase = l * layerActStride + 3 * dim;
      for (let d = 0; d < dim; d++) {
        const th = hash01(cur * 41 + 3) * Math.PI * 2.0;
        const rr = 0.50 + hash01(cur * 59 + 17) * 1.80;
        let yy = hashSigned(cur * 79 + 23) * 0.96;
        if (rr < 1.18 && Math.abs(yy) < 0.36) {
          yy = (yy >= 0 ? 0.42 : -0.42) + hashSigned(cur * 17) * 0.35;
        }
        const roll = hash01(cur * 47 + 9);
        const sp = roll > 0.985 ? 2 : roll > 0.945 ? 1 : 0;
        const meta = packMeta(TENSOR_RMS_FFN, l, 0, 0, d);
        const oMeta = packOrbitMeta(0, 0, 1, 0, sp);
        writeStar(cur, rr * Math.cos(th), yy, rr * Math.sin(th), st, actBase + d, meta, 0.55, 0xffffffff, oMeta);
        cur++;
      }
    }

    // 8-10. Feed-Forward Neuron Star Systems (860 neurons x 192 weights = 165,120 stars)
    // Placed in plush unbroken ribbons along the 2 grand spiral arms
    const placeNeuronRibbon = (l, j, subIdx, shell, kind, row, col, actIdx, stage, sc) => {
      const sid = this.neuronSysOffset + l * hiddenDim + j;
      const sys = this.systems[sid];
      const cr = sys.r;
      const dr = hashGauss(cur * 29 + 7) * 0.046;
      const rr = Math.max(0.18, cr + dr);
      const th = spiralTheta(rr) + sys.arm * Math.PI + hashGauss(cur * 19 + 3) * 0.24;
      const y = sys.center[1] + hashGauss(cur * 41 + 9) * 0.007;
      const meta = packMeta(kind, l, 0, row, col);
      const oMeta = packOrbitMeta(shell, subIdx, dim, SYS_TYPE_NEURON, 0);
      writeStar(cur, rr * Math.cos(th), y, rr * Math.sin(th), stage, actIdx, meta, sc, sid, oMeta);
      cur++;
    };

    for (let l = 0; l < nLayers; l++) {
      const st = layerStage0(l) + 0.098;
      const actBase = l * layerActStride + 4 * dim;
      for (let r = 0; r < hiddenDim; r++)
        for (let c = 0; c < dim; c++)
          placeNeuronRibbon(l, r, c, 0, TENSOR_W1, r, c, actBase + c, st, 1.15);
    }
    for (let l = 0; l < nLayers; l++) {
      const st = layerStage0(l) + 0.146;
      const actBase = l * layerActStride + 5 * dim;
      for (let r = 0; r < dim; r++)
        for (let c = 0; c < hiddenDim; c++)
          placeNeuronRibbon(l, c, r, 2, TENSOR_W2, r, c, actBase + c, st, 1.22);
    }
    for (let l = 0; l < nLayers; l++) {
      const st = layerStage0(l) + 0.118;
      const actBase = l * layerActStride + 4 * dim;
      for (let r = 0; r < hiddenDim; r++)
        for (let c = 0; c < dim; c++)
          placeNeuronRibbon(l, r, c, 1, TENSOR_W3, r, c, actBase + c, st, 1.18);
    }

    // 11. rms_final_weight (64 crisp outer rim halo beacons!)
    for (let d = 0; d < dim; d++) {
      const th = (d / dim) * Math.PI * 2.0 + 0.15;
      const rr = 1.10 + hashSigned(cur * 13) * 0.14;
      const yy = hashSigned(cur * 29) * 0.08;
      const sp = d % 23 === 0 ? 2 : d % 11 === 0 ? 1 : 0;
      const meta = packMeta(TENSOR_RMS_FINAL, nLayers, 0, 0, d);
      const oMeta = packOrbitMeta(0, 0, 1, 0, sp);
      writeStar(cur, rr * Math.cos(th), yy, rr * Math.sin(th), 0.935, finalActBase + d, meta, 0.65, 0xffffffff, oMeta);
      cur++;
    }

    if (cur !== this.totalStars) {
      throw new Error(`Layout star count mismatch: built ${cur}, expected ${this.totalStars}`);
    }
  }

  setWeightsChunk(startIdx, floatChunk) {
    const f32 = this.starF32;
    const wArr = this.weights;
    const n = Math.min(floatChunk.length, this.totalStars - startIdx);
    for (let i = 0; i < n; i++) {
      const w = floatChunk[i];
      const idx = startIdx + i;
      wArr[idx] = w;
      f32[idx * STAR_STRIDE_WORDS + 4] = w;
    }
  }

  /**
   * Finalize real-weight layout once weights finish downloading:
   * 1. Sculpt lush ribbon cross-section by sign: warm (+) weights concentrate along the luminous
   *    magenta-coral inner ribbon spine; cool (-) weights sweep out into the deep indigo-violet skirt!
   * 2. Promote every star system's strongest real weight to its central sun (SHELL_SUN) and evenly
   *    designate ~26 prominent Neuron Suns along the spiral arms as crisp white ✦ pixel sparkles!
   */
  finalizeWithWeights() {
    const f32 = this.starF32;
    const u32 = this.starU32;
    const px = this.posX;
    const py = this.posY;
    const pz = this.posZ;
    const wArr = this.weights;
    const sysArr = this.sysId;
    const orbArr = this.orbitMeta;

    // 1. Sculpt ribbon cross-section by real sign so arms match the reference's magenta-core / indigo-edge depth
    for (let i = 0; i < this.totalStars; i++) {
      const sid = sysArr[i];
      if (sid >= this.totalSystems) continue;
      const sys = this.systems[sid];
      if (sys.type === SYS_TYPE_WORD) continue;
      const isPos = wArr[i] >= 0;
      const cr = sys.r;
      // Positive weights sit tightly along the bright magenta/orchid spine; negative weights fan softly outward into violet/indigo edges
      const dr = isPos
        ? hashGauss(i * 29 + 7) * 0.036
        : hashGauss(i * 29 + 7) * 0.064 + 0.020;
      const rr = Math.max(0.18, cr + dr);
      const th = spiralTheta(rr) + sys.arm * Math.PI + hashGauss(i * 19 + 3) * 0.24;
      const x = rr * Math.cos(th);
      const z = rr * Math.sin(th);
      px[i] = x;
      pz[i] = z;
      const b = i * STAR_STRIDE_WORDS;
      f32[b + 0] = x;
      f32[b + 2] = z;
    }

    // 2. Promote each star system's strongest real weight to its central sun
    // Evenly distribute ~26 big ✦ sparkles & ~38 medium '+' sparkles across the 860 neuron suns so they look handcrafted!
    for (let sid = 0; sid < this.totalSystems; sid++) {
      const members = this.systemMembers[sid];
      let bestId = -1;
      let bestMag = -1;
      for (let k = 0; k < members.length; k++) {
        const id = members[k];
        const m = Math.abs(wArr[id]);
        if (m > bestMag) {
          bestMag = m;
          bestId = id;
        }
      }
      if (bestId >= 0) {
        const sys = this.systems[sid];
        sys.sunStarId = bestId;
        px[bestId] = sys.center[0];
        py[bestId] = sys.center[1];
        pz[bestId] = sys.center[2];

        let macroSp = 0;
        if (sys.type === SYS_TYPE_NEURON) {
          const nIdx = sid - this.neuronSysOffset;
          if (nIdx % 37 === 7) macroSp = 3; // ~23 iconic big ✦ diamond sparkles evenly spaced along spiral arms
          else if (nIdx % 23 === 3) macroSp = 2; // ~36 medium crisp ✦ sparkles
          else if (nIdx % 17 === 2) macroSp = 1; // subtle '+' sparkles
        } else if (sys.type === SYS_TYPE_HEAD && (sid % 9 === 1)) {
          macroSp = 2;
        }

        const oldOM = orbArr[bestId];
        const newOM = (((oldOM & ~0x3) | SHELL_SUN) & ~(0x3 << 24) | ((macroSp & 0x3) << 24)) >>> 0;
        orbArr[bestId] = newOM;
        const b = bestId * STAR_STRIDE_WORDS;
        f32[b + 0] = sys.center[0];
        f32[b + 1] = sys.center[1];
        f32[b + 2] = sys.center[2];
        u32[b + 9] = newOM;
      }
    }

    this._buildStaticCrispList();
    this._buildSpatialGrid();
  }

  _buildStaticCrispList() {
    const n = this.totalStars;
    const meta = this.meta;
    const orb = this.orbitMeta;
    const mask = this.staticCrispMask;
    mask.fill(0);
    const ids = [];

    for (let i = 0; i < n; i++) {
      const kind = meta[i] & 0xf;
      const isHalo = kind === TENSOR_RMS_ATT || kind === TENSOR_RMS_FFN || kind === TENSOR_RMS_FINAL;
      const macroSp = (orb[i] >>> 24) & 0x3;
      // Include all halo norm stars (704), all macro ✦ sparkle suns (~85), plus ~2,380 evenly-spaced
      // spiral ribbon stars for crisp wave-riding sparkles — reducing Pass 1B from 260,032 to ~3,170 instances!
      if (isHalo || macroSp > 0 || (i % 109) === 0) {
        mask[i] = 1;
        ids.push(i);
      }
    }
    this.staticCrispIds = new Uint32Array(ids);
  }

  _buildSpatialGrid() {
    const nBuckets = this.gridRings * this.gridSectors;
    const counts = new Uint32Array(nBuckets);
    const px = this.posX;
    const pz = this.posZ;
    const maxR = this.gridMaxR;
    const rings = this.gridRings;
    const sectors = this.gridSectors;
    const invTwoPi = 1.0 / (Math.PI * 2.0);

    for (let i = 0; i < this.totalStars; i++) {
      const r = Math.hypot(px[i], pz[i]);
      const ri = Math.min(rings - 1, Math.floor((r / maxR) * rings));
      let a = Math.atan2(pz[i], px[i]);
      if (a < 0) a += Math.PI * 2.0;
      const si = Math.min(sectors - 1, Math.floor(a * invTwoPi * sectors));
      counts[ri * sectors + si]++;
    }

    const offsets = new Uint32Array(nBuckets + 1);
    for (let b = 0; b < nBuckets; b++) offsets[b + 1] = offsets[b] + counts[b];

    const stars = new Uint32Array(this.totalStars);
    const cursor = new Uint32Array(offsets);
    for (let i = 0; i < this.totalStars; i++) {
      const r = Math.hypot(px[i], pz[i]);
      const ri = Math.min(rings - 1, Math.floor((r / maxR) * rings));
      let a = Math.atan2(pz[i], px[i]);
      if (a < 0) a += Math.PI * 2.0;
      const si = Math.min(sectors - 1, Math.floor(a * invTwoPi * sectors));
      stars[cursor[ri * sectors + si]++] = i;
    }

    this.bucketOffsets = offsets;
    this.bucketStars = stars;
  }

  /**
   * Compute live LLM neuron/head/word physics metrics directly from real WASM activations & weights!
   * Drives orbital speed, breathing radius, central sun heartbeat, and signal pulses.
   */
  computeSystemLivePhysics(sysId, engine) {
    if (sysId < 0 || sysId >= this.totalSystems || !engine) {
      return {
        v0: 0.22, v1: -0.16, v2: 0.12,
        b0: 1.0, b1: 1.0, b2: 1.0,
        sunEnergy: 0.3, sunSign: 1,
        metricLabel: '',
        inStrength: 0, outStrength: 0,
      };
    }
    const sys = this.systems[sysId];
    const { dim, hiddenDim, nHeads, seqLen } = this.config;
    const act = engine.getActInputsView();
    const w = engine.getLiveWeightsView();
    const layerActStride = 5 * dim + hiddenDim;

    if (sys.type === SYS_TYPE_NEURON) {
      const l = sys.layer;
      const j = sys.index;
      const xbOff = l * layerActStride + 4 * dim;
      const w1Row = this.w1Offset + (l * hiddenDim + j) * dim;
      const w3Row = this.w3Offset + (l * hiddenDim + j) * dim;

      let gateRaw = 0;
      let upRaw = 0;
      for (let c = 0; c < dim; c++) {
        const x = act[xbOff + c];
        gateRaw += w[w1Row + c] * x;
        upRaw += w[w3Row + c] * x;
      }
      const gateOpen = 1.0 / (1.0 + Math.exp(-gateRaw));
      const neuronAct = act[l * layerActStride + 5 * dim + j] || 0;
      const upMag = Math.min(2.4, Math.abs(upRaw));
      const actMag = Math.min(2.6, Math.abs(neuronAct));

      return {
        v0: 0.25 + 1.85 * gateOpen,
        v1: -(0.18 + 1.45 * upMag),
        v2: 0.14 + 2.15 * actMag,
        b0: 1.0 - 0.11 * gateOpen,
        b1: 1.0 + 0.08 * Math.min(1.5, upMag),
        b2: 1.0 + 0.14 * Math.min(1.6, actMag),
        sunEnergy: Math.min(2.2, 0.22 + actMag * 1.15),
        sunSign: neuronAct >= 0 ? 1 : -1,
        inStrength: Math.min(1.0, gateOpen * 0.65 + upMag * 0.35),
        outStrength: Math.min(1.0, actMag * 0.85),
        metricLabel: `open ${Math.round(gateOpen * 100)}%  ·  signal ${neuronAct >= 0 ? '+' : '−'}${Math.abs(neuronAct).toFixed(2)}`,
      };
    }

    if (sys.type === SYS_TYPE_HEAD) {
      const l = sys.layer;
      const h = sys.index;
      const att = engine.getAttWeightsView();
      const base = (l * nHeads + h) * seqLen;
      let peak = 0;
      let sumSq = 0;
      for (let t = 0; t < Math.min(seqLen, 256); t++) {
        const a = att[base + t];
        if (a > peak) peak = a;
        sumSq += a * a;
      }
      const focus = Math.min(1.0, Math.sqrt(sumSq));
      return {
        v0: 0.22 + 1.4 * focus,
        v1: -(0.18 + 1.2 * peak),
        v2: 0.16 + 1.6 * focus,
        b0: 1.0 - 0.07 * focus,
        b1: 1.0 + 0.06 * peak,
        b2: 1.0 + 0.10 * focus,
        sunEnergy: 0.28 + focus * 1.35,
        sunSign: 1,
        inStrength: focus,
        outStrength: peak,
        metricLabel: `strongest link ${Math.round(peak * 100)}%  ·  focus ${Math.round(focus * 100)}%`,
      };
    }

    // Core Word Star System
    const tok = sys.index;
    const probs = engine.getProbsView();
    const p = probs ? probs[tok] || 0 : 0;
    const boost = Math.min(1.0, Math.pow(p * 12.0, 0.5));
    return {
      v0: 0.24 + 1.6 * boost,
      v1: -(0.18 + 1.3 * boost),
      v2: 0.15,
      b0: 1.0 + 0.10 * boost,
      b1: 1.0 + 0.12 * boost,
      b2: 1.0,
      sunEnergy: 0.30 + boost * 1.6,
      sunSign: 1,
      inStrength: boost,
      outStrength: boost,
      metricLabel: `chance of next word ${(p * 100).toFixed(1)}%`,
    };
  }

  /**
   * Rank the strongest-firing Feed-Forward Neurons across all layers from real live WASM activations!
   * Scans all 860 neurons in <0.03ms to power "Follow thought", story-word links, and Prev/Next stepping.
   */
  getTopFiringNeurons(engine, limit = 16) {
    if (!engine) return [];
    const { dim, hiddenDim, nLayers } = this.config;
    const act = engine.getActInputsView();
    const layerActStride = 5 * dim + hiddenDim;
    const list = [];

    for (let l = 0; l < nLayers; l++) {
      const hbOff = l * layerActStride + 5 * dim;
      for (let j = 0; j < hiddenDim; j++) {
        const val = act[hbOff + j] || 0;
        const absVal = Math.abs(val);
        if (absVal > 0.001) {
          list.push({
            sysId: this.neuronSysOffset + l * hiddenDim + j,
            layer: l,
            index: j,
            act: val,
            absAct: absVal,
          });
        }
      }
    }

    list.sort((a, b) => b.absAct - a.absAct);
    if (list.length > limit) list.length = limit;
    return list;
  }

  /**
   * Find the closest prominent Star System (preferring Neurons & Attention Heads) near screen center
   * so continuous zoom-in smoothly dives right into a living star system!
   */
  findNearestSystemToScreen(targetX, targetY, viewW, viewH, mvpMatrix) {
    const m0 = mvpMatrix[0], m1 = mvpMatrix[1], m3 = mvpMatrix[3];
    const m4 = mvpMatrix[4], m5 = mvpMatrix[5], m7 = mvpMatrix[7];
    const m8 = mvpMatrix[8], m9 = mvpMatrix[9], m11 = mvpMatrix[11];
    const m12 = mvpMatrix[12], m13 = mvpMatrix[13], m15 = mvpMatrix[15];
    const halfW = viewW * 0.5;
    const halfH = viewH * 0.5;

    let bestSys = -1;
    let bestScore = Infinity;

    for (let sid = 0; sid < this.totalSystems; sid++) {
      const sys = this.systems[sid];
      const [x, y, z] = sys.center;
      const cw = m3 * x + m7 * y + m11 * z + m15;
      if (cw <= 0.05) continue;
      const invW = 1.0 / cw;
      const sx = ((m0 * x + m4 * y + m8 * z + m12) * invW + 1.0) * halfW;
      const sy = (1.0 - (m1 * x + m5 * y + m9 * z + m13) * invW) * halfH;
      const distPx = Math.hypot(sx - targetX, sy - targetY);
      // Slight preference for neurons & closer depth
      const typeBias = sys.type === SYS_TYPE_NEURON ? -14 : 0;
      const score = distPx + cw * 18 + typeBias;
      if (score < bestScore) {
        bestScore = score;
        bestSys = sid;
      }
    }
    return bestSys;
  }

  getLiveStarPos(starId, expandedSysId, expandProgress, orbitPhases, orbitBreath, precession) {
    const hx = this.posX[starId];
    const hy = this.posY[starId];
    const hz = this.posZ[starId];
    if (expandedSysId >= 0 && expandProgress > 0.001 && this.sysId[starId] === expandedSysId) {
      const sys = this.systems[expandedSysId];
      const ep = computeExpandedStarPos(sys.center, this.orbitMeta[starId], orbitPhases, orbitBreath, precession);
      const t = expandProgress;
      return [hx + (ep[0] - hx) * t, hy + (ep[1] - hy) * t, hz + (ep[2] - hz) * t];
    }
    return [hx, hy, hz];
  }

  querySphere(
    cx,
    cy,
    cz,
    radius,
    outIndices,
    expandedSysId = -1,
    expandProgress = 0,
    orbitPhases = [0, 0, 0],
    orbitBreath = [1, 1, 1],
    precession = 0
  ) {
    const r2 = radius * radius;
    const cR = Math.hypot(cx, cz);
    const minR = Math.max(0, cR - radius);
    const maxR = Math.min(this.gridMaxR, cR + radius);
    const rings = this.gridRings;
    const sectors = this.gridSectors;

    const rMinIdx = Math.max(0, Math.floor((minR / this.gridMaxR) * rings));
    const rMaxIdx = Math.min(rings - 1, Math.floor((maxR / this.gridMaxR) * rings));

    let fullAngle = cR <= radius + 0.03;
    let cAngle = Math.atan2(cz, cx);
    if (cAngle < 0) cAngle += Math.PI * 2.0;
    let dAngle = Math.PI;
    if (!fullAngle) {
      const ratio = Math.min(1.0, (radius + 0.03) / Math.max(0.001, cR));
      dAngle = Math.asin(ratio) + (Math.PI * 2.0) / sectors;
      if (dAngle >= Math.PI) fullAngle = true;
    }

    const px = this.posX;
    const py = this.posY;
    const pz = this.posZ;
    const sysArr = this.sysId;
    const offsets = this.bucketOffsets;
    const stars = this.bucketStars;
    const cap = outIndices.length;
    let count = 0;

    const testStar = (id) => {
      let x = px[id], y = py[id], z = pz[id];
      if (expandedSysId >= 0 && expandProgress > 0.01 && sysArr[id] === expandedSysId) {
        const p = this.getLiveStarPos(id, expandedSysId, expandProgress, orbitPhases, orbitBreath, precession);
        x = p[0]; y = p[1]; z = p[2];
      }
      const dx = x - cx, dy = y - cy, dz = z - cz;
      if (dx * dx + dy * dy + dz * dz <= r2) {
        if (count < cap) outIndices[count++] = id;
      }
    };

    for (let ri = rMinIdx; ri <= rMaxIdx; ri++) {
      if (fullAngle) {
        const start = offsets[ri * sectors];
        const end = offsets[(ri + 1) * sectors];
        for (let k = start; k < end; k++) testStar(stars[k]);
      } else {
        const invTwoPi = 1.0 / (Math.PI * 2.0);
        const s0 = Math.floor((cAngle - dAngle) * invTwoPi * sectors);
        const s1 = Math.floor((cAngle + dAngle) * invTwoPi * sectors);
        for (let sRaw = s0; sRaw <= s1; sRaw++) {
          const si = ((sRaw % sectors) + sectors) % sectors;
          const b = ri * sectors + si;
          const start = offsets[b];
          const end = offsets[b + 1];
          for (let k = start; k < end; k++) testStar(stars[k]);
        }
      }
    }
    return count;
  }

  pickStar(
    screenX,
    screenY,
    viewW,
    viewH,
    mvpMatrix,
    rayOriginLocal,
    rayDirLocal,
    maxPixelDist = 14,
    expandedSysId = -1,
    expandProgress = 0,
    orbitPhases = [0, 0, 0],
    orbitBreath = [1, 1, 1],
    precession = 0
  ) {
    const m0 = mvpMatrix[0], m1 = mvpMatrix[1], m3 = mvpMatrix[3];
    const m4 = mvpMatrix[4], m5 = mvpMatrix[5], m7 = mvpMatrix[7];
    const m8 = mvpMatrix[8], m9 = mvpMatrix[9], m11 = mvpMatrix[11];
    const m12 = mvpMatrix[12], m13 = mvpMatrix[13], m15 = mvpMatrix[15];
    const halfW = viewW * 0.5;
    const halfH = viewH * 0.5;
    const wArr = this.weights;

    if (expandedSysId >= 0 && expandProgress > 0.25) {
      const members = this.systemMembers[expandedSysId];
      const maxD2 = (maxPixelDist + 5) * (maxPixelDist + 5);
      let bestId = -1;
      let bestScore = Infinity;

      for (let k = 0; k < members.length; k++) {
        const id = members[k];
        const p = this.getLiveStarPos(id, expandedSysId, expandProgress, orbitPhases, orbitBreath, precession);
        const x = p[0], y = p[1], z = p[2];
        const cw = m3 * x + m7 * y + m11 * z + m15;
        if (cw <= 0.01) continue;
        const invW = 1.0 / cw;
        const sx = ((m0 * x + m4 * y + m8 * z + m12) * invW + 1.0) * halfW;
        const sy = (1.0 - (m1 * x + m5 * y + m9 * z + m13) * invW) * halfH;
        const ex = sx - screenX;
        const ey = sy - screenY;
        const d2 = ex * ex + ey * ey;
        if (d2 > maxD2) continue;

        const isSun = (this.orbitMeta[id] & 0x3) === SHELL_SUN;
        const score = Math.sqrt(d2) - (isSun ? 4.5 : Math.min(2.6, Math.abs(wArr[id]) * 3.0)) + cw * 2.0;
        if (score < bestScore) {
          bestScore = score;
          bestId = id;
        }
      }
      if (bestId >= 0) return bestId;
    }

    // Macro ray-grid picking across all 260,032 stars
    const px = this.posX;
    const py = this.posY;
    const pz = this.posZ;
    const offsets = this.bucketOffsets;
    const stars = this.bucketStars;
    const rings = this.gridRings;
    const sectors = this.gridSectors;
    const invTwoPi = 1.0 / (Math.PI * 2.0);

    const ox = rayOriginLocal[0], oy = rayOriginLocal[1], oz = rayOriginLocal[2];
    const dx = rayDirLocal[0], dy = rayDirLocal[1], dz = rayDirLocal[2];
    const bCoef = ox * dx + oy * dy + oz * dz;
    const cCoef = ox * ox + oy * oy + oz * oz - 2.4 * 2.4;
    const disc = bCoef * bCoef - cCoef;
    if (disc < 0) return -1;

    const sqrtD = Math.sqrt(disc);
    const t0 = Math.max(0.03, -bCoef - sqrtD);
    const t1 = Math.max(t0, -bCoef + sqrtD);
    const steps = 46;
    const dt = (t1 - t0) / steps;

    const visited = this._pickVisited;
    visited.fill(0);
    const candidateBuckets = [];
    for (let s = 0; s <= steps; s++) {
      const t = t0 + s * dt;
      const sx = ox + dx * t;
      const sy = oy + dy * t;
      const sz = oz + dz * t;
      if (Math.abs(sy) > 1.1) continue;
      const r = Math.hypot(sx, sz);
      if (r > this.gridMaxR + 0.05) continue;

      const rIdx = Math.min(rings - 1, Math.max(0, Math.floor((r / this.gridMaxR) * rings)));
      let a = Math.atan2(sz, sx);
      if (a < 0) a += Math.PI * 2.0;
      const sIdx = Math.min(sectors - 1, Math.floor(a * invTwoPi * sectors));

      for (let dr = -1; dr <= 1; dr++) {
        const nr = rIdx + dr;
        if (nr < 0 || nr >= rings) continue;
        const sPad = nr <= 2 ? 3 : 1;
        for (let ds = -sPad; ds <= sPad; ds++) {
          const ns = ((sIdx + ds) % sectors + sectors) % sectors;
          const bId = nr * sectors + ns;
          if (!visited[bId]) {
            visited[bId] = 1;
            candidateBuckets.push(bId);
          }
        }
      }
    }

    const maxD2 = maxPixelDist * maxPixelDist;
    let bestId = -1;
    let bestScore = Infinity;

    for (let bi = 0; bi < candidateBuckets.length; bi++) {
      const bId = candidateBuckets[bi];
      const start = offsets[bId];
      const end = offsets[bId + 1];
      for (let k = start; k < end; k++) {
        const id = stars[k];
        const x = px[id], y = py[id], z = pz[id];
        const cw = m3 * x + m7 * y + m11 * z + m15;
        if (cw <= 0.01) continue;
        const invW = 1.0 / cw;
        const sx = ((m0 * x + m4 * y + m8 * z + m12) * invW + 1.0) * halfW;
        const sy = (1.0 - (m1 * x + m5 * y + m9 * z + m13) * invW) * halfH;
        const ex = sx - screenX;
        const ey = sy - screenY;
        const d2 = ex * ex + ey * ey;
        if (d2 > maxD2) continue;

        const isSun = (this.orbitMeta[id] & 0x3) === SHELL_SUN;
        const mag = Math.abs(wArr[id]);
        const score = Math.sqrt(d2) - (isSun ? 3.5 : Math.min(2.8, mag * 3.5)) + cw * 0.14;
        if (score < bestScore) {
          bestScore = score;
          bestId = id;
        }
      }
    }
    return bestId;
  }

  getSystemTitle(sysId, engine) {
    if (sysId < 0 || sysId >= this.totalSystems) return '';
    const sys = this.systems[sysId];
    if (sys.type === SYS_TYPE_WORD) {
      const label = engine ? formatTokenWord(engine.getVocabLabel(sys.index)) : `#${sys.index}`;
      return `Center · ${label}`;
    }
    if (sys.type === SYS_TYPE_HEAD) {
      return `Layer ${sys.layer + 1} · Head ${sys.index + 1}`;
    }
    return `Layer ${sys.layer + 1} · Neuron ${sys.index + 1}`;
  }

  getSystemSubtitle(sysId) {
    if (sysId < 0 || sysId >= this.totalSystems) return '';
    const sys = this.systems[sysId];
    const n = this.systemMembers[sysId].length;
    if (sys.type === SYS_TYPE_WORD) {
      return `${n} numbers that represent this word.`;
    }
    if (sys.type === SYS_TYPE_HEAD) {
      return `${n.toLocaleString()} numbers that connect earlier words in the story.`;
    }
    return `${n} numbers working together inside this neuron.`;
  }

  describeStar(starId, engine, liveActInputs, isZeroed) {
    if (starId < 0 || starId >= this.totalStars) return null;
    const info = unpackMeta(this.meta[starId]);
    const origWeight = engine ? engine.getOrigWeightsView()[starId] : this.weights[starId];
    const liveWeight = isZeroed ? 0.0 : origWeight;
    const layerHuman = info.layer + 1;
    const headHuman = info.head + 1;
    const sid = this.sysId[starId] < this.totalSystems ? this.sysId[starId] : -1;
    const isSun = sid >= 0 && (this.orbitMeta[starId] & 0x3) === SHELL_SUN;

    let title = '';
    let subline = '';
    let role = '';
    let inputVal = 0.0;

    switch (info.kind) {
      case TENSOR_EMB: {
        const tokLabel = engine ? formatTokenWord(engine.getVocabLabel(info.row)) : `#${info.row}`;
        title = `Center · ${tokLabel}`;
        subline = isSun ? `center star · #${info.col + 1} of 64` : `word star · #${info.col + 1} of 64`;
        role = `Part of how the AI stores the word ${tokLabel} and checks whether to pick it next.`;
        if (liveActInputs) inputVal = liveActInputs[this.actIdx[starId]] || 0;
        break;
      }
      case TENSOR_RMS_ATT:
        title = `Layer ${layerHuman} · Balance`;
        subline = `outer star · #${info.col + 1}`;
        role = `Keeps the numbers steady before layer ${layerHuman} looks back at earlier words.`;
        if (liveActInputs) inputVal = liveActInputs[this.actIdx[starId]] || 0;
        break;
      case TENSOR_WQ:
        title = `Layer ${layerHuman} · Head ${headHuman}`;
        subline = isSun ? `center star · look-up` : `inner ring · look-up`;
        role = `Helps decide which earlier words in the story matter right now.`;
        if (liveActInputs) inputVal = liveActInputs[this.actIdx[starId]] || 0;
        break;
      case TENSOR_WK:
        title = `Layer ${layerHuman} · Head ${headHuman}`;
        subline = isSun ? `center star · tag` : `middle ring · tag`;
        role = `Tags this word so later words know when to look back at it.`;
        if (liveActInputs) inputVal = liveActInputs[this.actIdx[starId]] || 0;
        break;
      case TENSOR_WV:
        title = `Layer ${layerHuman} · Head ${headHuman}`;
        subline = isSun ? `center star · meaning` : `middle ring · meaning`;
        role = `Carries what this word means when another word connects to it.`;
        if (liveActInputs) inputVal = liveActInputs[this.actIdx[starId]] || 0;
        break;
      case TENSOR_WO:
        title = `Layer ${layerHuman} · Head ${headHuman}`;
        subline = isSun ? `center star · output` : `outer ring · output`;
        role = `Combines what was gathered from earlier words back into the story.`;
        if (liveActInputs) inputVal = liveActInputs[this.actIdx[starId]] || 0;
        break;
      case TENSOR_RMS_FFN:
        title = `Layer ${layerHuman} · Balance`;
        subline = `outer star · #${info.col + 1}`;
        role = `Keeps the numbers steady before layer ${layerHuman}'s neurons run.`;
        if (liveActInputs) inputVal = liveActInputs[this.actIdx[starId]] || 0;
        break;
      case TENSOR_W1:
        title = `Layer ${layerHuman} · Neuron ${info.row + 1}`;
        subline = isSun ? `center star · switch` : `inner ring · switch`;
        role = `Turns this neuron on or off depending on what the story is saying.`;
        if (liveActInputs) inputVal = liveActInputs[this.actIdx[starId]] || 0;
        break;
      case TENSOR_W3:
        title = `Layer ${layerHuman} · Neuron ${info.row + 1}`;
        subline = isSun ? `center star · pattern` : `middle ring · pattern`;
        role = `Looks for patterns in the story to help pick what happens next.`;
        if (liveActInputs) inputVal = liveActInputs[this.actIdx[starId]] || 0;
        break;
      case TENSOR_W2:
        title = `Layer ${layerHuman} · Neuron ${info.col + 1}`;
        subline = isSun ? `center star · output` : `outer ring · output`;
        role = `Passes this neuron's result along to the next layer.`;
        if (liveActInputs) inputVal = liveActInputs[this.actIdx[starId]] || 0;
        break;
      case TENSOR_RMS_FINAL:
        title = `Outer Edge · Final Balance`;
        subline = `edge star · #${info.col + 1}`;
        role = `Evens out the numbers right before picking the next word.`;
        if (liveActInputs) inputVal = liveActInputs[this.actIdx[starId]] || 0;
        break;
    }

    return {
      id: starId,
      sysId: sid,
      title,
      subline,
      role,
      weight: liveWeight,
      origWeight,
      isZeroed,
      input: inputVal,
      contribution: liveWeight * inputVal,
      shortTag: sid >= 0
        ? this.getSystemTitle(sid, engine)
        : info.kind === TENSOR_RMS_FINAL
          ? 'Outer Rim'
          : `Layer ${layerHuman}`,
    };
  }
}

function formatTokenWord(raw) {
  if (!raw) return '""';
  if (raw === 'start of story' || raw === 'end of story' || raw === 'newline' || raw === 'space') {
    return `(${raw})`;
  }
  const clean = raw.replace(/\n/g, '↵').trim() || raw;
  return `“${clean}”`;
}
