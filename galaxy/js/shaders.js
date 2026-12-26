// Dual-Scale Chunky Pixel-Art WebGPU Shaders for Galaxy:
// - Galaxy scale: Lush sweeping magenta/orchid/coral-gold & deep indigo-violet spiral ribbons
//   with razor-crisp white/ice-cyan ✦ sparkles over midnight #07091a space (matching reference artwork).
// - Expanded Star-System scale: Crisp warm amber-gold (+) vs. cool ice-sapphire (-) orbiting stars,
//   pulsing central pixel Sun, breathing dotted orbital rings, and live incoming/outgoing pixel
//   energy sparks + shockwaves driven by the real LLM neuron's firing activation!

export const UNIFORMS_WGSL = /* wgsl */ `
struct Uniforms {
  mvp: mat4x4<f32>,         // 0..15
  artViewport: vec4<f32>,   // 16..19: artW, artH, canvasW, canvasH
  wave: vec4<f32>,          // 20..23: wavePhase, waveActive, time, loadProgress
  tokens: vec4<u32>,        // 24..27: currentToken, winningToken, hoveredId, selectedId
  bhPos: vec4<f32>,         // 28..31: bx, by, bz, bhRadius
  bhParams: vec4<f32>,      // 32..35: bhStrength, bhSwirl, reducedMotion, cameraDist
  flarePos: vec4<f32>,      // 36..39: fx, fy, fz, flareIntensity
  highlightPos: vec4<f32>,  // 40..43: hx, hy, hz, highlightKind (0=none,1=hover,2=selected)
  expandCenter: vec4<f32>,  // 44..47: scx, scy, scz, expandProgress
  expandMeta: vec4<u32>,    // 48..51: expandSysId, expandSysType, signShapeMode, unused
  orbitPhases: vec4<f32>,   // 52..55: phase0, phase1, phase2, precession
  orbitBreath: vec4<f32>,   // 56..59: breath0, breath1, breath2, sunEnergy
  systemPulse: vec4<f32>,   // 60..63: sunSign, inPulse, outPulse, shockRadius
};
`;

const STAR_SHARED_WGSL = /* wgsl */ `
struct Star {
  posX: f32,
  posY: f32,
  posZ: f32,
  stage: f32,
  weight: f32,
  actIdx: u32,
  packedMeta: u32,
  scale: f32,
  sysId: u32,
  orbitMeta: u32,
};

fn computeExpandedPos(
  center: vec3<f32>,
  orbitMeta: u32,
  phases: vec4<f32>,
  breath: vec4<f32>,
  radialKick: f32
) -> vec3<f32> {
  let shell = orbitMeta & 3u;
  if (shell == 3u) {
    return center;
  }
  let subIdx = (orbitMeta >> 2u) & 0x3ffu;
  let subCount = max(1u, (orbitMeta >> 12u) & 0x3ffu);
  let sysType = (orbitMeta >> 22u) & 3u;

  var R = select(select(0.056, 0.100, shell == 1u), 0.148, shell == 2u);
  var extraY = 0.0;
  if (sysType == 0u) {
    R = select(0.060, 0.112, shell == 1u);
  } else if (sysType == 1u) {
    let band = f32((subIdx * 17u) % 13u) / 12.0 - 0.5;
    R = R + band * 0.028;
    extraY = (f32((subIdx * 29u) % 13u) / 12.0 - 0.5) * 0.018;
  }

  let bScale = select(select(breath.x, breath.y, shell == 1u), breath.z, shell == 2u);
  R = R * bScale + radialKick;

  let phase = select(select(phases.x, phases.y, shell == 1u), phases.z, shell == 2u);
  let prec = phases.w;
  let angle = (f32(subIdx) / f32(subCount)) * 6.2831853 + f32(shell) * 0.41 + phase;
  let lx = R * cos(angle);
  let lz = R * sin(angle);
  let ly = extraY;

  let baseTilt = select(select(-0.24, 0.18, shell == 1u), -0.12, shell == 2u);
  let baseYaw = select(select(0.35, 1.55, shell == 1u), 2.75, shell == 2u);
  let tilt = baseTilt + sin(prec + f32(shell) * 1.9) * 0.045;
  let yaw = baseYaw + prec * select(0.09, -0.12, shell == 1u);
  let ct = cos(tilt);
  let st = sin(tilt);
  let cy = cos(yaw);
  let sy = sin(yaw);

  let ty = ly * ct - lz * st;
  let tz = ly * st + lz * ct;
  let rx = lx * cy + tz * sy;
  let rz = -lx * sy + tz * cy;

  return center + vec3<f32>(rx, ty, rz);
}

struct BhResult {
  pos: vec3<f32>,
  atten: f32,
  zeroed: f32,
};

fn applyBlackHole(inPos: vec3<f32>, bhPos: vec4<f32>, bhParams: vec4<f32>) -> BhResult {
  var res: BhResult;
  res.pos = inPos;
  res.atten = 1.0;
  res.zeroed = 0.0;
  let bhStrength = bhParams.x;
  let bhRadius = bhPos.w;
  if (bhStrength > 0.001 && bhRadius > 0.001) {
    let delta = inPos - bhPos.xyz;
    let dist = length(delta);
    let pullRange = bhRadius * 2.15;
    if (dist < pullRange) {
      let normD = dist / pullRange;
      let insideCapture = 1.0 - smoothstep(bhRadius * 0.85, bhRadius * 1.05, dist);
      res.zeroed = insideCapture * bhStrength;

      let pull = pow(max(1e-5, 1.0 - normD), 2.15) * bhStrength;
      let swirlAngle = pull * (3.8 + bhParams.y * 1.4) * select(1.0, 0.45, bhParams.z > 0.5);
      let cs = cos(swirlAngle);
      let sn = sin(swirlAngle);
      let rx = delta.x * cs - delta.z * sn;
      let rz = delta.x * sn + delta.z * cs;
      let shrink = mix(1.0, 0.05, pull);
      let pulledDelta = vec3<f32>(rx, delta.y * (1.0 - pull * 0.88), rz) * shrink;
      res.pos = bhPos.xyz + pulledDelta;

      let eventR = bhRadius * 0.25;
      let newDist = length(pulledDelta);
      let swallow = smoothstep(eventR * 0.55, eventR * 1.45, newDist);
      let rimDiff = (newDist - eventR * 1.5) / max(0.02, eventR * 0.8);
      let rimBoost = exp(-(rimDiff * rimDiff)) * 0.85 * bhStrength;
      res.atten = swallow * (1.0 + rimBoost) * mix(1.0, 0.22, res.zeroed);
    }
  }
  return res;
}
`;

// ---------------------------------------------------------------------------
// Pass 1A: Spiral Ribbon Density Accumulation -> hdrTex (1-vertex point-list!)
// R = warm (+) ribbon energy, G = core oval glow, B = cool (-) ribbon energy, A = wave flare energy
// Renders all 260,032 real weights with 4x fewer vertices & 4x less overdraw than 2x2 quads!
// ---------------------------------------------------------------------------
export const RIBBON_STAR_SHADER = /* wgsl */ `
${UNIFORMS_WGSL}
${STAR_SHARED_WGSL}

@group(0) @binding(0) var<uniform> u: Uniforms;
@group(0) @binding(1) var<storage, read> stars: array<Star>;
@group(0) @binding(2) var<storage, read> actInputs: array<f32>;

struct VsOut {
  @builtin(position) clipPos: vec4<f32>,
  @location(0) energy: vec4<f32>, // (warmE, coreE, coolE, flareE)
};

@vertex
fn vs_main(@builtin(vertex_index) iid: u32) -> VsOut {
  var out: VsOut;

  let s = stars[iid];
  let kind = s.packedMeta & 0xfu;
  // Deep-space norm halo stars render exclusively in Pass 1B (crispTex) so they stay pinpoint sharp!
  if (kind == 1u || kind == 6u || kind == 10u) {
    out.clipPos = vec4<f32>(2.0, 2.0, 2.0, 1.0);
    out.energy = vec4<f32>(0.0);
    return out;
  }

  let expandProg = u.expandCenter.w;
  // Expanded star-system members transition cleanly into crispTex!
  if (expandProg > 0.25 && s.sysId == u.expandMeta.x) {
    out.clipPos = vec4<f32>(2.0, 2.0, 2.0, 1.0);
    out.energy = vec4<f32>(0.0);
    return out;
  }

  let loadProg = u.wave.w;
  let revealEdge = loadProg * 1.18 - s.stage;
  let reveal = clamp(revealEdge * 8.0, 0.0, 1.0);
  if (reveal <= 0.001) {
    out.clipPos = vec4<f32>(2.0, 2.0, 2.0, 1.0);
    out.energy = vec4<f32>(0.0);
    return out;
  }

  let homePos = vec3<f32>(s.posX, s.posY, s.posZ);
  let bh = applyBlackHole(homePos, u.bhPos, u.bhParams);
  let clip = u.mvp * vec4<f32>(bh.pos, 1.0);
  if (clip.w <= 0.02) {
    out.clipPos = vec4<f32>(2.0, 2.0, 2.0, 1.0);
    out.energy = vec4<f32>(0.0);
    return out;
  }

  let ndc = clip.xy / clip.w;
  if (abs(ndc.x) > 1.06 || abs(ndc.y) > 1.06) {
    out.clipPos = vec4<f32>(2.0, 2.0, 2.0, 1.0);
    out.energy = vec4<f32>(0.0);
    return out;
  }

  let absW = abs(s.weight);
  let mNorm = absW * s.scale;
  let mRatio = mNorm / (mNorm + 0.14);
  let mag = select(0.0, pow(max(1e-5, mRatio), 1.35), mRatio > 1e-5);

  let rGal = length(vec2<f32>(homePos.x, homePos.z));
  // Scaled by ~2.05 to match the integrated energy of the previous 2x2 ribbon splat!
  let coreE = select(0.0, 0.115 * exp(-(rGal * rGal) / 0.024), kind == 0u);
  var dens = 0.037;
  if (kind == 0u) {
    dens = 0.074;
  } else if (kind >= 2u && kind <= 5u) {
    dens = 0.043;
  }

  // Causal thinking wave flare (live_weight * actual_input)
  var flareE = 0.0;
  let liveW = s.weight * (1.0 - bh.zeroed);
  if (u.wave.y > 0.001 && bh.zeroed < 0.95) {
    let dt = u.wave.x - s.stage;
    let sigma = select(0.026, 0.088, dt >= 0.0);
    let env = exp(-(dt * dt) / (sigma * sigma));
    let row = (s.packedMeta >> 12u) & 0x3ffu;
    var contrib = 0.0;
    if (kind == 0u) {
      if (row == u.tokens.x) {
        contrib = liveW * 1.25 * env;
      }
      let dtOut = u.wave.x - 0.945;
      let envOut = exp(-(dtOut * dtOut) / (0.055 * 0.055));
      if (envOut > 0.005) {
        let finalX = actInputs[s.actIdx];
        let winBoost = select(0.14, 1.35, row == u.tokens.y);
        contrib = contrib + liveW * finalX * winBoost * envOut;
      }
    } else if (env > 0.004) {
      contrib = liveW * actInputs[s.actIdx] * env;
    }
    let absC = abs(contrib) * s.scale;
    if (absC > 0.002) {
      let rmGain = select(1.0, 0.65, u.bhParams.z > 0.5);
      flareE = min(0.56, pow(max(1e-5, absC * 2.8), 0.82) * 0.138) * u.wave.y * rmGain;
    }
  }

  // Dim background spiral gently while exploring inside an expanded neuron star system
  let bgDim = mix(1.0, 0.42, expandProg);
  let e = (0.0072 + mag * dens) * reveal * bh.atten * bgDim;
  let isPos = s.weight >= 0.0;
  let wE = select(e * 0.14, e, isPos);
  let cE = select(e, e * 0.10, isPos);

  // Snap to integer art-pixel center for exact 1x1 WebGPU point-list splat!
  let artSize = u.artViewport.xy;
  let artCoord = vec2<f32>(
    (ndc.x * 0.5 + 0.5) * artSize.x,
    (0.5 - ndc.y * 0.5) * artSize.y
  );
  let snapped = floor(artCoord) + vec2<f32>(0.5, 0.5);
  let outNdc = vec2<f32>(
    (snapped.x / artSize.x) * 2.0 - 1.0,
    1.0 - (snapped.y / artSize.y) * 2.0
  );

  out.clipPos = vec4<f32>(outNdc, 0.0, 1.0);
  out.energy = vec4<f32>(wE, coreE * reveal * bh.atten * bgDim, cE, flareE * reveal * bh.atten * bgDim);
  return out;
}

@fragment
fn fs_main(in: VsOut) -> @location(0) vec4<f32> {
  return in.energy;
}
`;

// ---------------------------------------------------------------------------
// Pass 1B: Crisp Pixel Sparkles, Deep-Space Norm Halo Stars, & Living Expanded Star Systems -> crispTex
// ZERO blur — razor-sharp pixel art composited over the stepped cosmic spiral ribbons!
// ---------------------------------------------------------------------------
export const CRISP_STAR_SHADER = /* wgsl */ `
${UNIFORMS_WGSL}
${STAR_SHARED_WGSL}

@group(0) @binding(0) var<uniform> u: Uniforms;
@group(0) @binding(1) var<storage, read> stars: array<Star>;
@group(0) @binding(2) var<storage, read> actInputs: array<f32>;
@group(0) @binding(3) var<storage, read> crispIndices: array<u32>;

struct VsOut {
  @builtin(position) clipPos: vec4<f32>,
  @location(0) localPx: vec2<f32>,
  @location(1) color: vec3<f32>,
  @location(2) lum: f32,
  @location(3) style: f32, // 0=1px, 1=3x3 +, 2=small ✦, 3=big ✦, 4=Living Sun, 5=minus-bar (−)
};

@vertex
fn vs_main(
  @builtin(vertex_index) vid: u32,
  @builtin(instance_index) instIdx: u32
) -> VsOut {
  var out: VsOut;
  let corner = vec2<f32>(
    f32((vid & 1u) * 2u) - 1.0,
    f32(((vid >> 1u) & 1u) * 2u) - 1.0
  );

  let iid = crispIndices[instIdx];
  let s = stars[iid];
  let kind = s.packedMeta & 0xfu;
  let expandProg = u.expandCenter.w;
  let isExpandedMember = (expandProg > 0.05) && (s.sysId == u.expandMeta.x);
  let isHaloNorm = (kind == 1u || kind == 6u || kind == 10u);
  let macroSp = (s.orbitMeta >> 24u) & 3u;
  let isSelected = iid == u.tokens.w;
  let isHovered = iid == u.tokens.z;

  let loadProg = u.wave.w;
  let revealEdge = loadProg * 1.18 - s.stage;
  let reveal = clamp(revealEdge * 8.0, 0.0, 1.0);
  if (reveal <= 0.001) {
    out.clipPos = vec4<f32>(2.0, 2.0, 2.0, 1.0);
    out.localPx = vec2<f32>(0.0);
    out.color = vec3<f32>(0.0);
    out.lum = 0.0;
    out.style = 0.0;
    return out;
  }

  // Evaluate live thinking-wave contribution (weight * actual_input)
  var flare = 0.0;
  var flareSign = select(-1.0, 1.0, s.weight >= 0.0);
  if (u.wave.y > 0.001) {
    let dt = u.wave.x - s.stage;
    let sigma = select(0.025, 0.088, dt >= 0.0);
    let env = exp(-(dt * dt) / (sigma * sigma));
    let row = (s.packedMeta >> 12u) & 0x3ffu;
    var contrib = 0.0;
    if (kind == 0u) {
      if (row == u.tokens.x) {
        contrib = s.weight * 1.3 * env;
      }
      let dtOut = u.wave.x - 0.945;
      let envOut = exp(-(dtOut * dtOut) / (0.055 * 0.055));
      if (envOut > 0.005) {
        let finalX = actInputs[s.actIdx];
        let winBoost = select(0.14, 1.45, row == u.tokens.y);
        contrib = contrib + s.weight * finalX * winBoost * envOut;
      }
    } else if (env > 0.004) {
      contrib = s.weight * actInputs[s.actIdx] * env;
    }
    let absC = abs(contrib) * s.scale;
    if (absC > 0.002) {
      let rmGain = select(1.0, 0.65, u.bhParams.z > 0.5);
      flare = min(2.6, pow(max(1e-5, absC * 3.2), 0.82) * 1.4) * u.wave.y * rmGain;
      flareSign = select(-1.0, 1.0, contrib >= 0.0);
    }
  }

  // Cull non-sparkle ribbon dust stars in crisp pass (and disable transient strobe sparkles in calm mode!)
  let isCalm = u.bhParams.z > 0.5;
  let isWaveSparkle = (!isCalm) && (flare > 0.92);
  if (!isExpandedMember && !isHaloNorm && macroSp == 0u && !isSelected && !isHovered && !isWaveSparkle) {
    out.clipPos = vec4<f32>(2.0, 2.0, 2.0, 1.0);
    out.localPx = vec2<f32>(0.0);
    out.color = vec3<f32>(0.0);
    out.lum = 0.0;
    out.style = 0.0;
    return out;
  }

  let homePos = vec3<f32>(s.posX, s.posY, s.posZ);
  var pos = homePos;
  let shell = s.orbitMeta & 3u;
  let isSun = (s.sysId != 0xffffffffu) && (shell == 3u);

  if (isExpandedMember) {
    // Individual star breathes radially outward when its own weight * input surges!
    let radialKick = clamp(flare * 0.009, 0.0, 0.018);
    let ep = computeExpandedPos(u.expandCenter.xyz, s.orbitMeta, u.orbitPhases, u.orbitBreath, radialKick);
    pos = mix(homePos, ep, expandProg);
  }

  let bh = applyBlackHole(pos, u.bhPos, u.bhParams);
  let clip = u.mvp * vec4<f32>(bh.pos, 1.0);
  if (clip.w <= 0.015) {
    out.clipPos = vec4<f32>(2.0, 2.0, 2.0, 1.0);
    out.localPx = vec2<f32>(0.0);
    out.color = vec3<f32>(0.0);
    out.lum = 0.0;
    out.style = 0.0;
    return out;
  }

  let ndc = clip.xy / clip.w;
  if (abs(ndc.x) > 1.08 || abs(ndc.y) > 1.08) {
    out.clipPos = vec4<f32>(2.0, 2.0, 2.0, 1.0);
    out.localPx = vec2<f32>(0.0);
    out.color = vec3<f32>(0.0);
    out.lum = 0.0;
    out.style = 0.0;
    return out;
  }

  let absW = abs(s.weight);
  let mNorm = absW * s.scale;
  let mRatio = mNorm / (mNorm + 0.14);
  let mag = select(0.0, pow(max(1e-5, mRatio), 1.35), mRatio > 1e-5);
  let isPos = s.weight >= 0.0;

  var col = vec3<f32>(1.0);
  var lum = 1.0;
  var style = 0.0;

  if (isExpandedMember) {
    // INSIDE A STAR SYSTEM -> crisp clear warm gold (+) vs cool sapphire-blue (-)!
    let warmGold = mix(vec3<f32>(1.00, 0.68, 0.24), vec3<f32>(1.00, 0.92, 0.72), mag);
    let coolBlue = mix(vec3<f32>(0.30, 0.66, 1.00), vec3<f32>(0.78, 0.94, 1.00), mag);
    col = select(coolBlue, warmGold, isPos);

    if (isSun) {
      // Living Central Pixel Sun — pulses brightness & tint with the neuron's live activation!
      let sunEnergy = u.orbitBreath.w;
      let sunTint = select(vec3<f32>(0.58, 0.88, 1.0), vec3<f32>(1.00, 0.88, 0.56), u.systemPulse.x >= 0.0);
      col = mix(col, sunTint, 0.65);
      lum = (1.15 + sunEnergy * 0.55 + flare * 0.35) * smoothstep(0.05, 0.55, expandProg);
      style = 4.0;
    } else {
      let sysType = (s.orbitMeta >> 22u) & 3u;
      let signShapes = u.expandMeta.z == 1u;
      if (sysType == 1u) {
        // Attention Head (1,536 weights): keep individual gold/blue orbital stars sparkling cleanly without whiteout!
        lum = (0.14 + mag * 0.24 + flare * 0.28) * smoothstep(0.05, 0.65, expandProg);
        if (flare > 0.35) {
          let hot = select(vec3<f32>(0.74, 0.95, 1.0), vec3<f32>(1.0, 0.95, 0.76), flareSign >= 0.0);
          col = mix(col, hot, clamp(flare * 0.4, 0.0, 0.7));
        }
        if (signShapes && (mag > 0.28 || flare > 0.35)) {
          style = select(5.0, 1.0, isPos);
        } else if (mag > 0.62 || flare > 0.95) {
          style = 1.0;
        } else {
          style = 0.0;
        }
      } else {
        lum = (0.56 + mag * 0.85 + flare * 0.72) * smoothstep(0.05, 0.65, expandProg);
        if (flare > 0.30) {
          let hot = select(vec3<f32>(0.74, 0.95, 1.0), vec3<f32>(1.0, 0.95, 0.76), flareSign >= 0.0);
          col = mix(col, hot, clamp(flare * 0.45, 0.0, 0.78));
        }
        if (signShapes) {
          // Color-blind / high-contrast mode: explicit '+' shape for positive, '−' horizontal bar for negative!
          style = select(5.0, select(1.0, 2.0, mag > 0.55 || flare > 0.65), isPos);
        } else if (mag > 0.48 || flare > 0.62) {
          style = 2.0; // crisp ✦ sparkle
        } else if (mag > 0.22 || flare > 0.25) {
          style = 1.0; // crisp '+' pixel star
        } else {
          style = 0.0; // crisp 1x1 pixel star
        }
      }
    }
  } else if (isHaloNorm) {
    // Deep-space halo & outer rim norm stars (real weights!) — crisp white, ice-blue & rose pinpoints
    let tintPick = iid % 3u;
    if (tintPick == 0u) {
      col = vec3<f32>(1.00, 0.86, 0.96); // soft rose-white
    } else if (tintPick == 1u) {
      col = vec3<f32>(0.68, 0.88, 1.00); // crisp ice-blue
    } else {
      col = vec3<f32>(0.96, 0.98, 1.00); // pure starlight white
    }
    let bgDim = mix(1.0, 0.45, expandProg);
    lum = (0.78 + mag * 0.45 + flare * 0.55) * bgDim;
    style = f32(macroSp);
    if (flare > 1.95) {
      style = max(style, 1.0);
    }
  } else if (macroSp > 0u) {
    // Iconic crisp 4-point white & cyan ✦ diamond sparkles perched along the spiral ribbons!
    let bgDim = mix(1.0, 0.30, expandProg);
    let twinkle = 0.86 + 0.14 * sin(u.wave.z * 2.4 + f32(iid % 97u));
    col = select(vec3<f32>(0.72, 0.90, 1.00), vec3<f32>(1.00, 0.92, 0.98), isPos);
    lum = (1.05 + flare * 0.65) * twinkle * bgDim;
    style = f32(macroSp);
  } else if (isWaveSparkle) {
    // Transient crisp ✦ sparkles riding the thinking wave outward through the spiral arms!
    let bgDim = mix(1.0, 0.25, expandProg);
    col = select(vec3<f32>(0.65, 0.92, 1.0), vec3<f32>(1.0, 0.90, 0.62), flareSign >= 0.0);
    lum = min(1.35, flare * 0.72) * bgDim;
    style = select(1.0, 2.0, flare > 1.55);
  }

  if (isSelected) {
    col = mix(col, vec3<f32>(1.0, 0.96, 0.86), 0.55);
    lum = max(lum, 1.35);
    style = max(style, 2.0);
  } else if (isHovered) {
    col = mix(col, vec3<f32>(1.0, 0.96, 0.92), 0.35);
    lum = max(lum, 1.15);
    style = max(style, 1.0);
  }

  lum = lum * reveal * bh.atten;

  let artSize = u.artViewport.xy;
  let artCoord = vec2<f32>(
    (ndc.x * 0.5 + 0.5) * artSize.x,
    (0.5 - ndc.y * 0.5) * artSize.y
  );
  let snapped = floor(artCoord) + vec2<f32>(0.5, 0.5);

  var halfArtPx = 0.5;
  if (style > 4.5) {
    halfArtPx = 1.5;  // 3x1 crisp '−' minus-bar for negative weights in color-blind shape mode
  } else if (style > 3.5) {
    halfArtPx = 11.5; // Living pulsing Pixel Sun
  } else if (style > 2.5) {
    halfArtPx = 5.5;  // Iconic large ✦ diamond sparkle
  } else if (style > 1.5) {
    halfArtPx = 3.5;  // Medium ✦ sparkle
  } else if (style > 0.5) {
    halfArtPx = 1.5;  // 3x3 '+' pixel star
  }

  let vArt = snapped + corner * halfArtPx;
  let outNdc = vec2<f32>(
    (vArt.x / artSize.x) * 2.0 - 1.0,
    1.0 - (vArt.y / artSize.y) * 2.0
  );

  out.clipPos = vec4<f32>(outNdc, 0.0, 1.0);
  out.localPx = corner * halfArtPx;
  out.color = col;
  out.lum = lum;
  out.style = style;
  return out;
}

@fragment
fn fs_main(in: VsOut) -> @location(0) vec4<f32> {
  if (in.lum <= 0.001) {
    return vec4<f32>(0.0);
  }
  let p = round(in.localPx);
  let ax = abs(p.x);
  let ay = abs(p.y);

  if (in.style < 0.5) {
    return vec4<f32>(in.color * in.lum, 0.0);
  } else if (in.style < 1.5) {
    let m = ax + ay;
    if (m > 1.1) { return vec4<f32>(0.0); }
    let col = select(in.color, vec3<f32>(1.0), m < 0.5);
    let w = select(0.68, 1.15, m < 0.5);
    return vec4<f32>(col * (in.lum * w), 0.0);
  } else if (in.style < 3.5) {
    // Razor-crisp 4-point pixel diamond sparkle ✦ (exact match to reference!)
    let maxArm = select(3.2, 5.2, in.style > 2.5);
    if (ax < 0.5 && ay < 0.5) {
      return vec4<f32>(vec3<f32>(1.0) * (in.lum * 1.35), 0.0);
    }
    if (ax < 1.5 && ay < 1.5) {
      return vec4<f32>(mix(in.color, vec3<f32>(1.0), 0.72) * (in.lum * 0.92), 0.0);
    }
    if ((ax < 0.5 && ay <= maxArm) || (ay < 0.5 && ax <= maxArm)) {
      let k = max(ax, ay);
      let w = max(0.0, 1.0 - (k - 1.0) / maxArm) * 0.95;
      let c = select(in.color, vec3<f32>(1.0), k <= 2.2);
      return vec4<f32>(c * (in.lum * w), 0.0);
    }
    return vec4<f32>(0.0);
  } else if (in.style > 4.5) {
    // Crisp 3x1 horizontal '−' minus-bar pixel shape for negative weights (color-blind / high-contrast mode!)
    if (ay > 0.5 || ax > 1.2) { return vec4<f32>(0.0); }
    let col = select(in.color, vec3<f32>(0.90, 0.97, 1.0), ax < 0.5);
    return vec4<f32>(col * (in.lum * 1.15), 0.0);
  } else {
    // Living Pulsing Pixel Sun! Radius & diffraction ray length breathe with u.orbitBreath.w!
    let sunEnergy = u.orbitBreath.w;
    let pulseR = 2.9 + min(1.5, sunEnergy * 0.65);
    let rayLen = 6.5 + min(4.8, sunEnergy * 2.4);
    let d = length(p);
    if (d <= pulseR * 0.58) {
      return vec4<f32>(vec3<f32>(1.0, 0.99, 0.94) * (in.lum * 1.65), 0.0);
    }
    if (d <= pulseR) {
      return vec4<f32>(mix(in.color, vec3<f32>(1.0), 0.35) * (in.lum * 1.10), 0.0);
    }
    if (d <= pulseR + 1.15) {
      return vec4<f32>(in.color * (in.lum * 0.52), 0.0);
    }
    if ((ax < 0.5 && ay <= rayLen) || (ay < 0.5 && ax <= rayLen)) {
      let k = max(ax, ay);
      let fade = max(0.0, 1.0 - (k - pulseR) / max(1.0, rayLen - pulseR + 1.5));
      return vec4<f32>(mix(in.color, vec3<f32>(1.0), fade * 0.6) * (in.lum * fade * 0.88), 0.0);
    }
    return vec4<f32>(0.0);
  }
}
`;

// ---------------------------------------------------------------------------
// Living Dotted Pixel-Art Orbital Rings (breathe & precess with real neuron state!)
// ---------------------------------------------------------------------------
export const ORBIT_SHADER = /* wgsl */ `
${UNIFORMS_WGSL}

struct VsOut {
  @builtin(position) clipPos: vec4<f32>,
  @location(0) color: vec3<f32>,
};

@group(0) @binding(0) var<uniform> u: Uniforms;

@vertex
fn vs_main(
  @builtin(vertex_index) vid: u32,
  @builtin(instance_index) iid: u32
) -> VsOut {
  var out: VsOut;
  let expandProg = u.expandCenter.w;
  if (expandProg <= 0.04) {
    out.clipPos = vec4<f32>(2.0, 2.0, 2.0, 1.0);
    out.color = vec3<f32>(0.0);
    return out;
  }

  let dotsPerRing = 96u;
  let shell = iid / dotsPerRing;
  let dotIdx = iid % dotsPerRing;
  let sysType = u.expandMeta.y;

  if (sysType == 0u && shell >= 2u) {
    out.clipPos = vec4<f32>(2.0, 2.0, 2.0, 1.0);
    out.color = vec3<f32>(0.0);
    return out;
  }

  var R = select(select(0.056, 0.100, shell == 1u), 0.148, shell == 2u);
  if (sysType == 0u) {
    R = select(0.060, 0.112, shell == 1u);
  }
  let bScale = select(select(u.orbitBreath.x, u.orbitBreath.y, shell == 1u), u.orbitBreath.z, shell == 2u);
  R = R * bScale * expandProg;

  let prec = u.orbitPhases.w;
  let baseTilt = select(select(-0.24, 0.18, shell == 1u), -0.12, shell == 2u);
  let baseYaw = select(select(0.35, 1.55, shell == 1u), 2.75, shell == 2u);
  let tilt = baseTilt + sin(prec + f32(shell) * 1.9) * 0.045;
  let yaw = baseYaw + prec * select(0.09, -0.12, shell == 1u);

  let phase = select(select(u.orbitPhases.x, u.orbitPhases.y, shell == 1u), u.orbitPhases.z, shell == 2u);
  let angle = (f32(dotIdx) / f32(dotsPerRing)) * 6.2831853 + phase * 0.25;

  let lx = R * cos(angle);
  let lz = R * sin(angle);
  let ct = cos(tilt);
  let st = sin(tilt);
  let cy = cos(yaw);
  let sy = sin(yaw);

  let ty = -lz * st;
  let tz = lz * ct;
  let rx = lx * cy + tz * sy;
  let rz = -lx * sy + tz * cy;

  let worldPos = u.expandCenter.xyz + vec3<f32>(rx, ty, rz);
  let clip = u.mvp * vec4<f32>(worldPos, 1.0);
  if (clip.w <= 0.02) {
    out.clipPos = vec4<f32>(2.0, 2.0, 2.0, 1.0);
    out.color = vec3<f32>(0.0);
    return out;
  }

  let ndc = clip.xy / clip.w;
  let artSize = u.artViewport.xy;
  let artCoord = vec2<f32>(
    (ndc.x * 0.5 + 0.5) * artSize.x,
    (0.5 - ndc.y * 0.5) * artSize.y
  );
  let snapped = floor(artCoord) + vec2<f32>(0.5, 0.5);
  let corner = vec2<f32>(
    f32((vid & 1u) * 2u) - 1.0,
    f32(((vid >> 1u) & 1u) * 2u) - 1.0
  );
  let vArt = snapped + corner * 0.5;
  let outNdc = vec2<f32>(
    (vArt.x / artSize.x) * 2.0 - 1.0,
    1.0 - (vArt.y / artSize.y) * 2.0
  );

  out.clipPos = vec4<f32>(outNdc, 0.0, 1.0);
  let fade = smoothstep(0.05, 0.85, expandProg);
  // Subtle warm glow on active shell when signals surge!
  let pulseGlow = select(u.systemPulse.y, u.systemPulse.z, shell == 2u);
  let baseCol = mix(vec3<f32>(0.24, 0.30, 0.46), vec3<f32>(0.85, 0.68, 0.44), pulseGlow * 0.55);
  out.color = baseCol * (0.42 + pulseGlow * 0.35) * fade;
  return out;
}

@fragment
fn fs_main(in: VsOut) -> @location(0) vec4<f32> {
  return vec4<f32>(in.color, 0.0);
}
`;

// ---------------------------------------------------------------------------
// Living Neuron Energy Sparks + Expanding Sun Shockwave Ring -> crispTex
// Visualizes real incoming Gate/Feature pulses and outgoing Output emissions!
// ---------------------------------------------------------------------------
export const PULSE_SHADER = /* wgsl */ `
${UNIFORMS_WGSL}

struct PulseVert {
  @location(0) pos: vec3<f32>,
  @location(1) colorAlpha: vec4<f32>,
};

struct VsOut {
  @builtin(position) clipPos: vec4<f32>,
  @location(0) colorAlpha: vec4<f32>,
};

@group(0) @binding(0) var<uniform> u: Uniforms;

@vertex
fn vs_main(
  @builtin(vertex_index) vid: u32,
  in: PulseVert
) -> VsOut {
  var out: VsOut;
  let corner = vec2<f32>(
    f32((vid & 1u) * 2u) - 1.0,
    f32(((vid >> 1u) & 1u) * 2u) - 1.0
  );

  if (in.colorAlpha.a <= 0.01) {
    out.clipPos = vec4<f32>(2.0, 2.0, 2.0, 1.0);
    out.colorAlpha = vec4<f32>(0.0);
    return out;
  }

  let clip = u.mvp * vec4<f32>(in.pos, 1.0);
  if (clip.w <= 0.02) {
    out.clipPos = vec4<f32>(2.0, 2.0, 2.0, 1.0);
    out.colorAlpha = vec4<f32>(0.0);
    return out;
  }

  let ndc = clip.xy / clip.w;
  let artSize = u.artViewport.xy;
  let artCoord = vec2<f32>(
    (ndc.x * 0.5 + 0.5) * artSize.x,
    (0.5 - ndc.y * 0.5) * artSize.y
  );
  let snapped = floor(artCoord) + vec2<f32>(0.5, 0.5);
  let vArt = snapped + corner * 0.5;
  let outNdc = vec2<f32>(
    (vArt.x / artSize.x) * 2.0 - 1.0,
    1.0 - (vArt.y / artSize.y) * 2.0
  );

  out.clipPos = vec4<f32>(outNdc, 0.0, 1.0);
  out.colorAlpha = in.colorAlpha;
  return out;
}

@fragment
fn fs_main(in: VsOut) -> @location(0) vec4<f32> {
  return vec4<f32>(in.colorAlpha.rgb * in.colorAlpha.a, 0.0);
}
`;

// Dotted pixel-art 3D attention arcs arching over the galaxy
export const ARC_SHADER = /* wgsl */ `
${UNIFORMS_WGSL}

struct ArcVertex {
  @location(0) pos: vec3<f32>,
  @location(1) colorAlpha: vec4<f32>,
  @location(2) uv: vec2<f32>,
};

struct VsOut {
  @builtin(position) clipPos: vec4<f32>,
  @location(0) colorAlpha: vec4<f32>,
  @location(1) uv: vec2<f32>,
};

@group(0) @binding(0) var<uniform> u: Uniforms;

@vertex
fn vs_main(in: ArcVertex) -> VsOut {
  var out: VsOut;
  out.clipPos = u.mvp * vec4<f32>(in.pos, 1.0);
  out.colorAlpha = in.colorAlpha;
  out.uv = in.uv;
  return out;
}

@fragment
fn fs_main(in: VsOut) -> @location(0) vec4<f32> {
  let phase = fract(in.uv.x * 22.0 - u.wave.z * 1.8);
  let dash = step(0.45, phase);
  let cross = abs(in.uv.y);
  let core = step(cross, 0.45);
  let endFade = smoothstep(0.0, 0.08, in.uv.x) * smoothstep(1.0, 0.92, in.uv.x);
  let expandDim = 1.0 - u.expandCenter.w * 0.72;
  let energy = core * dash * endFade * in.colorAlpha.a * expandDim;
  return vec4<f32>(in.colorAlpha.rgb * energy, 0.0);
}
`;

// Crisp pixel-art rim condensation burst (iid=0) & crosshair star reticle (iid=1)
export const FLARE_SHADER = /* wgsl */ `
${UNIFORMS_WGSL}

struct VsOut {
  @builtin(position) clipPos: vec4<f32>,
  @location(0) localPx: vec2<f32>,
  @location(1) mode: f32,
  @location(2) strength: f32,
};

@group(0) @binding(0) var<uniform> u: Uniforms;

@vertex
fn vs_main(
  @builtin(vertex_index) vid: u32,
  @builtin(instance_index) iid: u32
) -> VsOut {
  var out: VsOut;
  let corner = vec2<f32>(
    f32((vid & 1u) * 2u) - 1.0,
    f32(((vid >> 1u) & 1u) * 2u) - 1.0
  );

  var worldPos = vec3<f32>(0.0);
  var strength = 0.0;
  var halfArtPx = 7.5;

  if (iid == 0u) {
    worldPos = u.flarePos.xyz;
    strength = u.flarePos.w;
    halfArtPx = 9.5;
    out.mode = 0.0;
  } else {
    worldPos = u.highlightPos.xyz;
    let kind = u.highlightPos.w;
    strength = select(0.0, 1.0, kind > 0.5);
    halfArtPx = select(6.5, 8.5, kind > 1.5);
    out.mode = kind;
  }

  if (strength <= 0.002) {
    out.clipPos = vec4<f32>(2.0, 2.0, 2.0, 1.0);
    out.localPx = vec2<f32>(0.0);
    out.strength = 0.0;
    return out;
  }

  let clip = u.mvp * vec4<f32>(worldPos, 1.0);
  if (clip.w <= 0.02) {
    out.clipPos = vec4<f32>(2.0, 2.0, 2.0, 1.0);
    out.localPx = vec2<f32>(0.0);
    out.strength = 0.0;
    return out;
  }

  let ndc = clip.xy / clip.w;
  let artSize = u.artViewport.xy;
  let artCoord = vec2<f32>(
    (ndc.x * 0.5 + 0.5) * artSize.x,
    (0.5 - ndc.y * 0.5) * artSize.y
  );
  let snapped = floor(artCoord) + vec2<f32>(0.5, 0.5);
  let vArt = snapped + corner * halfArtPx;
  let outNdc = vec2<f32>(
    (vArt.x / artSize.x) * 2.0 - 1.0,
    1.0 - (vArt.y / artSize.y) * 2.0
  );

  out.clipPos = vec4<f32>(outNdc, 0.0, 1.0);
  out.localPx = corner * halfArtPx;
  out.strength = strength;
  return out;
}

@fragment
fn fs_main(in: VsOut) -> @location(0) vec4<f32> {
  if (in.strength <= 0.002) {
    return vec4<f32>(0.0);
  }
  let p = round(in.localPx);
  let ax = abs(p.x);
  let ay = abs(p.y);

  if (in.mode < 0.5) {
    let d = length(p);
    var e = 0.0;
    if (d <= 1.6) {
      e = 1.6;
    } else if ((ax < 0.5 && ay <= 8.2) || (ay < 0.5 && ax <= 8.2)) {
      let k = max(ax, ay);
      e = max(0.0, 1.0 - k / 9.0) * 1.15;
    } else if (abs(ax - ay) < 0.6 && ax <= 3.2) {
      e = max(0.0, 1.0 - ax / 4.0) * 0.5;
    }
    if (e <= 0.001) { return vec4<f32>(0.0); }
    let col = mix(vec3<f32>(0.74, 0.90, 1.0), vec3<f32>(1.0, 0.92, 0.66), clamp(e * 0.6, 0.0, 1.0));
    return vec4<f32>(col * (e * in.strength * 1.25), 0.0);
  } else {
    let innerGap = select(3.5, 4.5, in.mode > 1.5);
    let outerTip = select(5.5, 7.5, in.mode > 1.5);
    let onH = (ay < 0.5) && (ax >= innerGap) && (ax <= outerTip);
    let onV = (ax < 0.5) && (ay >= innerGap) && (ay <= outerTip);
    if (!onH && !onV) {
      return vec4<f32>(0.0);
    }
    let col = select(vec3<f32>(0.76, 0.90, 1.0), vec3<f32>(1.0, 0.86, 0.50), in.mode > 1.5);
    return vec4<f32>(col * select(0.75, 1.15, in.mode > 1.5), 0.0);
  }
}
`;

// Stepped pixel-art Black Hole event horizon + swirling magenta-gold-cyan photon ring
export const BLACK_HOLE_SHADER = /* wgsl */ `
${UNIFORMS_WGSL}

struct VsOut {
  @builtin(position) clipPos: vec4<f32>,
  @location(0) uv: vec2<f32>,
  @location(1) strength: f32,
};

@group(0) @binding(0) var<uniform> u: Uniforms;

@vertex
fn vs_main(@builtin(vertex_index) vid: u32) -> VsOut {
  var out: VsOut;
  let corner = vec2<f32>(
    f32((vid & 1u) * 2u) - 1.0,
    f32(((vid >> 1u) & 1u) * 2u) - 1.0
  );
  out.uv = corner;

  let strength = u.bhParams.x;
  let radius = u.bhPos.w;
  if (strength <= 0.002 || radius <= 0.002) {
    out.clipPos = vec4<f32>(2.0, 2.0, 2.0, 1.0);
    out.strength = 0.0;
    return out;
  }

  let clip = u.mvp * vec4<f32>(u.bhPos.xyz, 1.0);
  if (clip.w <= 0.03) {
    out.clipPos = vec4<f32>(2.0, 2.0, 2.0, 1.0);
    out.strength = 0.0;
    return out;
  }

  let artSize = u.artViewport.xy;
  let focalY = artSize.y * 0.5 / tan(0.36652);
  let worldVisualR = max(0.05, radius * 0.58);
  let artRadius = clamp((worldVisualR / clip.w) * focalY, 8.0, artSize.y * 0.42);

  let ndc = clip.xy / clip.w;
  let artCoord = vec2<f32>(
    (ndc.x * 0.5 + 0.5) * artSize.x,
    (0.5 - ndc.y * 0.5) * artSize.y
  );
  let snapped = floor(artCoord) + vec2<f32>(0.5, 0.5);
  let vArt = snapped + corner * artRadius;
  let outNdc = vec2<f32>(
    (vArt.x / artSize.x) * 2.0 - 1.0,
    1.0 - (vArt.y / artSize.y) * 2.0
  );

  out.clipPos = vec4<f32>(outNdc, 0.0, 1.0);
  out.strength = strength;
  return out;
}

@fragment
fn fs_main(in: VsOut) -> @location(0) vec4<f32> {
  let r = length(in.uv);
  if (r >= 1.0 || in.strength <= 0.002) {
    return vec4<f32>(0.0, 0.0, 0.0, 0.0);
  }
  let horizon = (1.0 - smoothstep(0.36, 0.44, r)) * in.strength;
  let ang = atan2(in.uv.y, in.uv.x);
  let swirl = 0.72 + 0.28 * sin(ang * 3.0 - u.wave.z * 5.2 + r * 9.0);
  let p1 = (r - 0.47) * 13.0;
  let p2 = (r - 0.55) * 4.5;
  let photonRing = exp(-(p1 * p1)) * swirl * in.strength;
  let outerLensing = exp(-(p2 * p2)) * 0.34 * (1.0 - r) * in.strength;

  let ringCol = mix(
    vec3<f32>(1.0, 0.46, 0.68),
    vec3<f32>(1.0, 0.84, 0.48),
    0.45 + 0.45 * cos(ang * 2.0 + u.wave.z * 2.8)
  );
  let emission = ringCol * (photonRing * 1.45 + outerLensing * 0.85);
  let alpha = clamp(horizon * 0.99 + photonRing * 0.50 + outerLensing * 0.22, 0.0, 1.0);
  return vec4<f32>(emission, alpha);
}
`;

export const FULLSCREEN_VS = /* wgsl */ `
struct FsOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) uv: vec2<f32>,
};

@vertex
fn vs_full(@builtin(vertex_index) vid: u32) -> FsOut {
  var out: FsOut;
  let x = f32((vid << 1u) & 2u);
  let y = f32(vid & 2u);
  out.pos = vec4<f32>(x * 2.0 - 1.0, 1.0 - y * 2.0, 0.0, 1.0);
  out.uv = vec2<f32>(x, y);
  return out;
}
`;

export const BLOOM_DOWN_SHADER = /* wgsl */ `
${FULLSCREEN_VS}

struct BloomParams {
  texelSize: vec2<f32>,
  threshold: f32,
  intensity: f32,
};

@group(0) @binding(0) var srcTex: texture_2d<f32>;
@group(0) @binding(1) var srcSampler: sampler;
@group(0) @binding(2) var<uniform> p: BloomParams;

@fragment
fn fs_main(in: FsOut) -> @location(0) vec4<f32> {
  let d = p.texelSize * 1.05;
  let c0 = textureSample(srcTex, srcSampler, in.uv);
  let c1 = textureSample(srcTex, srcSampler, in.uv + vec2<f32>(-d.x, -d.y));
  let c2 = textureSample(srcTex, srcSampler, in.uv + vec2<f32>( d.x, -d.y));
  let c3 = textureSample(srcTex, srcSampler, in.uv + vec2<f32>(-d.x,  d.y));
  let c4 = textureSample(srcTex, srcSampler, in.uv + vec2<f32>( d.x,  d.y));
  return (c0 * 4.0 + c1 + c2 + c3 + c4) * (0.125 * p.intensity);
}
`;

export const BLOOM_UP_SHADER = /* wgsl */ `
${FULLSCREEN_VS}

struct BloomParams {
  texelSize: vec2<f32>,
  threshold: f32,
  intensity: f32,
};

@group(0) @binding(0) var srcTex: texture_2d<f32>;
@group(0) @binding(1) var srcSampler: sampler;
@group(0) @binding(2) var<uniform> p: BloomParams;

@fragment
fn fs_main(in: FsOut) -> @location(0) vec4<f32> {
  let d = p.texelSize * 1.2;
  var sum = textureSample(srcTex, srcSampler, in.uv) * 4.0;
  sum += textureSample(srcTex, srcSampler, in.uv + vec2<f32>( d.x,  0.0)) * 2.0;
  sum += textureSample(srcTex, srcSampler, in.uv + vec2<f32>(-d.x,  0.0)) * 2.0;
  sum += textureSample(srcTex, srcSampler, in.uv + vec2<f32>( 0.0,  d.y)) * 2.0;
  sum += textureSample(srcTex, srcSampler, in.uv + vec2<f32>( 0.0, -d.y)) * 2.0;
  sum += textureSample(srcTex, srcSampler, in.uv + vec2<f32>( d.x,  d.y));
  sum += textureSample(srcTex, srcSampler, in.uv + vec2<f32>(-d.x,  d.y));
  sum += textureSample(srcTex, srcSampler, in.uv + vec2<f32>( d.x, -d.y));
  sum += textureSample(srcTex, srcSampler, in.uv + vec2<f32>(-d.x, -d.y));
  return sum * ((1.0 / 16.0) * p.intensity);
}
`;

// ---------------------------------------------------------------------------
// Final Nearest-Neighbor Pixel-Art Composite:
// 1. Maps ribbon HDR (warmE, coreE, coolE, flareE) through our 8-band cosmic magenta-indigo-gold palette
// 2. Composites crispTex (sparkles, halo stars, living gold/blue expanded neuron star system, pulses, black hole)
// 3. Nearest-neighbor upscale to full HiDPI swapchain so every pixel edge stays razor-crisp!
// ---------------------------------------------------------------------------
export const COMPOSITE_SHADER = /* wgsl */ `
${FULLSCREEN_VS}

struct CompositeParams {
  artSize: vec2<f32>,
  expandProgress: f32,
  unused: f32,
};

@group(0) @binding(0) var hdrTex: texture_2d<f32>;
@group(0) @binding(1) var bloomTex: texture_2d<f32>;
@group(0) @binding(2) var crispTex: texture_2d<f32>;
@group(0) @binding(3) var nearSampler: sampler;
@group(0) @binding(4) var linSampler: sampler;
@group(0) @binding(5) var<uniform> p: CompositeParams;

fn bayer4x4(x: u32, y: u32) -> f32 {
  let xi = x & 3u;
  let yi = y & 3u;
  let p0 = (xi & 1u) ^ (yi & 1u);
  let p1 = ((xi >> 1u) & 1u) ^ ((yi >> 1u) & 1u);
  let b0 = (p0 << 1u) | (yi & 1u);
  let b1 = (p1 << 1u) | ((yi >> 1u) & 1u);
  let val = (b0 << 2u) | b1;
  return f32(val) / 16.0 - 0.5;
}

// Reference-matched warm cosmic ramp (deep indigo -> violet -> magenta -> orchid pink -> coral -> apricot gold -> cream white)
fn warmCosmicBand(i: i32) -> vec3<f32> {
  if (i <= 0) { return vec3<f32>(0.067, 0.082, 0.230); }
  if (i == 1) { return vec3<f32>(0.185, 0.115, 0.425); }
  if (i == 2) { return vec3<f32>(0.405, 0.135, 0.515); }
  if (i == 3) { return vec3<f32>(0.655, 0.175, 0.555); }
  if (i == 4) { return vec3<f32>(0.880, 0.300, 0.590); }
  if (i == 5) { return vec3<f32>(0.965, 0.530, 0.560); }
  if (i == 6) { return vec3<f32>(1.000, 0.820, 0.560); }
  return vec3<f32>(1.000, 0.992, 0.960);
}

// Cool (-) cosmic ramp (deep midnight indigo -> royal indigo -> twilight violet -> amethyst -> periwinkle -> ice white)
fn coolCosmicBand(i: i32) -> vec3<f32> {
  if (i <= 0) { return vec3<f32>(0.055, 0.074, 0.215); }
  if (i == 1) { return vec3<f32>(0.135, 0.132, 0.435); }
  if (i == 2) { return vec3<f32>(0.285, 0.180, 0.590); }
  if (i == 3) { return vec3<f32>(0.470, 0.225, 0.660); }
  if (i == 4) { return vec3<f32>(0.670, 0.315, 0.690); }
  if (i == 5) { return vec3<f32>(0.800, 0.540, 0.740); }
  if (i == 6) { return vec3<f32>(0.940, 0.840, 0.790); }
  return vec3<f32>(1.000, 0.992, 0.980);
}

@fragment
fn fs_main(in: FsOut) -> @location(0) vec4<f32> {
  let artCoord = floor(in.uv * p.artSize);
  let snappedUv = (artCoord + vec2<f32>(0.5, 0.5)) / p.artSize;

  let raw = textureSample(hdrTex, nearSampler, snappedUv);
  let soft = textureSample(bloomTex, linSampler, snappedUv);
  let crisp = textureSample(crispTex, nearSampler, snappedUv);

  let warmE = raw.r * 0.36 + soft.r * 0.88;
  let coreB = clamp((raw.g * 0.30 + soft.g * 0.92) * 0.78, 0.0, 1.0);
  let coolE = raw.b * 0.36 + soft.b * 0.88;
  let flareE = raw.a * 0.54 + soft.a * 0.76;

  let tot = warmE + coolE;
  let bayer = bayer4x4(u32(artCoord.x), u32(artCoord.y));

  // Deep midnight cosmic indigo-black (#07091a), slightly darker inside expanded system
  var col = mix(vec3<f32>(0.027, 0.035, 0.102), vec3<f32>(0.016, 0.020, 0.058), p.expandProgress);

  if (tot >= 0.052) {
    // Plush vivid magenta-orchid-violet arms (0..0.64) + radiant cream-gold core (0.64..1.0) + thinking-wave highlight!
    let tArm = (1.0 - exp(-tot * 0.76)) * 0.64;
    let tWave = min(0.24, flareE * 0.42);
    let t = clamp(tArm + coreB * 0.62 + tWave, 0.0, 1.0);

    // Clean 8-band painterly stepping (skip checkerboard dither at pure bright white core!)
    let ditherAmt = select(0.28, 0.0, t > 0.88);
    let q = clamp(floor(t * 8.0 + bayer * ditherAmt) / 8.0, 0.0, 1.0);

    let idxF = q * 7.0;
    let i0 = i32(floor(idxF));
    let i1 = min(7, i0 + 1);
    let fr = idxF - f32(i0);

    let wCol = mix(warmCosmicBand(i0), warmCosmicBand(i1), fr);
    let cCol = mix(coolCosmicBand(i0), coolCosmicBand(i1), fr);

    let warmBias = (warmE - coolE) / max(0.001, tot);
    let mw = clamp(0.60 + warmBias * 0.75 + coreB * 0.45 + tWave * 0.55, 0.0, 1.0);
    col = mix(cCol, wCol, mw);

    // Subtle warm-golden highlight lift along the causal thinking wavefront
    if (flareE > 0.04) {
      let wf = clamp(flareE * 0.45, 0.0, 0.55);
      col = mix(col, vec3<f32>(1.0, 0.90, 0.68), wf);
    }
  }

  // Composite crisp foreground pixel art (sparkles, halo stars, living gold/blue expanded neuron, pulses, reticle, black hole)
  // Note: crisp.a encodes premultiplied black-hole occlusion when > 0, while additive stars keep crisp.a == 0!
  let occl = clamp(crisp.a, 0.0, 1.0);
  col = col * (1.0 - occl);
  let crispTone = crisp.rgb / (vec3<f32>(1.0) + crisp.rgb * 0.35);
  col = clamp(col + crispTone, vec3<f32>(0.0), vec3<f32>(1.0));

  return vec4<f32>(col, 1.0);
}
`;
