import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';
import { licenses } from './vite-licenses.ts';

const license = licenses();

// Ports and proxy target are fixed by PLAN.md's global constraints
// (Vite dev server 5173, Fastify API 4100) — do not make these configurable
// without updating docs/plans/phase-0-foundation.md. The one override,
// `DQCAD_CLIENT_PORT`, exists for the e2e runner on a machine where 5173 is
// taken (playwright.config.ts `DQCAD_E2E_PORT`); the default is unchanged.
export default defineConfig({
  plugins: [react(), license.main],
  worker: { plugins: () => [license.worker] },
  server: {
    port: Number(process.env['DQCAD_CLIENT_PORT'] ?? 5173),
    strictPort: true,
    // Vite would let a page from any other localhost port read this server,
    // `/@fs/` included, and so the token file and the stored scans.
    cors: false,
    // Only what the client is built from. Vite's default is the whole repo, with
    // the token file, the stored cases and `scans/`.
    fs: { allow: ['.', '../../packages', '../../node_modules'] },
    proxy: {
      '/api': {
        target: 'http://localhost:4100',
        // The API checks the browser's own Host (ADR-020, amendment). Rewriting
        // it here would hide a foreign name from that check.
        changeOrigin: false,
      },
    },
  },
});
