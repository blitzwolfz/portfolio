// Orbital 3D camera framed to match the reference tilted spiral galaxy,
// with seamless continuous zoom-dive all the way into any living Neuron star system!

export class GalaxyCamera {
  constructor() {
    // Low dramatic 3/4 oblique angle + upward-right tilt matching the reference artwork!
    this.defaultYaw = -0.18;
    this.defaultPitch = 0.44; // ~25 deg elevation: sweeping elliptical spiral ribbons!
    this.defaultDist = 2.48;
    this.defaultRoll = 0.24;  // ~14 deg diagonal sweep from lower-left to upper-right

    this.yaw = this.defaultYaw;
    this.pitch = this.defaultPitch;
    this.dist = this.defaultDist;
    this.roll = this.defaultRoll;

    this.targetYaw = this.defaultYaw;
    this.targetPitch = this.defaultPitch;
    this.targetDist = this.defaultDist;
    this.targetRoll = this.defaultRoll;

    this.lookLocal = [0, 0, 0];
    this.targetLookLocal = [0, 0, 0];

    this.fov = (42 * Math.PI) / 180;
    this.near = 0.012;
    this.far = 28.0;
    this.aspect = 1.0;

    this.ndcOffsetY = 0.14;
    this.targetNdcOffsetY = 0.14;
    this.isPortrait = false;

    this.galaxyAngle = 0.0;
    this.reducedMotion = false;
    this.isFocusedSystem = false;

    this.viewMatrix = new Float32Array(16);
    this.projMatrix = new Float32Array(16);
    this.vpMatrix = new Float32Array(16);
    this.modelMatrix = new Float32Array(16);
    this.modelMatrix[5] = 1;
    this.modelMatrix[15] = 1;
    this.mvpMatrix = new Float32Array(16);
    this.invMvpMatrix = new Float32Array(16);
  }

  setViewport(width, height, isPortrait = false) {
    this.aspect = Math.max(0.25, width / Math.max(1, height));
    this.isPortrait = isPortrait;
    this.defaultDist = isPortrait ? 3.50 : 2.48;
    if (!this.isFocusedSystem) {
      this.targetNdcOffsetY = isPortrait ? 0.15 : 0.135;
    } else {
      this.targetNdcOffsetY = isPortrait ? 0.08 : 0.05;
    }
  }

  snapToDefault() {
    this.isFocusedSystem = false;
    this.yaw = this.targetYaw = this.defaultYaw;
    this.pitch = this.targetPitch = this.defaultPitch;
    this.dist = this.targetDist = this.defaultDist;
    this.roll = this.targetRoll = this.defaultRoll;
    this.lookLocal = [0, 0, 0];
    this.targetLookLocal = [0, 0, 0];
    this.ndcOffsetY = this.targetNdcOffsetY = this.isPortrait ? 0.15 : 0.135;
  }

  recenter() {
    this.isFocusedSystem = false;
    this.targetYaw = this.defaultYaw;
    this.targetPitch = this.defaultPitch;
    this.targetDist = this.defaultDist;
    this.targetRoll = this.defaultRoll;
    this.targetLookLocal = [0, 0, 0];
    this.targetNdcOffsetY = this.isPortrait ? 0.15 : 0.135;
  }

  focusSystem(centerLocal) {
    this.isFocusedSystem = true;
    this.targetLookLocal = [centerLocal[0], centerLocal[1], centerLocal[2]];

    const ca = Math.cos(this.galaxyAngle);
    const sa = Math.sin(this.galaxyAngle);
    const wx = centerLocal[0] * ca + centerLocal[2] * sa;
    const wz = -centerLocal[0] * sa + centerLocal[2] * ca;

    const outYaw = Math.atan2(wx, wz);
    const desiredYaw = outYaw + 0.34;
    const delta = Math.atan2(Math.sin(desiredYaw - this.yaw), Math.cos(desiredYaw - this.yaw));

    this.targetYaw = this.yaw + delta;
    this.targetPitch = 0.28;
    this.targetDist = this.isPortrait ? 0.50 : 0.39;
    this.targetRoll = -0.20; // tilted diagonal background galaxy behind the orbiting neuron!
    this.targetNdcOffsetY = this.isPortrait ? 0.08 : 0.05;
  }

  orbitBy(dYaw, dPitch) {
    this.targetYaw += dYaw;
    this.targetPitch = clamp(this.targetPitch + dPitch, -1.48, 1.48);
  }

  zoomBy(factor) {
    const minD = this.isFocusedSystem ? 0.14 : 0.34;
    const maxD = this.isFocusedSystem ? 1.15 : 6.2;
    this.targetDist = clamp(this.targetDist * factor, minD, maxD);
  }

  update(dt, paused) {
    const clampedDt = Math.min(0.05, Math.max(0.001, dt));
    const rate = this.reducedMotion ? 16.0 : 7.8;
    const damp = 1.0 - Math.exp(-rate * clampedDt);

    this.yaw += (this.targetYaw - this.yaw) * damp;
    this.pitch += (this.targetPitch - this.pitch) * damp;
    this.dist += (this.targetDist - this.dist) * damp;
    this.roll += (this.targetRoll - this.roll) * damp;
    this.ndcOffsetY += (this.targetNdcOffsetY - this.ndcOffsetY) * damp;

    this.lookLocal[0] += (this.targetLookLocal[0] - this.lookLocal[0]) * damp;
    this.lookLocal[1] += (this.targetLookLocal[1] - this.lookLocal[1]) * damp;
    this.lookLocal[2] += (this.targetLookLocal[2] - this.lookLocal[2]) * damp;

    if (!paused) {
      const baseSpin = this.reducedMotion ? 0.010 : 0.036;
      const spin = this.isFocusedSystem ? baseSpin * 0.14 : baseSpin;
      this.galaxyAngle += spin * clampedDt;
    }

    this._computeMatrices();
  }

  _computeMatrices() {
    const ca = Math.cos(this.galaxyAngle);
    const sa = Math.sin(this.galaxyAngle);
    const tx = this.lookLocal[0] * ca + this.lookLocal[2] * sa;
    const ty = this.lookLocal[1];
    const tz = -this.lookLocal[0] * sa + this.lookLocal[2] * ca;

    const cp = Math.cos(this.pitch);
    const sp = Math.sin(this.pitch);
    const cy = Math.cos(this.yaw);
    const sy = Math.sin(this.yaw);

    const ex = tx + this.dist * cp * sy;
    const ey = ty + this.dist * sp;
    const ez = tz + this.dist * cp * cy;

    const cr = Math.cos(this.roll);
    const sr = Math.sin(this.roll);
    const ux = sr * cy;
    const uy = cr;
    const uz = -sr * sy;

    lookAt(this.viewMatrix, ex, ey, ez, tx, ty, tz, ux, uy, uz);
    perspectiveZO(this.projMatrix, this.fov, this.aspect, this.near, this.far, this.ndcOffsetY);
    mat4Mul(this.vpMatrix, this.projMatrix, this.viewMatrix);

    const model = this.modelMatrix;
    model[0] = ca; model[2] = -sa;
    model[8] = sa; model[10] = ca;
    mat4Mul(this.mvpMatrix, this.vpMatrix, model);
    mat4Invert(this.invMvpMatrix, this.mvpMatrix);
  }

  screenToLocalRay(sx, sy, viewW, viewH) {
    const ndcX = (sx / viewW) * 2.0 - 1.0;
    const ndcY = 1.0 - (sy / viewH) * 2.0;

    const pNear = transformPoint4(this.invMvpMatrix, ndcX, ndcY, 0.0);
    const pFar = transformPoint4(this.invMvpMatrix, ndcX, ndcY, 1.0);

    let dx = pFar[0] - pNear[0];
    let dy = pFar[1] - pNear[1];
    let dz = pFar[2] - pNear[2];
    const len = Math.hypot(dx, dy, dz) || 1.0;
    dx /= len; dy /= len; dz /= len;

    return { origin: pNear, dir: [dx, dy, dz] };
  }

  screenToDiskPoint(sx, sy, viewW, viewH, maxR = 1.12) {
    const { origin, dir } = this.screenToLocalRay(sx, sy, viewW, viewH);
    const planeY = this.isFocusedSystem ? this.lookLocal[1] : 0.0;
    let hitX, hitY, hitZ;
    if (Math.abs(dir[1]) > 0.06) {
      const t = (planeY - origin[1]) / dir[1];
      if (t > 0.02 && t < 18.0) {
        hitX = origin[0] + dir[0] * t;
        hitY = planeY;
        hitZ = origin[2] + dir[2] * t;
      }
    }
    if (hitX === undefined) {
      const lx = this.lookLocal[0] - origin[0];
      const ly = this.lookLocal[1] - origin[1];
      const lz = this.lookLocal[2] - origin[2];
      const t = Math.max(0.15, lx * dir[0] + ly * dir[1] + lz * dir[2]);
      hitX = origin[0] + dir[0] * t;
      hitY = clamp(origin[1] + dir[1] * t, -0.1, 0.1);
      hitZ = origin[2] + dir[2] * t;
    }
    const r = Math.hypot(hitX, hitZ);
    if (r > maxR) {
      const s = maxR / r;
      hitX *= s;
      hitZ *= s;
    }
    return [hitX, hitY, hitZ];
  }

  projectLocal(x, y, z, viewW, viewH) {
    const m = this.mvpMatrix;
    const cx = m[0] * x + m[4] * y + m[8] * z + m[12];
    const cy = m[1] * x + m[5] * y + m[9] * z + m[13];
    const cz = m[2] * x + m[6] * y + m[10] * z + m[14];
    const cw = m[3] * x + m[7] * y + m[11] * z + m[15];
    if (cw <= 0.01) return { x: -9999, y: -9999, visible: false, depth: 1 };
    const invW = 1.0 / cw;
    const ndcX = cx * invW;
    const ndcY = cy * invW;
    const ndcZ = cz * invW;
    return {
      x: (ndcX + 1.0) * 0.5 * viewW,
      y: (1.0 - ndcY) * 0.5 * viewH,
      visible: ndcZ >= 0 && ndcZ <= 1 && ndcX >= -1.15 && ndcX <= 1.15 && ndcY >= -1.15 && ndcY <= 1.15,
      depth: cw,
    };
  }
}

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

function perspectiveZO(out, fovy, aspect, near, far, ndcOffsetY = 0) {
  const f = 1.0 / Math.tan(fovy * 0.5);
  const nf = 1.0 / (near - far);
  out.fill(0);
  out[0] = f / aspect;
  out[5] = f;
  out[9] = -ndcOffsetY;
  out[10] = far * nf;
  out[11] = -1;
  out[14] = far * near * nf;
}

function lookAt(out, ex, ey, ez, tx, ty, tz, ux, uy, uz) {
  let zx = ex - tx, zy = ey - ty, zz = ez - tz;
  const zLen = Math.hypot(zx, zy, zz) || 1;
  zx /= zLen; zy /= zLen; zz /= zLen;

  let xx = uy * zz - uz * zy;
  let xy = uz * zx - ux * zz;
  let xz = ux * zy - uy * zx;
  const xLen = Math.hypot(xx, xy, xz) || 1;
  xx /= xLen; xy /= xLen; xz /= xLen;

  const yx = zy * xz - zz * xy;
  const yy = zz * xx - zx * xz;
  const yz = zx * xy - zy * xx;

  out[0] = xx; out[1] = yx; out[2] = zx; out[3] = 0;
  out[4] = xy; out[5] = yy; out[6] = zy; out[7] = 0;
  out[8] = xz; out[9] = yz; out[10] = zz; out[11] = 0;
  out[12] = -(xx * ex + xy * ey + xz * ez);
  out[13] = -(yx * ex + yy * ey + yz * ez);
  out[14] = -(zx * ex + zy * ey + zz * ez);
  out[15] = 1;
}

function mat4Mul(out, a, b) {
  for (let c = 0; c < 4; c++) {
    const b0 = b[c * 4 + 0], b1 = b[c * 4 + 1], b2 = b[c * 4 + 2], b3 = b[c * 4 + 3];
    out[c * 4 + 0] = a[0] * b0 + a[4] * b1 + a[8] * b2 + a[12] * b3;
    out[c * 4 + 1] = a[1] * b0 + a[5] * b1 + a[9] * b2 + a[13] * b3;
    out[c * 4 + 2] = a[2] * b0 + a[6] * b1 + a[10] * b2 + a[14] * b3;
    out[c * 4 + 3] = a[3] * b0 + a[7] * b1 + a[11] * b2 + a[15] * b3;
  }
}

function mat4Invert(out, m) {
  const a00 = m[0], a01 = m[1], a02 = m[2], a03 = m[3];
  const a10 = m[4], a11 = m[5], a12 = m[6], a13 = m[7];
  const a20 = m[8], a21 = m[9], a22 = m[10], a23 = m[11];
  const a30 = m[12], a31 = m[13], a32 = m[14], a33 = m[15];

  const b00 = a00 * a11 - a01 * a10;
  const b01 = a00 * a12 - a02 * a10;
  const b02 = a00 * a13 - a03 * a10;
  const b03 = a01 * a12 - a02 * a11;
  const b04 = a01 * a13 - a03 * a11;
  const b05 = a02 * a13 - a03 * a12;
  const b06 = a20 * a31 - a21 * a30;
  const b07 = a20 * a32 - a22 * a30;
  const b08 = a20 * a33 - a23 * a30;
  const b09 = a21 * a32 - a22 * a31;
  const b10 = a21 * a33 - a23 * a31;
  const b11 = a22 * a33 - a23 * a32;

  let det = b00 * b11 - b01 * b10 + b02 * b09 + b03 * b08 - b04 * b07 + b05 * b06;
  if (!det) return;
  det = 1.0 / det;

  out[0] = (a11 * b11 - a12 * b10 + a13 * b09) * det;
  out[1] = (a02 * b10 - a01 * b11 - a03 * b09) * det;
  out[2] = (a31 * b05 - a32 * b04 + a33 * b03) * det;
  out[3] = (a22 * b04 - a21 * b05 - a23 * b03) * det;
  out[4] = (a12 * b08 - a10 * b11 - a13 * b07) * det;
  out[5] = (a00 * b11 - a02 * b08 + a03 * b07) * det;
  out[6] = (a32 * b02 - a30 * b05 - a33 * b01) * det;
  out[7] = (a20 * b05 - a22 * b02 + a23 * b01) * det;
  out[8] = (a10 * b10 - a11 * b08 + a13 * b06) * det;
  out[9] = (a01 * b08 - a00 * b10 - a03 * b06) * det;
  out[10] = (a30 * b04 - a31 * b02 + a33 * b00) * det;
  out[11] = (a21 * b02 - a20 * b04 - a23 * b00) * det;
  out[12] = (a11 * b07 - a10 * b09 - a12 * b06) * det;
  out[13] = (a00 * b09 - a01 * b07 + a02 * b06) * det;
  out[14] = (a31 * b01 - a30 * b03 - a32 * b00) * det;
  out[15] = (a20 * b03 - a21 * b01 + a22 * b00) * det;
}

function transformPoint4(m, x, y, z) {
  const ox = m[0] * x + m[4] * y + m[8] * z + m[12];
  const oy = m[1] * x + m[5] * y + m[9] * z + m[13];
  const oz = m[2] * x + m[6] * y + m[10] * z + m[14];
  const ow = m[3] * x + m[7] * y + m[11] * z + m[15] || 1.0;
  return [ox / ow, oy / ow, oz / ow];
}
