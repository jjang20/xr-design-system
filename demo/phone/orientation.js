// deviceorientation -> unit quaternion in the browser's earth-like frame
// (X east, Y north, Z up). Intrinsic Z-X'-Y'' with alpha, beta, gamma
// (W3C DeviceOrientation, device frame: +X right, +Y top, +Z out of screen).
const rad = Math.PI / 180;

export function quaternionFromOrientation(alpha, beta, gamma) {
  if (![alpha, beta, gamma].every(Number.isFinite)) return null;
  const _z = alpha * rad / 2, _x = beta * rad / 2, _y = gamma * rad / 2;
  const cX = Math.cos(_x), cY = Math.cos(_y), cZ = Math.cos(_z), sX = Math.sin(_x), sY = Math.sin(_y), sZ = Math.sin(_z);
  // q = qz(alpha) * qx(beta) * qy(gamma)
  const w = cX * cY * cZ - sX * sY * sZ;
  const x = sX * cY * cZ - cX * sY * sZ;
  const y = cX * sY * cZ + sX * cY * sZ;
  const z = cX * cY * sZ + sX * sY * cZ;
  const n = Math.hypot(x, y, z, w);
  return [x / n, y / n, z / n, w / n];
}

function rotate([x, y, z, w], [vx, vy, vz]) {
  const tx = 2 * (y * vz - z * vy), ty = 2 * (z * vx - x * vz), tz = 2 * (x * vy - y * vx);
  return [vx + w * tx + (y * tz - z * ty), vy + w * ty + (z * tx - x * tz), vz + w * tz + (x * ty - y * tx)];
}

// The phone's pointing axis in the device frame. Held like a remote (screen
// up, top edge forward), it is the edge that is "up" on screen: device +Y
// turned by the screen angle (90 deg: +X). Held upright (screen facing the
// user), it is the back (-Z). Chosen at recenter and kept until the next one.
export function pointingAxis(q, screenAngle = 0) {
  const a = screenAngle * rad;
  const upright = Math.abs(rotate(q, [0, 0, 1])[2]) < Math.SQRT1_2; // screen normal far from vertical
  return upright ? [0, 0, -1] : [Math.sin(a), Math.cos(a), 0];
}

// Heading (right positive) and elevation (up positive) of the pointing axis.
export function aimAngles(q, axis) {
  const [x, y, z] = rotate(q, axis);
  return { yaw: Math.atan2(x, y), pitch: Math.asin(Math.max(-1, Math.min(1, z / Math.hypot(x, y, z)))) };
}

export const wrapAngle = a => Math.atan2(Math.sin(a), Math.cos(a)); // 359 deg -> 0 deg is a small step

// Gyro aim relative to a recenter baseline, in radians: [right, up].
export class GyroAim {
  constructor() { this.base = null; this.axis = null; this.last = null; }
  sample(q, screenAngle = 0) {
    if (!q) return null;
    this.last = { q, screenAngle };
    if (!this.base) this.recenter();
    const now = aimAngles(q, this.axis);
    return [wrapAngle(now.yaw - this.base.yaw), now.pitch - this.base.pitch];
  }
  recenter() {
    if (!this.last) { this.base = null; return; }
    this.axis = pointingAxis(this.last.q, this.last.screenAngle);
    this.base = aimAngles(this.last.q, this.axis);
  }
  reset() { this.base = null; this.axis = null; this.last = null; }
}
