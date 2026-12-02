// R1 two-browser check: a "Quest" page and a "phone" page in separate,
// isolated browser contexts pair through the real local relay socket on the
// served app, then the phone's trackpad drag + tap opens one Catalog row.
// Desktop Chrome with the app's explicit synthetic immersive pose; no WebXR,
// no headset, no phone sensor. Results and screenshots go to APP_OUTPUT.
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium } from 'playwright-core';
const url = process.env.APP_URL ?? 'https://127.0.0.1:5210/app/';
const out = resolve(process.env.APP_OUTPUT ?? 'coordination/docs/validation/room-planner-phone-2026-11-29/two-browser'); mkdirSync(out, { recursive: true });
const report = { url, checks: [], errors: [], limits: ['Desktop Chrome contexts; synthetic immersive pose on the app page; pointer events from a mouse on the phone page; no WebXR session, Quest, phone, sensor or LAN/mDNS/certificate trust.'] };
const browser = await chromium.launch({ executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' });
try {
  const quest = await (await browser.newContext({ viewport: { width: 1440, height: 1000 }, ignoreHTTPSErrors: true })).newPage();
  const phoneContext = await browser.newContext({ viewport: { width: 390, height: 844 }, ignoreHTTPSErrors: true, isMobile: true, hasTouch: true });
  const phone = await phoneContext.newPage(), intruder = await (await browser.newContext({ viewport: { width: 390, height: 844 }, ignoreHTTPSErrors: true })).newPage();
  for (const [name, page] of [['quest', quest], ['phone', phone], ['intruder', intruder]]) {
    page.on('pageerror', e => report.errors.push(`${name}: ${e.message}`));
    page.on('console', m => { if (m.type() === 'error') report.errors.push(`${name}: ${m.text()}`); });
  }
  const frame = p => p.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
  await quest.goto(url); await quest.waitForFunction(() => window.roomApp);
  await quest.screenshot({ path: `${out}/quest-header.png`, clip: { x: 0, y: 0, width: 1440, height: 90 } });
  await quest.click('#phone'); // pairing starts from the 2D page, before XR
  await quest.evaluate(() => { const a = window.roomApp; a.session.setImmersive(true, a.camera); document.body.classList.add('xr-active'); });
  await quest.waitForFunction(() => window.roomApp.session.phone.status.state === 'code');
  const code = await quest.evaluate(() => window.roomApp.session.phone.status.code);
  assert.match(code, /^\d{4}$/); assert.match(await quest.textContent('#log'), new RegExp(`Phone code ${code}`));
  await phone.goto(new URL('/phone/', url).href); await phone.fill('#code', code); await phone.click('#connect');
  await phone.waitForFunction(() => window.phonePointer.client.paired && window.phonePointer.client.nonce);
  await quest.waitForFunction(() => window.roomApp.session.phone.status.state === 'paired' && !window.roomApp.session.phone.blocked);
  report.checks.push(`paired by one-time code ${code} through ${new URL('/phone-relay', url).href}`);
  // The same code is spent: an isolated third context cannot join it.
  await intruder.goto(new URL('/phone/', url).href); await intruder.fill('#code', code); await intruder.click('#connect');
  await intruder.waitForFunction(() => /not found|already used/i.test(document.querySelector('#status').textContent));
  report.checks.push('reused code refused in a separate context');
  await phone.screenshot({ path: `${out}/phone-connected.png` });
  // Aim: the touch offset that turns the base ray toward the Chairs row.
  const target = await quest.evaluate(() => {
    const a = window.roomApp, p = a.session.phone, row = a.session.view.catalog.levels.at(-1).rows[1];
    a.scene.updateMatrixWorld(true);
    const world = row.localToWorld(row.position.clone().set(0, 0, row.t ?? 0)), eye = a.camera.getWorldPosition(world.clone());
    const d = world.sub(eye).normalize();
    const yaw = Math.atan2(-d.x, -d.z), pitch = Math.asin(d.y);
    return { right: p.base.yaw - yaw, up: pitch - p.base.pitch, gain: 0.8, zero: p.zero.touch };
  });
  const pad = await phone.locator('#pad').boundingBox(), unit = Math.min(pad.width, pad.height);
  const dx = target.right / target.gain * unit, dy = -target.up / target.gain * unit;
  const start = { x: pad.x + pad.width / 2 - dx / 2, y: pad.y + pad.height / 2 - dy / 2 };
  await phone.mouse.move(start.x, start.y); await phone.mouse.down();
  for (let i = 1; i <= 12; i++) { await phone.mouse.move(start.x + dx * i / 12, start.y + dy * i / 12); await frame(quest); }
  await phone.mouse.up(); await frame(quest); await frame(quest);
  const hover = await quest.evaluate(() => { const a = window.roomApp, p = a.session.phone, h = p.hit(p.rayFor(a.camera, p.aim)); return { label: h?.item?.label?.text, isRow: h?.item === a.session.view.catalog.levels.at(-1).rows[1], path: a.session.view.catalog.levels.map(l => l.item.label) }; });
  assert.equal(hover.isRow, true, JSON.stringify(hover)); assert.deepEqual(hover.path, ['Catalog'], 'a drag alone opens nothing');
  await quest.screenshot({ path: `${out}/quest-cursor-on-row.png` });
  report.checks.push('trackpad drag moved the Quest cursor onto the Chairs row; no transition');
  await phone.mouse.move(pad.x + 40, pad.y + 40); await phone.mouse.down(); await phone.mouse.up();
  await quest.waitForFunction(() => window.roomApp.session.view.catalog.levels.at(-1).item.label === 'Chairs', null, { timeout: 5000 });
  for (let i = 0; i < 30; i++) await frame(quest);
  const after = await quest.evaluate(() => ({ path: window.roomApp.session.view.catalog.levels.map(l => l.item.label), counts: window.roomApp.session.phone.counts }));
  assert.equal(after.counts.taps, 1); assert.equal(after.path.at(-1), 'Chairs');
  await quest.screenshot({ path: `${out}/quest-after-tap.png` });
  report.checks.push({ tap: 'one tap opened Chairs exactly once', path: after.path, counts: after.counts });
  // Phone page closes: the Quest gets a new code, no selection.
  await phone.close();
  await quest.waitForFunction(() => window.roomApp.session.phone.status.state === 'code' && window.roomApp.session.phone.status.code);
  report.checks.push('phone page closed -> Quest cancels and offers a new code');
  assert.deepEqual(report.errors, []); report.pass = true;
} catch (error) { report.failure = error.stack; process.exitCode = 1; }
finally { await browser.close(); writeFileSync(`${out}/results.json`, JSON.stringify(report, null, 2) + '\n'); console.log(JSON.stringify(report, null, 2)); }
