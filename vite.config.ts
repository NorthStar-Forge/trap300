import { defineConfig } from 'vite';

export default defineConfig({
  build: {
    target: 'es2022',
    rollupOptions: {
      // Three.js r188 and Jolt Physics WASM load via immutable version-pinned importmap
      // in index.html (Brotli binary WASM from jsDelivr global CDN -> ~85 KB app shell!).
      external: [/^three(\/.*)?$/, /^jolt-physics(\/.*)?$/],
    },
  },
});
