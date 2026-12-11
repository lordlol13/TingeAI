import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import path from 'path';
import { defineConfig } from 'vite';

export default defineConfig(() => {
  return {
    plugins: [react(), tailwindcss()],
    resolve: {
      alias: {
        '@': path.resolve(import.meta.dirname, '.'),
      },
    },
    build: {
      outDir: '../dist',
      emptyOutDir: true,
      target: 'es2020',
      minify: true,
      cssMinify: true,
      sourcemap: false,
      rollupOptions: {
        output: {
          manualChunks(id) {
            const normalized = id.replace(/\\/g, '/');
            if (normalized.includes('node_modules/three')) return 'vendor-three';
            if (normalized.includes('node_modules/recharts') || normalized.includes('node_modules/d3-')) {
              return 'vendor-charts';
            }
            if (normalized.includes('node_modules/react') || normalized.includes('node_modules/scheduler')) {
              return 'vendor-react';
            }
            return undefined;
          },
        },
      },
    },
    server: {
      port: 5173,
      proxy: {
        '/api': 'http://127.0.0.1:8787',
      },
    },
  };
});
