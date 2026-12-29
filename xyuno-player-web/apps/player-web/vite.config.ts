import vue from '@vitejs/plugin-vue';
import { defineConfig } from 'vite';
import { vendorAssets } from './vendor-plugin';

// The player is mounted at /webapp2/ so it shares the v1 session cookie path.
const base = '/webapp2/';

export default defineConfig(({ command }) => ({
  base: command === 'build' ? './' : base,
  plugins: [vue(), vendorAssets()],
  server: {
    fs: { allow: [new URL('../../', import.meta.url).pathname] },
    port: 18083,
    strictPort: true,
  },
  build: { chunkSizeWarningLimit: 600 },
}));
