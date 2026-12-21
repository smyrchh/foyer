import { defineConfig, devices } from '@playwright/test'

// Only explicitly supplied E2E credentials are accepted. Never load application .env files.
const capture = process.env.AFTERHOURS_CAPTURE === '1'
const live = process.env.E2E_SUPABASE_URL
if (
  capture &&
  (live ||
    process.env.E2E_TURN_KEY_ID ||
    process.env.E2E_TURN_KEY_API_TOKEN ||
    process.env.E2E_TURN_URLS ||
    process.env.E2E_STUN_URLS ||
    process.env.E2E_TURN_RELAY_ONLY)
) {
  throw new Error(
    'Demo capture requires the default local fixtures and loopback STUN.',
  )
}
if (
  live &&
  (!process.env.E2E_SUPABASE_PUBLISHABLE_KEY ||
    !process.env.E2E_SUPABASE_SECRET_KEY)
) {
  throw new Error(
    'Dedicated E2E Supabase requires E2E_SUPABASE_PUBLISHABLE_KEY and E2E_SUPABASE_SECRET_KEY',
  )
}
const supabaseUrl = live || 'http://127.0.0.1:54329'
const publicKey = live
  ? process.env.E2E_SUPABASE_PUBLISHABLE_KEY!
  : 'local-e2e-public'
export default defineConfig({
  testDir: './e2e',
  testMatch: capture ? '**/*.demo.ts' : '**/*.spec.ts',
  testIgnore: live ? [] : ['**/database.spec.ts'],
  timeout: 60_000,
  expect: { timeout: 10_000 },
  workers: 1,
  forbidOnly: !!process.env.CI,
  retries: 0,
  reporter: [['list'], ['html', { open: 'never' }]],
  use: {
    baseURL: 'http://127.0.0.1:4173',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  projects: [
    {
      name: 'chromium',
      use: {
        ...devices['Desktop Chrome'],
        launchOptions: { args: ['--autoplay-policy=no-user-gesture-required'] },
      },
    },
  ],
  webServer: [
    ...(!live
      ? [
          {
            command: 'node --import tsx e2e/supabase-fixture.ts',
            url: 'http://127.0.0.1:54329/health',
            reuseExistingServer: false,
          },
        ]
      : []),
    {
      command: 'node --import tsx e2e/server.ts',
      url: 'http://127.0.0.1:4311/health',
      reuseExistingServer: false,
      env: {
        NODE_ENV: 'test',
        PORT: '4311',
        STUN_URLS: process.env.E2E_STUN_URLS ?? 'stun:127.0.0.1:4313',
        TURN_KEY_ID: process.env.E2E_TURN_KEY_ID || '',
        TURN_KEY_API_TOKEN: process.env.E2E_TURN_KEY_API_TOKEN || '',
        TURN_URLS: process.env.E2E_TURN_URLS || '',
        TURN_SECRET: process.env.E2E_TURN_SECRET || '',
        TURN_RELAY_ONLY: process.env.E2E_TURN_RELAY_ONLY || 'false',
        WEB_ORIGIN: 'http://127.0.0.1:4173',
        SUPABASE_URL: supabaseUrl,
        SUPABASE_SECRET_KEY: live
          ? process.env.E2E_SUPABASE_SECRET_KEY!
          : 'local-e2e-secret',
      },
    },
    {
      command:
        'npm exec --workspace @afterhours/web -- vite --host 127.0.0.1 --port 4173 --strictPort --mode e2e',
      url: 'http://127.0.0.1:4173',
      reuseExistingServer: false,
      env: {
        VITE_SUPABASE_URL: supabaseUrl,
        VITE_SUPABASE_PUBLISHABLE_KEY: publicKey,
        VITE_SOCKET_URL: 'http://127.0.0.1:4311',
      },
    },
  ],
})
