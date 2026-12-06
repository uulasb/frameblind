/// <reference types="vitest/config" />
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

/** Ships Frameblind's license and the third-party notices with every build. */
function licenses(): Plugin {
  const files = { 'LICENSE.txt': 'LICENSE', 'THIRD_PARTY_NOTICES.txt': 'THIRD_PARTY_NOTICES.md' };
  let root = process.cwd();
  return {
    name: 'frameblind-licenses',
    apply: 'build',
    configResolved(config) {
      root = config.root;
    },
    generateBundle() {
      for (const [fileName, source] of Object.entries(files)) {
        const text = readFileSync(join(root, source), 'utf8');
        this.emitFile({ type: 'asset', fileName, source: text });
      }
    },
  };
}

export default defineConfig({
  plugins: [react(), tailwindcss(), licenses()],
  test: {
    include: ['src/**/*.test.ts'],
    environment: 'node',
  },
});
