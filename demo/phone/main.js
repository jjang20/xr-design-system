import { PhoneClient } from './client.js';
import { PHONE_PROTOCOL, RELAY_PATH, HEARTBEAT_EVERY_MS } from './protocol.js';

const $ = id => document.getElementById(id);
let socket = null;
const status = text => { $('status').textContent = text; };
const client = new PhoneClient({
  send: message => { if (socket?.readyState === 1) socket.send(JSON.stringify(message)); },
  onStatus: s => {
    const on = s.state === 'paired';
    $('join').classList.toggle('connected', on);
    for (const id of ['gyro', 'recenter']) $(id).disabled = !on;
    $('pad').setAttribute('aria-disabled', String(!on));
    status(on ? 'Connected. Drag to aim, tap to select.'
      : s.state === 'error' ? ({ UnknownCode: 'Code not found or already used.', ExpiredCode: 'Code expired. Ask the headset for a new one.', TooManyAttempts: 'Too many attempts. Reload to try again.' }[s.error] ?? `Could not connect (${s.error}).`) + (s.left ? ` ${s.left} tries left.` : '')
      : s.state === 'ended' ? (s.reason === 'replaced' ? 'Another phone connected.' : 'Disconnected. Enter a new code.') : $('status').textContent);
  },
});

$('join').addEventListener('submit', event => {
  event.preventDefault();
  const code = $('code').value.trim();
  if (!/^\d{4}$/.test(code)) { status('Enter the 4-digit code.'); return; }
  socket?.close();
  status('Connecting…');
  const ws = socket = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}${RELAY_PATH}?role=phone&v=${PHONE_PROTOCOL}`);
  ws.onopen = () => client.join(code);
  ws.onmessage = e => { try { client.message(JSON.parse(e.data)); } catch { /* ignore malformed */ } };
  ws.onclose = () => { if (ws === socket) { socket = null; client.paired = false; client.onStatus({ state: 'ended' }); } };
});
setInterval(() => client.heartbeat(), HEARTBEAT_EVERY_MS); // independent of sensor events

// Trackpad: one primary pointer, captured; a second finger or cancel voids a tap.
const pad = $('pad');
const sizePad = () => { const r = pad.getBoundingClientRect(); client.setPad(r.width, r.height); };
sizePad(); addEventListener('resize', sizePad);
pad.addEventListener('pointerdown', e => {
  if (!client.paired) return;
  if (e.isPrimary) pad.setPointerCapture(e.pointerId);
  client.pointerDown(e.pointerId, e.clientX, e.clientY); pad.classList.add('contact');
});
pad.addEventListener('pointermove', e => client.pointerMove(e.pointerId, e.clientX, e.clientY));
pad.addEventListener('pointerup', e => { client.pointerUp(e.pointerId, e.clientX, e.clientY); pad.classList.remove('contact'); });
for (const type of ['pointercancel', 'lostpointercapture']) pad.addEventListener(type, e => { client.pointerCancel(e.pointerId); pad.classList.remove('contact'); });

// Rotation: permission requested inside this tap, before any network wait.
let listening = false;
const onOrientation = e => {
  const ok = client.orientation(e.alpha, e.beta, e.gamma, screen.orientation?.angle ?? window.orientation ?? 0);
  $('sensor').textContent = ok ? `Rotation: ${client.samples} samples${client.needRecenter ? ' · press Recenter' : ''}.` : 'Rotation: sensor gave no values; touch only.';
};
$('gyro').addEventListener('click', async () => {
  if (client.gyroOn) { client.setGyro(false); $('gyro').textContent = 'Use rotation'; $('gyro').setAttribute('aria-pressed', 'false'); return; }
  let result = 'no-request-api';
  const ask = globalThis.DeviceOrientationEvent?.requestPermission;
  try { if (typeof ask === 'function') result = await ask.call(DeviceOrientationEvent); }
  catch (error) { result = `error:${error.name}`; }
  if (result !== 'granted' && result !== 'no-request-api') { $('sensor').textContent = `Rotation: permission ${result}. Touch still works.`; return; }
  if (!listening) { addEventListener('deviceorientation', onOrientation); listening = true; }
  const before = client.samples;
  client.setGyro(true);
  $('gyro').textContent = 'Rotation on'; $('gyro').setAttribute('aria-pressed', 'true');
  $('sensor').textContent = `Rotation: permission ${result}; move the phone to confirm samples.`;
  setTimeout(() => { if (client.samples === before && client.gyroOn) $('sensor').textContent = 'Rotation: no samples yet. Touch still works.'; }, 2500);
});
$('recenter').addEventListener('click', () => { client.recenter(); $('sensor').textContent = client.gyroOn ? 'Rotation: recentered.' : 'Recentered.'; });
document.addEventListener('visibilitychange', () => { if (document.hidden) client.suspend(); else client.state(false); });
screen.orientation?.addEventListener?.('change', () => { client.suspend(); $('sensor').textContent = 'Screen rotated: press Recenter.'; });
window.phonePointer = { client }; // inspection handle for finite verification
