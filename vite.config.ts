import { defineConfig, loadEnv } from 'vite'
import react from '@vitejs/plugin-react'
import { resolve } from 'path'

// https://vitejs.dev/config/
export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '')

  return {
    plugins: [react()],
    define: {
      __ANTHROPIC_API_KEY__: JSON.stringify(env.ANTHROPIC_API_KEY || ''),
      __ANTHROPIC_MODEL__: JSON.stringify(env.ANTHROPIC_MODEL || 'claude-haiku-5-5'),
      __SUMMARY_LANGUAGE__: JSON.stringify(env.SUMMARY_LANGUAGE || 'English'),
      __SUMMARY_LANGUAGE_FROM_CHAT__: JSON.stringify(
        (env.SUMMARY_LANGUAGE_FROM_CHAT || '').trim().toLowerCase() !== 'false'
      ),
    },
    build: {
      chunkSizeWarningLimit: 1500,
      rollupOptions: {
        input: {
          main: resolve(__dirname, 'index.html'),
          background: resolve(__dirname, 'src/background.ts')
        },
        output: {
          entryFileNames: (chunkInfo) => {
            return chunkInfo.name === 'background' ? 'background.js' : '[name]-[hash].js';
          },
          chunkFileNames: '[name]-[hash].js',
          assetFileNames: '[name]-[hash][extname]'
        }
      }
    }
  }
})
