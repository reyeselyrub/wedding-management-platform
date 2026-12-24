import { fileURLToPath, URL } from 'node:url';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vitest/config';

const fromRoot = (relative: string) => fileURLToPath(new URL(relative, import.meta.url));

export default defineConfig({
  plugins: [react()],
  define: {
    __IS_DEMO_BUILD__: JSON.stringify(false),
  },
  resolve: {
    alias: [
      { find: '@/services/runtime', replacement: fromRoot('./src/services/api/index.ts') },
      { find: '@/demo/runtime', replacement: fromRoot('./src/components/demo/demoRuntime.prod.tsx') },
      { find: '@', replacement: fromRoot('./src') },
    ],
  },
  test: {
    environment: 'jsdom',
    include: ['tests/**/*.test.{ts,tsx}'],
    restoreMocks: true,
    clearMocks: true,
  },
});
