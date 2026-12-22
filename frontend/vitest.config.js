import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'jsdom',
    globals: true,
    setupFiles: './src/setupTests.js',
    include: ['src/**/*.{test,spec}.{js,jsx}', 'functions/**/*.{test,spec}.js'],
    env: {
      VITE_CLAIMS_STATE_BASE_URL: 'http://state.test',
      VITE_CLAIM_WORKER_BASE_URL: 'http://worker.test',
      VITE_API_BASE_URL: 'http://localhost:8123',
    },
  },
});
