import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { fileURLToPath } from 'node:url';

export default defineConfig(({ command }) => ({
  // A development client may run from another directory (notably when
  // launched from Finder). Never embed the build machine's path in releases.
  define: {
    __OWF_DEV_MCP_SCRIPT__: JSON.stringify(
      command === 'serve'
        ? fileURLToPath(new URL('../../tools/mcp/extraction34.mjs', import.meta.url))
        : '',
    ),
  },
  plugins: [react()],
  clearScreen: false,
  server: {
    host: '127.0.0.1',
    port: 1420,
    strictPort: true,
    watch: { ignored: ['**/src-tauri/**'] },
  },
  build: {
    target: 'es2022',
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.includes('/node_modules/three/build/')) return 'three';
        },
      },
    },
  },
}));
