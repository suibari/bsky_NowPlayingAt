import { defineConfig } from 'vitest/config';
import { fileURLToPath } from 'node:url';

const path = (p: string) => fileURLToPath(new URL(p, import.meta.url));

// Unit tests for pure code shared by the web app and the poller, and for the
// web app's server code (SvelteKit aliases resolved below). src/**/*.test.ts
// also covers the framework-free helpers under src/lib/server.
export default defineConfig({
  resolve: {
    alias: {
      '$env/dynamic/private': path('./src/test/env-private.ts'),
      $lib: path('./src/lib'),
      $shared: path('./shared'),
    },
  },
  test: {
    include: ['shared/**/*.test.ts', 'server/src/**/*.test.ts', 'src/**/*.test.ts'],
  },
});
