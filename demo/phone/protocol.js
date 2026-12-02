// R1 phone pointer protocol, shared by the phone page, the app adapter and
// the local relay. Version-gated JSON text frames over one WebSocket each.
export const PHONE_PROTOCOL = 1;
export const RELAY_PATH = '/phone-relay';
export const CODE_DIGITS = 4;
export const CODE_TTL_MS = 120000;      // An unused code expires after 2 minutes.
export const JOIN_ATTEMPTS = 5;         // Per phone socket and per room code.
export const CHALLENGE_EVERY_MS = 400;  // Quest -> phone nonce cadence.
export const LEASE_MS = 1500;           // Receiver clock: max age of an echoed nonce.
export const HEARTBEAT_EVERY_MS = 300;  // Phone -> Quest, independent of sensor events.

// Phone -> Quest packets: { t, epoch, seq, ch, ... }.
// touch: cumulative trackpad offset since recenter, in pad short-side units,
//        right/up positive. gyro: [right, up] radians since recenter, or null.
//   state:    { touch, gyro, contact: bool }
//   down/up/cancel: { g, vg, touch, gyro }  ordered edges of one gesture g;
//             vg = the Quest view generation current when that contact began
//   recenter: { touch, gyro }           new baseline; cancels a press
//   hb:       {}                      heartbeat
export const PHONE_TYPES = new Set(['state', 'down', 'up', 'cancel', 'recenter', 'hb']);

const finite = values => Array.isArray(values) && values.every(Number.isFinite);
export function validPhonePacket(p) {
  if (!p || typeof p !== 'object' || !PHONE_TYPES.has(p.t)) return false;
  if (!Number.isInteger(p.epoch) || !Number.isInteger(p.seq) || p.seq < 1) return false;
  if (typeof p.ch !== 'string' || !p.ch) return false;
  if (p.t === 'hb') return true;
  if (!finite(p.touch) || p.touch.length !== 2) return false;
  if (p.gyro !== null && !(finite(p.gyro) && p.gyro.length === 2)) return false;
  if (['down', 'up', 'cancel'].includes(p.t) && !(Number.isInteger(p.g) && p.g > 0 && Number.isInteger(p.vg))) return false;
  if (p.t === 'state' && typeof p.contact !== 'boolean') return false;
  return true;
}
