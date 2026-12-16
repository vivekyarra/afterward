import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// Custom UI build output must match `resources.main.path` in manifest.yml.
export default defineConfig({
  plugins: [react()],
  base: './',
  build: {
    outDir: 'static/hello-world/build',
    emptyOutDir: true,
    sourcemap: false,
    target: 'es2020',
  },
});
