import { defineConfig, loadEnv } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

function validateProductionEnvironment(environment: Record<string, string>) {
  const supabaseUrl = environment.VITE_SUPABASE_URL
  const publishableKey =
    environment.VITE_SUPABASE_PUBLISHABLE_KEY ||
    environment.VITE_SUPABASE_ANON_KEY
  const socketUrl = environment.VITE_SOCKET_URL || environment.VITE_API_BASE_URL

  const missing = [
    ['VITE_SUPABASE_URL', supabaseUrl],
    ['VITE_SUPABASE_PUBLISHABLE_KEY', publishableKey],
    ['VITE_SOCKET_URL', socketUrl],
  ]
    .filter(([, value]) => !value)
    .map(([name]) => name)
  if (missing.length) {
    throw new Error(
      `Missing production frontend environment variables: ${missing.join(', ')}`,
    )
  }

  const secureUrl = (value: string, name: string) => {
    try {
      if (new URL(value).protocol !== 'https:') throw new Error()
    } catch {
      throw new Error(`${name} must be an HTTPS URL in production`)
    }
  }
  secureUrl(supabaseUrl!, 'VITE_SUPABASE_URL')
  secureUrl(socketUrl!, 'VITE_SOCKET_URL')

  const suspiciousPublicNames = Object.keys(environment).filter(
    (name) =>
      name.startsWith('VITE_') &&
      /(SECRET|SERVICE_ROLE|PRIVATE|PASSWORD|ACCESS_TOKEN)/i.test(name),
  )
  if (suspiciousPublicNames.length) {
    throw new Error(
      `Remove server-only credentials from VITE_ variables: ${suspiciousPublicNames.join(', ')}`,
    )
  }
}

export default defineConfig(({ mode }) => {
  const environment = loadEnv(mode, process.cwd(), '')
  if (mode === 'production') validateProductionEnvironment(environment)

  return {
    plugins: [react(), tailwindcss()],
    optimizeDeps: { include: ['mediabunny', '@mediabunny/ac3'] },
    worker: { format: 'es' },
    resolve: { alias: { '@': new URL('./src', import.meta.url).pathname } },
    server: {
      port: 5173,
      strictPort: true,
      // Test pages must only reload through the browser scenario itself.
      ...(mode === 'e2e' ? { hmr: false, watch: null } : {}),
    },
    build: { outDir: 'dist', emptyOutDir: true },
  }
})
