import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium } from 'playwright-core';
const out = resolve(process.env.APP_OUTPUT ?? 'coordination/docs/validation/room-planner-app-2026-11-26/browser');
const url = process.env.APP_URL ?? 'http://127.0.0.1:5211/app/'; mkdirSync(out, { recursive: true });
const report = { url, checks: [], errors: [], limits: ['Desktop Chromium; spatial bar browser rendering uses an explicit synthetic immersive pose, not a WebXR session or physical headset.'] };
const browser = await chromium.launch({ executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' });
try {
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, ignoreHTTPSErrors: true });
  const page = await context.newPage();
  page.on('pageerror', e => report.errors.push(e.message));
  page.on('console', m => { if (m.type() === 'error') report.errors.push(m.text()); });
  page.on('response', r => { if (r.status() >= 400) report.errors.push(`${r.status()} ${r.url()}`); });
  await page.goto(url); await page.waitForFunction(() => window.roomApp);
  const frame = () => page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
  const settle = async () => { await page.waitForFunction(() => { let ready = true; window.roomApp.scene.traverse(o => { if (typeof o.sync === 'function' && typeof o.text === 'string' && o.visible) ready &&= o.textRenderInfo?.parameters.text === o.text; }); return ready; }); await frame(); };
  const state = () => page.evaluate(() => { const a = window.roomApp.session, v = a.view; return { mode: a.mode, notice: v.notice, value: v.slider.value, path: v.catalog.levels.map(l => l.item.label), drawer: !!v.dock.opened, immersive: a.immersive }; });
  const point = (what, i = 0) => page.evaluate(({ what, i }) => { const a = window.roomApp, v = a.session.view; let o, p;
    if (what === 'tool') o = v.toolbar.buttons[i]; if (what === 'row') o = v.catalog.levels.at(-1).rows[i];
    if (what === 'lamp') o = v.slider.thumb ?? v.slider.knob;
    if (what === 'apps') o = v.dock.appsButton; if (what === 'close') o = v.dock.closeButton; if (what === 'dock') { o = v.dock.icons[i]; p = o.centre; }
    if (what === 'mode') o = a.session.bar.buttons[i]; return a.screenOf(o, p);
  }, { what, i });
  const click = async p => { await page.mouse.move(p.x, p.y); await frame(); await page.mouse.down(); await frame(); await page.mouse.up(); await settle(); };
  const mode = async name => { await page.click(`#${name}`); await page.waitForFunction(name => window.roomApp.session.mode === name, name); await settle(); assert.equal(new URL(page.url()).pathname, '/app/'); };
  await settle(); assert.equal(await page.title(), 'Contour · Room planner');
  for (const name of ['flat', 'contour', 'flat', 'contour']) {
    await mode(name); assert.equal((await state()).value, .4); assert.equal((await state()).notice, '');
    await page.screenshot({ path: `${out}/${name}.png` });
    await click(await point('tool')); assert.equal((await state()).notice, 'Place');
    const p = await point('lamp'); await page.mouse.move(p.x, p.y); await frame(); await page.mouse.down(); await frame();
    await page.mouse.move(p.x + (name === 'flat' ? 65 : 0), p.y - (name === 'contour' ? 40 : 0), { steps: 10 }); await frame(); await page.mouse.up(); await settle();
    assert.notEqual((await state()).value, .4);
    await page.click('#reset'); await settle(); assert.equal((await state()).value, .4); assert.equal((await state()).notice, '');
  }
  report.checks.push('DOM mode repeat / same URL / both Lamps public mouse drag / Reset');
  await mode('flat'); await click(await point('apps')); assert.equal((await state()).drawer, true);
  await page.screenshot({ path: `${out}/flat-drawer.png` });
  for (const [width,height] of [[1440,1000],[1280,840],[1280,720]]) {
    await page.setViewportSize({width,height}); await frame();
    const gaps = await page.evaluate(() => {
      const a = window.roomApp, d = a.session.view.dock;
      const closeTop = a.screenOf(d.closeButton,d.position.clone().set(0,d.closeButton.h/2,d.closeButton.t)).y;
      const heading = d.heading;
      const titleTop = a.screenOf(heading,d.position.clone().set(0,heading.fontSize/2,0)).y;
      const last = d.icons.at(-1), caption = last.caption;
      const labelBottom=a.screenOf(caption,d.position.clone().set(0,-caption.fontSize/2,0)).y;
      const barTop=a.screenOf(d.bar,d.position.clone().set(0,.021,0)).y;
      return {top:Math.min(closeTop,titleTop)-document.querySelector('#app-header').getBoundingClientRect().bottom,bottom:barTop-labelBottom};
    });
    report.checks.push({width,height,drawerClearancePx:gaps});
    assert.ok(gaps.top>4 && gaps.bottom>8, JSON.stringify(gaps));
    await click(await point('close')); assert.equal((await state()).drawer,false);
    await click(await point('apps')); assert.equal((await state()).drawer,true);
  }
  await page.setViewportSize({width:1440,height:1000}); await frame(); await mode('contour'); assert.equal((await state()).drawer, false);
  await mode('flat'); await page.reload(); await page.waitForFunction(() => window.roomApp); await settle(); assert.equal((await state()).mode, 'flat');
  await page.click('#reload'); await page.waitForFunction(() => window.roomApp); await settle(); assert.equal((await state()).mode, 'flat'); assert.equal(new URL(page.url()).pathname, '/app/');
  const reopen = await context.newPage(); await reopen.goto(url); await reopen.waitForFunction(() => window.roomApp); assert.equal(await reopen.evaluate(() => window.roomApp.session.mode), 'flat'); await reopen.close();
  report.checks.push('open drawer disposed on mode change / last mode persists reload + new page / fresh room');
  const manifestResponse = await context.request.get(new URL('/app/manifest.webmanifest', url).href);
  assert.equal(manifestResponse.status(), 200); assert.match(manifestResponse.headers()['content-type'], /manifest\+json/);
  const manifest = await manifestResponse.json(); assert.equal(manifest.id, '/app/'); assert.equal(manifest.start_url, '/app/'); assert.equal(manifest.scope, '/app/');
  for (const icon of manifest.icons) { const res = await context.request.get(new URL(icon.src, url).href); assert.equal(res.status(), 200); assert.match(res.headers()['content-type'], /image\/png/); const data = await res.body(); const size = Number(icon.sizes.split('x')[0]); assert.equal(data.readUInt32BE(16), size); assert.equal(data.readUInt32BE(20), size); }
  assert.equal(await page.evaluate(async () => navigator.serviceWorker ? (await navigator.serviceWorker.getRegistrations()).length : 0), 0);
  report.checks.push('manifest MIME / stable id+scope+start_url / actual PNG sizes / no service worker');
  // Deliberate synthetic pose: render and click the actual 3D controls via
  // mouse-ray acquisition. Node tests separately exercise tracked XR sources.
  await page.evaluate(() => { const a = window.roomApp; a.session.setImmersive(true, a.camera); document.body.classList.add('xr-active'); });
  await settle(); await page.screenshot({ path: `${out}/spatial-bar-flat-synthetic.png` });
  for (const i of [0, 1, 0, 1]) { await click(await point('mode', i)); assert.equal((await state()).mode, i ? 'flat' : 'contour'); assert.equal((await state()).immersive, true); }
  await click(await point('tool')); await click(await point('mode', 2)); assert.equal((await state()).notice, '');
  await page.screenshot({ path: `${out}/spatial-bar-final-synthetic.png` });
  report.checks.push('synthetic immersive pose: real rendered 3D mode/Reset controls click repeatedly; no navigation or session end');
  await page.reload(); await page.waitForFunction(() => window.roomApp); await page.setViewportSize({ width: 390, height: 844 }); await settle(); await page.screenshot({ path: `${out}/mobile.png` });
  assert.ok(await page.locator('#flat').isVisible()); await page.click('#contour'); await settle(); assert.equal((await state()).mode, 'contour');
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  report.checks.push('390px 2D controls available, no horizontal overflow');
  await page.goto(new URL('/study.html', url).href); await page.waitForFunction(() => window.study); assert.equal(await page.locator('#app-header').count(), 0);
  report.checks.push('blind study has no app mode chrome');
  assert.deepEqual(report.errors, []); report.pass = true;
} catch (error) { report.failure = error.stack; process.exitCode = 1; }
finally { await browser.close(); report.browserClosed = true; writeFileSync(`${out}/results.json`, JSON.stringify(report, null, 2) + '\n'); console.log(JSON.stringify(report, null, 2)); }
