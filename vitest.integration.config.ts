import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    include: ['worker/tests/integration/**/*.test.ts'],
    testTimeout: 45_000,
    hookTimeout: 75_000,
    fileParallelism: false,
    restoreMocks: true,
    clearMocks: true,
  },
});
