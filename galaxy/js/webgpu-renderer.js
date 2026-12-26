// Dual-Scale Chunky Pixel-Art WebGPU Renderer for Galaxy.
// Pass 1A -> hdrTex (lush spiral ribbon density + wave energy)
// Pass 1B -> crispTex (ZERO blur: white/cyan ✦ sparkles, halo stars, living gold/blue
//            expanded neuron star system, dotted orbits, incoming/outgoing energy sparks,
//            attention arcs, crosshair reticle, black hole)
// Pass 2  -> 1-2 level pixel-space ribbon smoothing on hdrTex only
// Pass 3  -> Nearest-neighbor crisp composite with 8-band magenta-indigo-gold palette + crispTex overlay

import {
  RIBBON_STAR_SHADER,
  CRISP_STAR_SHADER,
  ORBIT_SHADER,
  PULSE_SHADER,
  ARC_SHADER,
  FLARE_SHADER,
  BLACK_HOLE_SHADER,
  BLOOM_DOWN_SHADER,
  BLOOM_UP_SHADER,
  COMPOSITE_SHADER,
} from './shaders.js';
import { STAR_STRIDE_BYTES } from './galaxy-layout.js';

const MAX_ARC_VERTICES = 64 * 40 * 6;
const ARC_VERTEX_FLOATS = 9;
const MAX_PULSE_INSTANCES = 512;
const PULSE_FLOATS = 7; // pos(3) + colorAlpha(4)
const MAX_CRISP_INSTANCES = 8192; // compact Pass 1B index list (~3.2K static + up to 1.5K expanded system)
const UNIFORM_BYTES = 256; // 64 x 4 bytes

export class WebGPUGalaxyRenderer {
  constructor(canvas) {
    this.canvas = canvas;
    this.adapter = null;
    this.device = null;
    this.context = null;
    this.canvasFormat = 'bgra8unorm';
    this.hdrFormat = 'rgba16float';

    this.width = 2;
    this.height = 2;
    this.artWidth = 2;
    this.artHeight = 2;
    this.dpr = 1;
    this.bloomLevels = 2;

    this.uniformBuffer = null;
    this.uniformF32 = new Float32Array(UNIFORM_BYTES / 4);
    this.uniformU32 = new Uint32Array(this.uniformF32.buffer);
    this.starBuffer = null;
    this.totalStars = 0;
    this.crispIndexBuffer = null;
    this.crispIndices = new Uint32Array(MAX_CRISP_INSTANCES);
    this.crispInstanceCount = 0;
    this._crispLayout = null;
    this._lastCrispSysId = -2;
    this._lastCrispHover = -2;
    this._lastCrispSelect = -2;
    this.actBuffer = null;
    this.actFloatsLen = 2588;
    this.compositeUniformData = new Float32Array(4);

    this.arcVertexBuffer = null;
    this.arcVertexData = new Float32Array(MAX_ARC_VERTICES * ARC_VERTEX_FLOATS);
    this.arcVertexCount = 0;

    this.pulseBuffer = null;
    this.pulseData = new Float32Array(MAX_PULSE_INSTANCES * PULSE_FLOATS);
    this.pulseCount = 0;

    this.hdrTex = null;
    this.hdrView = null;
    this.crispTex = null;
    this.crispView = null;
    this.bloomTextures = [];
    this.bloomViews = [];
    this.bloomDownUniforms = [];
    this.bloomUpUniforms = [];
    this.compositeUniform = null;
    this.linearSampler = null;
    this.nearestSampler = null;

    this.ribbonPipeline = null;
    this.crispStarPipeline = null;
    this.orbitPipeline = null;
    this.pulsePipeline = null;
    this.arcPipeline = null;
    this.flarePipeline = null;
    this.bhPipeline = null;
    this.bloomDownPipeline = null;
    this.bloomUpPipeline = null;
    this.compositePipeline = null;

    this.ribbonBindGroup = null;
    this.crispStarBindGroup = null;
    this.orbitBindGroup = null;
    this.pulseBindGroup = null;
    this.arcBindGroup = null;
    this.flareBindGroup = null;
    this.bhBindGroup = null;
    this.bloomDownBindGroups = [];
    this.bloomUpBindGroups = [];
    this.compositeBindGroup = null;

    this.onDeviceLost = null;
  }

  async init() {
    if (!navigator.gpu) {
      throw new WebGPUUnsupportedError('WebGPU is not available in this browser.');
    }

    this.adapter = await navigator.gpu.requestAdapter({
      powerPreference: 'high-performance',
    });
    if (!this.adapter) {
      this.adapter = await navigator.gpu.requestAdapter();
    }
    if (!this.adapter) {
      throw new WebGPUUnsupportedError('No WebGPU graphics adapter was found.');
    }

    this.device = await this.adapter.requestDevice();
    this.device.addEventListener('uncapturederror', (e) => {
      console.error('[Galaxy WebGPU]', e.error?.message || e.error);
    });
    this.device.lost.then((info) => {
      if (this.onDeviceLost) this.onDeviceLost(info);
    });

    this.context = this.canvas.getContext('webgpu');
    if (!this.context) {
      throw new WebGPUUnsupportedError('Could not acquire a WebGPU canvas context.');
    }

    this.canvasFormat = navigator.gpu.getPreferredCanvasFormat();
    this.context.configure({
      device: this.device,
      format: this.canvasFormat,
      alphaMode: 'opaque',
    });

    this.linearSampler = this.device.createSampler({
      magFilter: 'linear',
      minFilter: 'linear',
      addressModeU: 'clamp-to-edge',
      addressModeV: 'clamp-to-edge',
    });

    this.nearestSampler = this.device.createSampler({
      magFilter: 'nearest',
      minFilter: 'nearest',
      addressModeU: 'clamp-to-edge',
      addressModeV: 'clamp-to-edge',
    });

    this.uniformBuffer = this.device.createBuffer({
      size: UNIFORM_BYTES,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });

    this.actBuffer = this.device.createBuffer({
      size: Math.max(4096, this.actFloatsLen * 4),
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
    });

    this.arcVertexBuffer = this.device.createBuffer({
      size: this.arcVertexData.byteLength,
      usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
    });

    this.pulseBuffer = this.device.createBuffer({
      size: this.pulseData.byteLength,
      usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
    });

    this.crispIndexBuffer = this.device.createBuffer({
      size: this.crispIndices.byteLength,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
    });

    this.compositeUniform = this.device.createBuffer({
      size: 16,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });

    this._createPipelines();
    return true;
  }

  _createPipelines() {
    const dev = this.device;

    const additiveBlend = {
      color: { srcFactor: 'one', dstFactor: 'one', operation: 'add' },
      alpha: { srcFactor: 'one', dstFactor: 'one', operation: 'add' },
    };

    const premulAlphaBlend = {
      color: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' },
      alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' },
    };

    const ribMod = dev.createShaderModule({ code: RIBBON_STAR_SHADER });
    this.ribbonPipeline = dev.createRenderPipeline({
      layout: 'auto',
      vertex: { module: ribMod, entryPoint: 'vs_main' },
      fragment: {
        module: ribMod,
        entryPoint: 'fs_main',
        targets: [{ format: this.hdrFormat, blend: additiveBlend }],
      },
      primitive: { topology: 'point-list' },
    });

    const crispMod = dev.createShaderModule({ code: CRISP_STAR_SHADER });
    this.crispStarPipeline = dev.createRenderPipeline({
      layout: 'auto',
      vertex: { module: crispMod, entryPoint: 'vs_main' },
      fragment: {
        module: crispMod,
        entryPoint: 'fs_main',
        targets: [{ format: this.hdrFormat, blend: additiveBlend }],
      },
      primitive: { topology: 'triangle-strip' },
    });

    const orbitMod = dev.createShaderModule({ code: ORBIT_SHADER });
    this.orbitPipeline = dev.createRenderPipeline({
      layout: 'auto',
      vertex: { module: orbitMod, entryPoint: 'vs_main' },
      fragment: {
        module: orbitMod,
        entryPoint: 'fs_main',
        targets: [{ format: this.hdrFormat, blend: additiveBlend }],
      },
      primitive: { topology: 'triangle-strip' },
    });

    const pulseMod = dev.createShaderModule({ code: PULSE_SHADER });
    this.pulsePipeline = dev.createRenderPipeline({
      layout: 'auto',
      vertex: {
        module: pulseMod,
        entryPoint: 'vs_main',
        buffers: [
          {
            arrayStride: PULSE_FLOATS * 4,
            stepMode: 'instance',
            attributes: [
              { shaderLocation: 0, offset: 0, format: 'float32x3' },
              { shaderLocation: 1, offset: 12, format: 'float32x4' },
            ],
          },
        ],
      },
      fragment: {
        module: pulseMod,
        entryPoint: 'fs_main',
        targets: [{ format: this.hdrFormat, blend: additiveBlend }],
      },
      primitive: { topology: 'triangle-strip' },
    });

    const arcMod = dev.createShaderModule({ code: ARC_SHADER });
    this.arcPipeline = dev.createRenderPipeline({
      layout: 'auto',
      vertex: {
        module: arcMod,
        entryPoint: 'vs_main',
        buffers: [
          {
            arrayStride: ARC_VERTEX_FLOATS * 4,
            attributes: [
              { shaderLocation: 0, offset: 0, format: 'float32x3' },
              { shaderLocation: 1, offset: 12, format: 'float32x4' },
              { shaderLocation: 2, offset: 28, format: 'float32x2' },
            ],
          },
        ],
      },
      fragment: {
        module: arcMod,
        entryPoint: 'fs_main',
        targets: [{ format: this.hdrFormat, blend: additiveBlend }],
      },
      primitive: { topology: 'triangle-list' },
    });

    const flareMod = dev.createShaderModule({ code: FLARE_SHADER });
    this.flarePipeline = dev.createRenderPipeline({
      layout: 'auto',
      vertex: { module: flareMod, entryPoint: 'vs_main' },
      fragment: {
        module: flareMod,
        entryPoint: 'fs_main',
        targets: [{ format: this.hdrFormat, blend: additiveBlend }],
      },
      primitive: { topology: 'triangle-strip' },
    });

    const bhMod = dev.createShaderModule({ code: BLACK_HOLE_SHADER });
    this.bhPipeline = dev.createRenderPipeline({
      layout: 'auto',
      vertex: { module: bhMod, entryPoint: 'vs_main' },
      fragment: {
        module: bhMod,
        entryPoint: 'fs_main',
        targets: [{ format: this.hdrFormat, blend: premulAlphaBlend }],
      },
      primitive: { topology: 'triangle-strip' },
    });

    this.orbitBindGroup = dev.createBindGroup({
      layout: this.orbitPipeline.getBindGroupLayout(0),
      entries: [{ binding: 0, resource: { buffer: this.uniformBuffer } }],
    });
    this.pulseBindGroup = dev.createBindGroup({
      layout: this.pulsePipeline.getBindGroupLayout(0),
      entries: [{ binding: 0, resource: { buffer: this.uniformBuffer } }],
    });
    this.arcBindGroup = dev.createBindGroup({
      layout: this.arcPipeline.getBindGroupLayout(0),
      entries: [{ binding: 0, resource: { buffer: this.uniformBuffer } }],
    });
    this.flareBindGroup = dev.createBindGroup({
      layout: this.flarePipeline.getBindGroupLayout(0),
      entries: [{ binding: 0, resource: { buffer: this.uniformBuffer } }],
    });
    this.bhBindGroup = dev.createBindGroup({
      layout: this.bhPipeline.getBindGroupLayout(0),
      entries: [{ binding: 0, resource: { buffer: this.uniformBuffer } }],
    });

    const downMod = dev.createShaderModule({ code: BLOOM_DOWN_SHADER });
    this.bloomDownPipeline = dev.createRenderPipeline({
      layout: 'auto',
      vertex: { module: downMod, entryPoint: 'vs_full' },
      fragment: {
        module: downMod,
        entryPoint: 'fs_main',
        targets: [{ format: this.hdrFormat }],
      },
      primitive: { topology: 'triangle-list' },
    });

    const upMod = dev.createShaderModule({ code: BLOOM_UP_SHADER });
    this.bloomUpPipeline = dev.createRenderPipeline({
      layout: 'auto',
      vertex: { module: upMod, entryPoint: 'vs_full' },
      fragment: {
        module: upMod,
        entryPoint: 'fs_main',
        targets: [{ format: this.hdrFormat, blend: additiveBlend }],
      },
      primitive: { topology: 'triangle-list' },
    });

    const compMod = dev.createShaderModule({ code: COMPOSITE_SHADER });
    this.compositePipeline = dev.createRenderPipeline({
      layout: 'auto',
      vertex: { module: compMod, entryPoint: 'vs_full' },
      fragment: {
        module: compMod,
        entryPoint: 'fs_main',
        targets: [{ format: this.canvasFormat }],
      },
      primitive: { topology: 'triangle-list' },
    });
  }

  _rebuildStarBindGroups() {
    if (!this.starBuffer || !this.actBuffer) return;
    this.ribbonBindGroup = this.device.createBindGroup({
      layout: this.ribbonPipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: this.uniformBuffer } },
        { binding: 1, resource: { buffer: this.starBuffer } },
        { binding: 2, resource: { buffer: this.actBuffer } },
      ],
    });
    this.crispStarBindGroup = this.device.createBindGroup({
      layout: this.crispStarPipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: this.uniformBuffer } },
        { binding: 1, resource: { buffer: this.starBuffer } },
        { binding: 2, resource: { buffer: this.actBuffer } },
        { binding: 3, resource: { buffer: this.crispIndexBuffer } },
      ],
    });
  }

  initStarBuffer(layout) {
    this.totalStars = layout.totalStars;
    if (this.starBuffer) this.starBuffer.destroy();
    this.starBuffer = this.device.createBuffer({
      size: layout.starBuffer.byteLength,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
    });
    this.device.queue.writeBuffer(this.starBuffer, 0, layout.starBuffer);
    this._rebuildStarBindGroups();
  }

  uploadStarRange(layout, startIdx, count) {
    if (!this.starBuffer || count <= 0) return;
    const byteOffset = startIdx * STAR_STRIDE_BYTES;
    const byteLen = count * STAR_STRIDE_BYTES;
    this.device.queue.writeBuffer(this.starBuffer, byteOffset, layout.starBuffer, byteOffset, byteLen);
  }

  uploadAllStars(layout) {
    if (!this.starBuffer) return;
    this.device.queue.writeBuffer(this.starBuffer, 0, layout.starBuffer);
    this._crispLayout = layout;
    this._lastCrispSysId = -2;
    this.syncCrispStarList(layout, -1, -1, -1);
  }

  /**
   * Compact GPU index list for Pass 1B (~3,200 static crisp stars + active expanded system + hover/select).
   * Rebuilt ONLY when expanded system, hover, or selection changes (0 uploads during steady playback!).
   */
  syncCrispStarList(layout, expandSysId, hoveredId, selectedId) {
    if (!layout || !this.crispIndexBuffer || !layout.staticCrispIds || layout.staticCrispIds.length === 0) return;
    if (
      layout === this._crispLayout &&
      expandSysId === this._lastCrispSysId &&
      hoveredId === this._lastCrispHover &&
      selectedId === this._lastCrispSelect
    ) {
      return;
    }

    this._crispLayout = layout;
    this._lastCrispSysId = expandSysId;
    this._lastCrispHover = hoveredId;
    this._lastCrispSelect = selectedId;

    const dst = this.crispIndices;
    const base = layout.staticCrispIds;
    const mask = layout.staticCrispMask;
    let n = Math.min(base.length, MAX_CRISP_INSTANCES);
    dst.set(base.subarray(0, n), 0);

    let hoverIn = hoveredId < 0 || hoveredId >= layout.totalStars || mask[hoveredId] === 1;
    let selectIn = selectedId < 0 || selectedId >= layout.totalStars || mask[selectedId] === 1;

    if (expandSysId >= 0 && expandSysId < layout.totalSystems) {
      const members = layout.systemMembers[expandSysId];
      for (let i = 0; i < members.length && n < MAX_CRISP_INSTANCES - 2; i++) {
        const id = members[i];
        if (id === hoveredId) hoverIn = true;
        if (id === selectedId) selectIn = true;
        if (mask[id] === 0) {
          dst[n++] = id;
        }
      }
    }

    if (!hoverIn && n < MAX_CRISP_INSTANCES) {
      dst[n++] = hoveredId;
      if (hoveredId === selectedId) selectIn = true;
    }
    if (!selectIn && n < MAX_CRISP_INSTANCES) {
      dst[n++] = selectedId;
    }

    this.crispInstanceCount = n;
    if (n > 0) {
      this.device.queue.writeBuffer(this.crispIndexBuffer, 0, dst.buffer, 0, n * 4);
    }
  }

  uploadActInputs(float32View) {
    if (!this.actBuffer || !float32View) return;
    if (float32View.byteLength > this.actBuffer.size) {
      this.actBuffer.destroy();
      this.actBuffer = this.device.createBuffer({
        size: float32View.byteLength,
        usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
      });
      this._rebuildStarBindGroups();
    }
    this.device.queue.writeBuffer(
      this.actBuffer,
      0,
      float32View.buffer,
      float32View.byteOffset,
      float32View.byteLength
    );
  }

  /**
   * Upload live pixel-spark instances (incoming Gate/Feature sparks, sun shockwave ring,
   * outgoing Output emission sparks) inside an expanded neuron star system!
   */
  updateEnergyPulses(pulses) {
    const count = Math.min(MAX_PULSE_INSTANCES, pulses.length);
    const d = this.pulseData;
    for (let i = 0; i < count; i++) {
      const p = pulses[i];
      const o = i * PULSE_FLOATS;
      d[o + 0] = p[0];
      d[o + 1] = p[1];
      d[o + 2] = p[2];
      d[o + 3] = p[3];
      d[o + 4] = p[4];
      d[o + 5] = p[5];
      d[o + 6] = p[6];
    }
    this.pulseCount = count;
    if (count > 0) {
      this.device.queue.writeBuffer(this.pulseBuffer, 0, this.pulseData.buffer, 0, count * PULSE_FLOATS * 4);
    }
  }

  updateAttentionArcs(arcs, segments = 26) {
    let vCount = 0;
    const data = this.arcVertexData;
    const maxVerts = MAX_ARC_VERTICES;

    for (let a = 0; a < arcs.length; a++) {
      const arc = arcs[a];
      if (arc.alpha <= 0.008) continue;
      if (vCount + segments * 6 > maxVerts) break;

      const x0 = arc.from[0], y0 = arc.from[1], z0 = arc.from[2];
      const x2 = arc.to[0], y2 = arc.to[1], z2 = arc.to[2];
      const cx = (x0 + x2) * 0.5 * 0.72;
      const cz = (z0 + z2) * 0.5 * 0.72;
      const cy = Math.max(y0, y2) + arc.peakY;

      const rCol = arc.color[0], gCol = arc.color[1], bCol = arc.color[2], alpha = arc.alpha;
      const halfW = arc.width;

      const chordX = x2 - x0;
      const chordZ = z2 - z0;
      const chordLen = Math.hypot(chordX, chordZ) || 1.0;
      const perpX = (-chordZ / chordLen) * halfW;
      const perpZ = (chordX / chordLen) * halfW;

      let prevX = x0, prevY = y0, prevZ = z0, prevU = 0;
      for (let s = 1; s <= segments; s++) {
        const u = s / segments;
        const iu = 1.0 - u;
        const px = iu * iu * x0 + 2 * iu * u * cx + u * u * x2;
        const py = iu * iu * y0 + 2 * iu * u * cy + u * u * y2;
        const pz = iu * iu * z0 + 2 * iu * u * cz + u * u * z2;

        const writeV = (vx, vy, vz, tu, tv) => {
          const o = vCount * ARC_VERTEX_FLOATS;
          data[o + 0] = vx; data[o + 1] = vy; data[o + 2] = vz;
          data[o + 3] = rCol; data[o + 4] = gCol; data[o + 5] = bCol; data[o + 6] = alpha;
          data[o + 7] = tu; data[o + 8] = tv;
          vCount++;
        };

        const pyOff = halfW * 0.85;
        writeV(prevX - perpX, prevY - pyOff, prevZ - perpZ, prevU, -1.0);
        writeV(prevX + perpX, prevY + pyOff, prevZ + perpZ, prevU,  1.0);
        writeV(px    - perpX, py    - pyOff, pz    - perpZ, u,     -1.0);
        writeV(px    - perpX, py    - pyOff, pz    - perpZ, u,     -1.0);
        writeV(prevX + perpX, prevY + pyOff, prevZ + perpZ, prevU,  1.0);
        writeV(px    + perpX, py    + pyOff, pz    + perpZ, u,      1.0);

        prevX = px; prevY = py; prevZ = pz; prevU = u;
      }
    }

    this.arcVertexCount = vCount;
    if (vCount > 0) {
      this.device.queue.writeBuffer(this.arcVertexBuffer, 0, this.arcVertexData.buffer, 0, vCount * ARC_VERTEX_FLOATS * 4);
    }
  }

  resize(cssWidth, cssHeight, quality) {
    const maxDpr = quality ? quality.maxDpr : 2.0;
    const bloomLevels = quality ? quality.bloomLevels : 2;
    const isPortrait = cssHeight > cssWidth * 1.08;
    const targetArtW = quality
      ? (isPortrait ? quality.mobileArtWidth : quality.desktopArtWidth)
      : (isPortrait ? 192 : 304);

    const dpr = Math.min(window.devicePixelRatio || 1, maxDpr);
    const w = Math.max(2, Math.floor(cssWidth * dpr));
    const h = Math.max(2, Math.floor(cssHeight * dpr));

    // Chunky reference pixel-art aspect-matched grid (~288-320w desktop, ~180-208w portrait phone!)
    const artW = Math.max(140, Math.min(360, Math.round(targetArtW)));
    const artH = Math.max(120, Math.min(460, Math.round((artW * cssHeight) / Math.max(1, cssWidth))));

    if (
      w === this.width &&
      h === this.height &&
      artW === this.artWidth &&
      artH === this.artHeight &&
      bloomLevels === this.bloomLevels &&
      this.hdrTex
    ) {
      this.dpr = dpr;
      return;
    }

    this.width = w;
    this.height = h;
    this.artWidth = artW;
    this.artHeight = artH;
    this.dpr = dpr;
    this.bloomLevels = bloomLevels;

    this.canvas.width = w;
    this.canvas.height = h;

    this._rebuildRenderTargets();
  }

  _rebuildRenderTargets() {
    const dev = this.device;

    if (this.hdrTex) this.hdrTex.destroy();
    if (this.crispTex) this.crispTex.destroy();
    for (const t of this.bloomTextures) t.destroy();
    for (const b of this.bloomDownUniforms) b.destroy();
    for (const b of this.bloomUpUniforms) b.destroy();

    this.hdrTex = dev.createTexture({
      size: [this.artWidth, this.artHeight],
      format: this.hdrFormat,
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
    });
    this.hdrView = this.hdrTex.createView();

    this.crispTex = dev.createTexture({
      size: [this.artWidth, this.artHeight],
      format: this.hdrFormat,
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
    });
    this.crispView = this.crispTex.createView();

    this.bloomTextures = [];
    this.bloomViews = [];
    this.bloomDownUniforms = [];
    this.bloomUpUniforms = [];
    this.bloomDownBindGroups = [];
    this.bloomUpBindGroups = [];

    let bw = this.artWidth;
    let bh = this.artHeight;
    for (let i = 0; i < this.bloomLevels; i++) {
      bw = Math.max(4, Math.floor(bw / 2));
      bh = Math.max(4, Math.floor(bh / 2));
      const tex = dev.createTexture({
        size: [bw, bh],
        format: this.hdrFormat,
        usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
      });
      this.bloomTextures.push(tex);
      this.bloomViews.push(tex.createView());

      const srcW = i === 0 ? this.artWidth : Math.max(4, Math.floor(bw * 2));
      const srcH = i === 0 ? this.artHeight : Math.max(4, Math.floor(bh * 2));
      const downBuf = dev.createBuffer({
        size: 16,
        usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
      });
      dev.queue.writeBuffer(downBuf, 0, new Float32Array([1.0 / srcW, 1.0 / srcH, 0.0, 0.96]));
      this.bloomDownUniforms.push(downBuf);

      const srcView = i === 0 ? this.hdrView : this.bloomViews[i - 1];
      this.bloomDownBindGroups.push(
        dev.createBindGroup({
          layout: this.bloomDownPipeline.getBindGroupLayout(0),
          entries: [
            { binding: 0, resource: srcView },
            { binding: 1, resource: this.linearSampler },
            { binding: 2, resource: { buffer: downBuf } },
          ],
        })
      );
    }

    for (let i = this.bloomLevels - 1; i >= 1; i--) {
      const srcTex = this.bloomTextures[i];
      const upBuf = dev.createBuffer({
        size: 16,
        usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
      });
      dev.queue.writeBuffer(upBuf, 0, new Float32Array([1.0 / srcTex.width, 1.0 / srcTex.height, 0.0, 0.58]));
      this.bloomUpUniforms.push(upBuf);

      this.bloomUpBindGroups.push({
        targetView: this.bloomViews[i - 1],
        bindGroup: dev.createBindGroup({
          layout: this.bloomUpPipeline.getBindGroupLayout(0),
          entries: [
            { binding: 0, resource: this.bloomViews[i] },
            { binding: 1, resource: this.linearSampler },
            { binding: 2, resource: { buffer: upBuf } },
          ],
        }),
      });
    }

    this.compositeBindGroup = dev.createBindGroup({
      layout: this.compositePipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: this.hdrView },
        { binding: 1, resource: this.bloomViews[0] },
        { binding: 2, resource: this.crispView },
        { binding: 3, resource: this.nearestSampler },
        { binding: 4, resource: this.linearSampler },
        { binding: 5, resource: { buffer: this.compositeUniform } },
      ],
    });
  }

  render(state) {
    if (!this.device || !this.hdrView || !this.crispView) return;

    const f = this.uniformF32;
    const u = this.uniformU32;
    f.set(state.mvpMatrix, 0);

    f[16] = this.artWidth;
    f[17] = this.artHeight;
    f[18] = this.width;
    f[19] = this.height;

    f[20] = state.wavePhase ?? 0.0;
    f[21] = state.waveActive ?? 0.0;
    f[22] = state.time ?? 0.0;
    f[23] = state.loadProgress ?? 0.0;

    u[24] = state.currentToken ?? 0;
    u[25] = state.winningToken ?? 0;
    u[26] = state.hoveredId >= 0 ? state.hoveredId : 0xffffffff;
    u[27] = state.selectedId >= 0 ? state.selectedId : 0xffffffff;

    f[28] = state.bhX ?? 0;
    f[29] = state.bhY ?? 0;
    f[30] = state.bhZ ?? 0;
    f[31] = state.bhRadius ?? 0;

    f[32] = state.bhStrength ?? 0;
    f[33] = state.bhSwirl ?? 0;
    f[34] = state.reducedMotion ? 1.0 : 0.0;
    f[35] = state.cameraDist ?? 2.5;

    f[36] = state.flareX ?? 0;
    f[37] = state.flareY ?? 0;
    f[38] = state.flareZ ?? 0;
    f[39] = state.flareIntensity ?? 0;

    f[40] = state.highlightX ?? 0;
    f[41] = state.highlightY ?? 0;
    f[42] = state.highlightZ ?? 0;
    f[43] = state.highlightKind ?? 0;

    f[44] = state.expandX ?? 0;
    f[45] = state.expandY ?? 0;
    f[46] = state.expandZ ?? 0;
    f[47] = state.expandProgress ?? 0;

    u[48] = state.expandSysId >= 0 ? state.expandSysId : 0xffffffff;
    u[49] = state.expandSysType ?? 0;
    u[50] = state.signShapes ? 1 : 0;
    u[51] = 0;

    const op = state.orbitPhases ?? [0, 0, 0];
    f[52] = op[0];
    f[53] = op[1];
    f[54] = op[2];
    f[55] = state.precession ?? 0;

    const ob = state.orbitBreath ?? [1, 1, 1];
    f[56] = ob[0];
    f[57] = ob[1];
    f[58] = ob[2];
    f[59] = state.sunEnergy ?? 0.3;

    f[60] = state.sunSign ?? 1.0;
    f[61] = state.inPulse ?? 0.0;
    f[62] = state.outPulse ?? 0.0;
    f[63] = state.shockRadius ?? 0.0;

    this.device.queue.writeBuffer(this.uniformBuffer, 0, this.uniformF32);
    this.compositeUniformData[0] = this.artWidth;
    this.compositeUniformData[1] = this.artHeight;
    this.compositeUniformData[2] = state.expandProgress ?? 0;
    this.compositeUniformData[3] = 0;
    this.device.queue.writeBuffer(this.compositeUniform, 0, this.compositeUniformData);

    const enc = this.device.createCommandEncoder();

    // Pass 1A: Lush Spiral Ribbon Density (1-vertex point-list!) -> hdrTex
    {
      const pass = enc.beginRenderPass({
        colorAttachments: [
          {
            view: this.hdrView,
            clearValue: { r: 0, g: 0, b: 0, a: 0 },
            loadOp: 'clear',
            storeOp: 'store',
          },
        ],
      });
      if (this.ribbonBindGroup && this.totalStars > 0) {
        pass.setPipeline(this.ribbonPipeline);
        pass.setBindGroup(0, this.ribbonBindGroup);
        pass.draw(this.totalStars, 1);
      }
      pass.end();
    }

    // Pass 1B: Crisp Pixel Art Overlay (ZERO blur!) -> crispTex
    {
      const pass = enc.beginRenderPass({
        colorAttachments: [
          {
            view: this.crispView,
            clearValue: { r: 0, g: 0, b: 0, a: 0 },
            loadOp: 'clear',
            storeOp: 'store',
          },
        ],
      });

      if ((state.expandProgress ?? 0) > 0.04) {
        pass.setPipeline(this.orbitPipeline);
        pass.setBindGroup(0, this.orbitBindGroup);
        pass.draw(4, 288); // 3 concentric dotted orbital rings x 96 pixel dots
      }

      if (this.pulseCount > 0) {
        pass.setPipeline(this.pulsePipeline);
        pass.setBindGroup(0, this.pulseBindGroup);
        pass.setVertexBuffer(0, this.pulseBuffer);
        pass.draw(4, this.pulseCount);
      }

      if (this.crispStarBindGroup && this.crispInstanceCount > 0) {
        pass.setPipeline(this.crispStarPipeline);
        pass.setBindGroup(0, this.crispStarBindGroup);
        pass.draw(4, this.crispInstanceCount);
      }

      if (this.arcVertexCount > 0) {
        pass.setPipeline(this.arcPipeline);
        pass.setBindGroup(0, this.arcBindGroup);
        pass.setVertexBuffer(0, this.arcVertexBuffer);
        pass.draw(this.arcVertexCount);
      }

      if ((state.flareIntensity ?? 0) > 0.002 || (state.highlightKind ?? 0) > 0.5) {
        pass.setPipeline(this.flarePipeline);
        pass.setBindGroup(0, this.flareBindGroup);
        pass.draw(4, 2);
      }

      if ((state.bhStrength ?? 0) > 0.002 && (state.bhRadius ?? 0) > 0.002) {
        pass.setPipeline(this.bhPipeline);
        pass.setBindGroup(0, this.bhBindGroup);
        pass.draw(4, 1);
      }

      pass.end();
    }

    // Pass 2: Soft Ribbon Glow on hdrTex only
    for (let i = 0; i < this.bloomLevels; i++) {
      const pass = enc.beginRenderPass({
        colorAttachments: [
          {
            view: this.bloomViews[i],
            clearValue: { r: 0, g: 0, b: 0, a: 0 },
            loadOp: 'clear',
            storeOp: 'store',
          },
        ],
      });
      pass.setPipeline(this.bloomDownPipeline);
      pass.setBindGroup(0, this.bloomDownBindGroups[i]);
      pass.draw(3);
      pass.end();
    }

    for (let i = 0; i < this.bloomUpBindGroups.length; i++) {
      const step = this.bloomUpBindGroups[i];
      const pass = enc.beginRenderPass({
        colorAttachments: [
          {
            view: step.targetView,
            loadOp: 'load',
            storeOp: 'store',
          },
        ],
      });
      pass.setPipeline(this.bloomUpPipeline);
      pass.setBindGroup(0, step.bindGroup);
      pass.draw(3);
      pass.end();
    }

    // Pass 3: Crisp Nearest-Neighbor Composite (Stepped Cosmic Palette + Crisp Overlay) -> Swapchain
    {
      const swapView = this.context.getCurrentTexture().createView();
      const pass = enc.beginRenderPass({
        colorAttachments: [
          {
            view: swapView,
            clearValue: { r: 0.027, g: 0.035, b: 0.102, a: 1 },
            loadOp: 'clear',
            storeOp: 'store',
          },
        ],
      });
      pass.setPipeline(this.compositePipeline);
      pass.setBindGroup(0, this.compositeBindGroup);
      pass.draw(3);
      pass.end();
    }

    this.device.queue.submit([enc.finish()]);
  }
}

export class WebGPUUnsupportedError extends Error {
  constructor(message) {
    super(message);
    this.name = 'WebGPUUnsupportedError';
  }
}
