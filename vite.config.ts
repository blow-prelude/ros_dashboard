import path from 'node:path';
import { configDefaults, defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: {
      '@': path.resolve(__dirname, 'src'),
    },
  },
  server: {
    host: '127.0.0.1',
    proxy: {
      '^/api/go2-sim/ws(?:\\?|$)': {
        target: 'ws://127.0.0.1:8766',
        ws: true,
        rewrite: () => '/',
        bypass: (request, response) => {
          const { host, origin } = request.headers;
          const loopback = /^(?:localhost|127\.0\.0\.1)(?::\d+)?$/.test(host ?? '');
          if (response || request.method !== 'GET' || !loopback || origin !== `http://${host}`) return false;
        },
      },
    },
  },
  build: {
    rollupOptions: {
      output: {
        manualChunks: {
          three: ['three', '@react-three/fiber', '@react-three/drei'],
          radix: [
            '@radix-ui/react-dialog',
            '@radix-ui/react-select',
            '@radix-ui/react-switch',
            '@radix-ui/react-tooltip',
          ],
        },
      },
    },
  },
  test: {
    environment: 'jsdom',
    exclude: [...configDefaults.exclude, '**/.worktrees/**', '**/.wotktrees/**'],
    globals: true,
    setupFiles: ['./src/test/setup.ts'],
    css: false,
  },
});
