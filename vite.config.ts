import { fileURLToPath, URL } from 'node:url';
import react from '@vitejs/plugin-react';
import { defineConfig, loadEnv } from 'vite';

// https://vite.dev/config/
export default defineConfig(({ mode }) => {
  const fileEnv = loadEnv(mode, process.cwd(), 'VITE_');
  const read = (key: string) => (process.env[key] ?? fileEnv[key] ?? '').trim();

  const appMode = read('VITE_APP_MODE');
  const dataSource = read('VITE_DATA_SOURCE');
  const demoMode = read('VITE_DEMO_MODE');
  const isDemoBuild = mode === 'demo';

  // Build-time fail-closed guard: production and development builds must NEVER
  // accidentally include demo mode, mock services, or fictional seed data.
  if (mode !== 'test') {
    if (isDemoBuild) {
      if (appMode !== 'demo' || dataSource !== 'mock' || demoMode !== 'true') {
        throw new Error(
          'Invalid demo build configuration: --mode demo requires VITE_APP_MODE=demo, VITE_DATA_SOURCE=mock, and VITE_DEMO_MODE=true.',
        );
      }
    } else {
      if (appMode === 'demo' || dataSource === 'mock' || demoMode === 'true') {
        throw new Error(
          `Refusing to build in "${mode}" mode with demo/mock flags enabled (VITE_APP_MODE=${appMode || '<unset>'}, VITE_DATA_SOURCE=${dataSource || '<unset>'}, VITE_DEMO_MODE=${demoMode || '<unset>'}). Use "--mode demo" for portfolio demo builds.`,
        );
      }
    }
  }

  const fromRoot = (relative: string) => fileURLToPath(new URL(relative, import.meta.url));

  return {
    plugins: [react()],
    define: {
      __IS_DEMO_BUILD__: JSON.stringify(isDemoBuild),
    },
    resolve: {
      // Specific runtime aliases MUST precede the general `@` alias.
      alias: [
        {
          find: '@/services/runtime',
          replacement: fromRoot(isDemoBuild ? './src/services/mock/index.ts' : './src/services/api/index.ts'),
        },
        {
          find: '@/demo/runtime',
          replacement: fromRoot(
            isDemoBuild ? './src/components/demo/demoRuntime.demo.tsx' : './src/components/demo/demoRuntime.prod.tsx',
          ),
        },
        { find: '@', replacement: fromRoot('./src') },
      ],
    },
    css: {
      modules: { localsConvention: 'camelCaseOnly' },
    },
    server: {
      host: '127.0.0.1',
      port: 5173,
      strictPort: false,
      ...(!isDemoBuild
        ? {
            proxy: {
              // Same-origin local API proxy to Cloudflare Worker (`npm run worker:dev`).
              '/api/v1': {
                target: 'http://127.0.0.1:8787',
                changeOrigin: false,
              },
            },
          }
        : {}),
    },
    build: {
      target: 'es2022',
      cssCodeSplit: true,
      sourcemap: false,
      rollupOptions: {
        output: {
          // Keep React & Router in a single long-cached vendor chunk; every route is split via React.lazy.
          manualChunks(id) {
            if (
              id.includes('node_modules/react/') ||
              id.includes('node_modules/react-dom/') ||
              id.includes('node_modules/scheduler/') ||
              id.includes('node_modules/react-router')
            ) {
              return 'react';
            }
            return undefined;
          },
        },
      },
    },
  };
});
