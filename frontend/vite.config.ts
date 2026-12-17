import { defineConfig, loadEnv } from 'vite';

export default defineConfig(({ mode }) => {
  const { BRIEFREADY_API_TARGET = 'http://127.0.0.1:8000' } = loadEnv(mode, '.', 'BRIEFREADY_API_TARGET');
  return {
    build: { license: { fileName: 'licenses.md' } },
    server: {
      proxy: {
        '/analyze': BRIEFREADY_API_TARGET,
        '/reconcile': BRIEFREADY_API_TARGET,
        '/health': BRIEFREADY_API_TARGET,
      },
    },
  };
});
