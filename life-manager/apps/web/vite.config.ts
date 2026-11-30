import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

// Where the dev server sends /api and /mcp. The dev compose stack (podman-compose.dev.yml) points it
// at hermes-server's PORT_PREFIX-shifted port; otherwise it is the backend on this machine's :8080.
const apiTarget = process.env.HERMES_API_PROXY_TARGET || 'http://127.0.0.1:8080';

export default defineConfig({
  plugins: [tailwindcss(), react()],
  server: {
    host: '0.0.0.0',
    port: 5173,
    strictPort: true,
    proxy: {
      '/api': {
        target: apiTarget,
        changeOrigin: true,
      },
      '/mcp': {
        target: apiTarget,
        changeOrigin: true,
      },
    },
  },
  preview: {
    host: '0.0.0.0',
    port: 4173,
  },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    sourcemap: false,
  },
});
