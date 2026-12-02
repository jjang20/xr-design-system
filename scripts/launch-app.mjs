import { request } from 'node:https';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { appHost } from './app-host.mjs';
const host = appHost(), port = 5210, url = `https://${host}:${port}/app/`;
const root = fileURLToPath(new URL('../', import.meta.url));
// Identity probe only. A development self-signed certificate is not a trusted
// headset certificate; acceptance / mDNS reachability are separate setup steps.
const state = await new Promise(resolve => {
  const req = request({ hostname: '127.0.0.1', port, path: '/app/manifest.webmanifest', rejectUnauthorized: false, timeout: 2500 }, res => {
    let body = ''; res.on('data', chunk => { body += chunk; });
    res.on('end', () => { try { const data = JSON.parse(body); resolve(data.id === '/app/' && data.name === 'Contour · Room planner' ? 'ours' : 'occupied'); } catch { resolve('occupied'); } });
  });
  req.on('timeout', () => req.destroy());
  req.on('error', error => resolve(error.code === 'ECONNREFUSED' ? 'free' : 'occupied'));
  req.end();
});
console.log(`Room planner: ${url}`);
console.log('Add this address to the Quest Browser library once. Same Mac hostname + port + /app/ on every update.');
if (state === 'ours') console.log('Existing server reused. Reload the app to load source updates; npm run app:update refreshes the built preview.');
else if (state === 'occupied') { console.error('Port 5210 is occupied by an unverified service. Left it untouched.'); process.exitCode = 1; }
else {
  const child = spawn(process.execPath, ['node_modules/vite/bin/vite.js', '--mode', 'headset', '--host', '0.0.0.0', '--port', String(port), '--strictPort'], { cwd: root, stdio: 'inherit' });
  for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => child.kill(signal));
  child.on('exit', code => { process.exitCode = code ?? 0; });
}
