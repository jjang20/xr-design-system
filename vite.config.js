import { defineConfig } from 'vite';
import basicSsl from '@vitejs/plugin-basic-ssl';
import { appHost } from './scripts/app-host.mjs';
import { phoneRelayPlugin } from './scripts/phone-relay.mjs';
const host = appHost();

// `npm run dev`          desktop browser, http://localhost:5173
// `npm run dev:headset`  https on your network, so a headset browser can open it
//                        (WebXR only runs on https or localhost)
export default defineConfig(({ mode }) => ({
  root: 'demo',
  base: './',
  // The phone relay is a same-origin WebSocket path on this server only.
  plugins: [phoneRelayPlugin(), ...(mode === 'headset' ? [basicSsl({ name: 'Contour Room planner', domains: [host], certDir: `node_modules/.vite/contour-app-tls-${host}` })] : [])],
  server: { host: mode === 'headset', allowedHosts: mode === 'headset' ? [host] : [], headers: { 'Cache-Control': 'no-cache' } },
  preview: { headers: { 'Cache-Control': 'no-cache' } },
  build: {
    outDir: '../site', emptyOutDir: true, chunkSizeWarningLimit: 1000, target: 'es2022',
    rollupOptions: { input: { app: 'demo/app/index.html', phone: 'demo/phone/index.html', main: 'demo/index.html', study: 'demo/study.html', bench: 'demo/bench.html', sliders: 'demo/slider-comparison.html', windows: 'demo/window-resize-comparison.html', actions: 'demo/action-comparison.html', movement: 'demo/window-movement-comparison.html', hierarchy: 'demo/hierarchy-comparison.html', dock: 'demo/dock-content-comparison.html' } },
  },
}));
