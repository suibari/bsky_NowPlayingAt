import { defineConfig } from 'vitest/config';

// Unit tests for pure code shared by the web app and the poller.
export default defineConfig({
  test: {
    include: ['shared/**/*.test.ts', 'server/src/**/*.test.ts'],
  },
});
