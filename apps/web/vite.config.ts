import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import path from 'node:path';

export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: [
      {
        find: '@reposlice/core/meta',
        replacement: path.resolve(__dirname, '../../packages/core/src/meta.ts'),
      },
      {
        find: '@reposlice/core/ignore',
        replacement: path.resolve(__dirname, '../../packages/core/src/ignore.ts'),
      },
      {
        find: '@reposlice/core',
        replacement: path.resolve(__dirname, '../../packages/core/src/index.ts'),
      },
    ],
  },
  worker: {
    format: 'es',
  },
  optimizeDeps: {
    include: ['gpt-tokenizer', 'ignore', 'typescript', 'fflate'],
  },
});
