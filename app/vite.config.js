import { defineConfig } from 'vite'
import { fileURLToPath, URL } from 'node:url'

export default defineConfig({
  publicDir: 'public',
  server: {
    proxy: { '/jobs': 'http://127.0.0.1:8000', '/tasks': 'http://127.0.0.1:8000', '/projects': 'http://127.0.0.1:8000', '/trash': 'http://127.0.0.1:8000', '/health': 'http://127.0.0.1:8000' },
  },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    // Spark includes its WASM decoder and sort worker for offline local use.
    chunkSizeWarningLimit: 3300,
    rollupOptions: {
      input: {
        viewer: fileURLToPath(new URL('./index.html', import.meta.url)),
        chat: fileURLToPath(new URL('./chat/index.html', import.meta.url)),
      },
    },
  },
})
