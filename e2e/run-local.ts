import { spawnSync } from 'node:child_process'
import { resolve } from 'node:path'

// Capture local credentials directly; never print them or write them to a file.
const status = spawnSync(
  resolve('node_modules/.bin/supabase'),
  ['status', '-o', 'json'],
  { encoding: 'utf8' },
)
if (status.status !== 0) {
  console.error(
    'Local Supabase is not ready. Start Docker and run npm run db:local:start first.',
  )
  process.exit(1)
}
let config: Record<string, string>
try {
  config = JSON.parse(status.stdout)
} catch {
  console.error('Could not read local Supabase status as JSON.')
  process.exit(1)
}
const url = config.API_URL
if (
  !url ||
  !['localhost', '127.0.0.1', '[::1]'].includes(new URL(url).hostname)
) {
  console.error('Local tests require a loopback Supabase URL.')
  process.exit(1)
}
const publicKey = config.PUBLISHABLE_KEY || config.ANON_KEY
const secretKey = config.SECRET_KEY || config.SERVICE_ROLE_KEY
if (!publicKey || !secretKey) {
  console.error('Local Supabase status is missing API keys.')
  process.exit(1)
}
const result = spawnSync(
  'npm',
  ['run', 'test:e2e', '--', ...process.argv.slice(2)],
  {
    stdio: 'inherit',
    env: {
      ...process.env,
      E2E_SUPABASE_URL: url,
      E2E_SUPABASE_PUBLISHABLE_KEY: publicKey,
      E2E_SUPABASE_SECRET_KEY: secretKey,
    },
  },
)
process.exit(result.status ?? 1)
