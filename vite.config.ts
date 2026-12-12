import react from '@vitejs/plugin-react'
import { loadEnv } from 'vite'
import { defineConfig } from 'vitest/config'

export default defineConfig(({ mode }) => ({
  plugins: [react()],
  worker: {
    format: 'es',
  },
  server: {
    proxy: {
      '/api': {
        target: `http://127.0.0.1:${Number(loadEnv(mode, process.cwd(), 'API_').API_PORT ?? 3000)}`,
        changeOrigin: false,
      },
    },
  },
  test: {
    hookTimeout: 180_000,
    include: ['src/**/*.test.{ts,tsx}', 'server/**/*.test.ts'],
    testTimeout: 30_000,
  },
}))
