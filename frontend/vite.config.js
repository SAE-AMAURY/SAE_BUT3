import { fileURLToPath, URL } from 'node:url'
import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'
import tailwindcss from '@tailwindcss/vite'

// https://vite.dev/config/
export default defineConfig({
  plugins: [vue(), tailwindcss()],
  resolve: {
    alias: {
      'monaco-editor/esm': fileURLToPath(
        new URL('./node_modules/monaco-editor/esm', import.meta.url)
      ),
    },
  },
  build: {
    // Le cœur de Monaco (~3,9 Mo, ~1 Mo gzip) ne se découpe pas davantage. Il
    // est chargé à la demande, seulement par l'arène et le match (#68).
    chunkSizeWarningLimit: 4096,
    rolldownOptions: {
      // Mesure de durée des plugins : informative, pas un défaut du build.
      checks: { bundlerTimings: false },
    },
  },
  server: {
    proxy: {
      '/auth': 'http://localhost:3000',
      '/api': 'http://localhost:3000',
      '/health': 'http://localhost:3000',
      '/api-docs': 'http://localhost:3000',
      // Socket.io (#49) : long-polling HTTP puis upgrade WebSocket.
      '/socket.io': { target: 'http://localhost:3000', ws: true },
    },
  },
});

