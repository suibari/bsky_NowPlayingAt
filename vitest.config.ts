import { defineConfig } from 'vitest/config';

// Unit tests for pure code shared by the web app and the poller, plus
// framework-free server helpers of the web app.
export default defineConfig({
  test: {
    include: ['shared/**/*.test.ts', 'server/src/**/*.test.ts', 'src/lib/server/**/*.test.ts'],
  },
});
