// R1 · local phone-pointer relay on the app's own HTTPS server (Vite dev or
// preview). One upgrade path pairs one Quest page with one phone through a
// short one-time code. No external service; rooms live in this process only.
import { createHash, randomInt, randomUUID } from 'node:crypto';
import { PHONE_PROTOCOL, RELAY_PATH, CODE_DIGITS, CODE_TTL_MS, JOIN_ATTEMPTS, validPhonePacket } from '../demo/phone/protocol.js';

const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const MAX_FRAME = 16 * 1024;

// Minimal RFC 6455 server side: text, ping/pong, close. Client frames are masked.
function accept(req, socket, head) {
  const key = req.headers['sec-websocket-key'];
  if (req.headers.upgrade?.toLowerCase() !== 'websocket' || !key) return null;
  const digest = createHash('sha1').update(key + GUID).digest('base64');
  socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${digest}\r\n\r\n`);
  socket.setNoDelay?.(true);
  const peer = { socket, open: true, onmessage: null, onclose: null };
  let buffer = head?.length ? Buffer.from(head) : Buffer.alloc(0);
  const frame = (opcode, payload = Buffer.alloc(0)) => {
    const n = payload.length, header = n < 126 ? Buffer.from([0x80 | opcode, n])
      : n < 65536 ? Buffer.from([0x80 | opcode, 126, n >> 8, n & 255]) : null;
    if (!header || !peer.open) return;
    socket.write(Buffer.concat([header, payload]));
  };
  peer.send = text => frame(1, Buffer.from(text));
  peer.close = (code = 1000, reason = '') => {
    if (!peer.open) return;
    const body = Buffer.alloc(2 + Buffer.byteLength(reason)); body.writeUInt16BE(code); body.write(reason, 2);
    frame(8, body); peer.open = false; socket.end(); peer.onclose?.(code, reason);
  };
  const drop = () => { if (!peer.open) return; peer.open = false; socket.destroy(); peer.onclose?.(1006, ''); };
  socket.on('data', chunk => {
    buffer = Buffer.concat([buffer, chunk]);
    while (buffer.length >= 2) {
      const fin = buffer[0] & 0x80, opcode = buffer[0] & 0x0f, masked = buffer[1] & 0x80;
      let len = buffer[1] & 0x7f, at = 2;
      if (len === 126) { if (buffer.length < 4) return; len = buffer.readUInt16BE(2); at = 4; }
      else if (len === 127) { drop(); return; }
      if (!masked || !fin || len > MAX_FRAME) { peer.close(1002, 'protocol'); return; }
      if (buffer.length < at + 4 + len) return;
      const mask = buffer.subarray(at, at + 4), data = Buffer.from(buffer.subarray(at + 4, at + 4 + len));
      for (let i = 0; i < data.length; i++) data[i] ^= mask[i & 3];
      buffer = buffer.subarray(at + 4 + len);
      if (opcode === 1) peer.onmessage?.(data.toString('utf8'));
      else if (opcode === 8) { peer.close(); return; }
      else if (opcode === 9) frame(10, data);
      else if (opcode !== 10) { peer.close(1003, 'unsupported'); return; }
    }
  });
  socket.on('error', drop); socket.on('close', drop);
  return peer;
}

const json = (peer, message) => peer?.open && peer.send(JSON.stringify(message));
const sameOrigin = req => {
  const origin = req.headers.origin;
  if (!origin) return false; // browsers always send Origin on WebSocket upgrades
  try { return new URL(origin).host === req.headers.host; } catch { return false; }
};

export function createPhoneRelay({ now = () => Date.now(), random = max => randomInt(max), ttl = CODE_TTL_MS } = {}) {
  const rooms = new Map();   // code -> room (only while the code is unused)
  const live = new Set();    // every room with an open Quest
  const newCode = room => {
    if (room.code) rooms.delete(room.code);
    let code;
    do { code = String(random(10 ** CODE_DIGITS)).padStart(CODE_DIGITS, '0'); } while (rooms.has(code));
    Object.assign(room, { code, expires: now() + ttl, attempts: 0 });
    rooms.set(code, room);
    json(room.quest, { t: 'room', v: PHONE_PROTOCOL, code, expiresIn: ttl, epoch: room.epoch });
  };
  const closeRoom = room => {
    if (room.code) rooms.delete(room.code);
    room.code = null; live.delete(room);
    json(room.phone, { t: 'ended' }); room.phone?.close(1000, 'room ended'); room.phone = null;
  };
  const expired = room => room.code && now() >= room.expires;

  function quest(peer) {
    const room = { id: randomUUID(), quest: peer, phone: null, epoch: 0, code: null };
    live.add(room); newCode(room);
    peer.onmessage = text => {
      let m; try { m = JSON.parse(text); } catch { return; }
      if (m.t === 'newcode') newCode(room);
      else if (m.t === 'ch' && room.phone && typeof m.n === 'string') json(room.phone, { t: 'ch', n: m.n, vg: Number.isInteger(m.vg) ? m.vg : 0, epoch: room.epoch });
      else if (m.t === 'unpair') { json(room.phone, { t: 'ended' }); room.phone?.close(1000, 'unpaired'); room.phone = null; }
    };
    peer.onclose = () => closeRoom(room);
  }

  function phone(peer) {
    let room = null, epoch = 0, attempts = 0;
    peer.onmessage = text => {
      let m; try { m = JSON.parse(text); } catch { return; }
      if (!room) {
        if (m.t !== 'join' || m.v !== PHONE_PROTOCOL) { json(peer, { t: 'error', error: 'BadJoin' }); return; }
        if (++attempts > JOIN_ATTEMPTS) { json(peer, { t: 'error', error: 'TooManyAttempts' }); peer.close(1008, 'attempts'); return; }
        const target = rooms.get(String(m.code ?? ''));
        if (!target) { json(peer, { t: 'error', error: 'UnknownCode', left: JOIN_ATTEMPTS - attempts }); return; }
        if (++target.attempts > JOIN_ATTEMPTS) { rooms.delete(target.code); target.code = null; json(peer, { t: 'error', error: 'UnknownCode' }); return; }
        if (expired(target)) { rooms.delete(target.code); target.code = null; json(peer, { t: 'error', error: 'ExpiredCode' }); return; }
        // One-time: the code is consumed; one phone sends per room. A new
        // phone (or a reconnect with a fresh code) replaces the old socket.
        rooms.delete(target.code); target.code = null;
        if (target.phone) { json(target.phone, { t: 'ended', reason: 'replaced' }); target.phone.close(1000, 'replaced'); }
        room = target; room.phone = peer; epoch = ++room.epoch;
        json(peer, { t: 'paired', epoch }); json(room.quest, { t: 'paired', epoch });
        return;
      }
      if (room.phone !== peer || !live.has(room)) return;
      if (!validPhonePacket(m) || m.epoch !== epoch) return; // relay stamps nothing; it only filters
      json(room.quest, m);
    };
    peer.onclose = () => {
      if (room && room.phone === peer) { room.phone = null; json(room.quest, { t: 'phone-closed', epoch }); }
    };
  }

  return {
    rooms, live,
    handleUpgrade(req, socket, head) {
      const url = new URL(req.url, 'http://relay');
      if (url.pathname !== RELAY_PATH) return false;
      const role = url.searchParams.get('role');
      if (!sameOrigin(req) || Number(url.searchParams.get('v')) !== PHONE_PROTOCOL || !['quest', 'phone'].includes(role)) {
        socket.end('HTTP/1.1 403 Forbidden\r\n\r\n'); return true;
      }
      const peer = accept(req, socket, head);
      if (!peer) { socket.end('HTTP/1.1 400 Bad Request\r\n\r\n'); return true; }
      (role === 'quest' ? quest : phone)(peer);
      return true;
    },
    close() { for (const room of [...live]) { room.quest?.close(1001, 'server'); closeRoom(room); } },
  };
}

// Vite plugin: attaches the relay to the dev and preview HTTP(S) servers.
// Vite's own HMR socket keeps its path/protocol; other upgrades pass through.
export function phoneRelayPlugin() {
  const attach = server => {
    const relay = createPhoneRelay();
    server.httpServer?.on('upgrade', (req, socket, head) => {
      if (new URL(req.url, 'http://relay').pathname === RELAY_PATH) relay.handleUpgrade(req, socket, head);
    });
    server.httpServer?.on('close', () => relay.close());
  };
  return { name: 'contour-phone-relay', configureServer: attach, configurePreviewServer: attach };
}
