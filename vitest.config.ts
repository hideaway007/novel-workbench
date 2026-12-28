import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['tests/unit/**/*.test.ts', 'tests/integration/**/*.test.ts'],
    exclude: ['node_modules', 'dist', '**/._*', 'tests/e2e/**'],
    environment: 'node',
    testTimeout: 20000,
    hookTimeout: 20000,
  },
});
