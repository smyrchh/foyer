import process from 'node:process'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'

// Isolated PostgreSQL only. Ignore application credentials and PG service files.
const dir = mkdtempSync('/tmp/afterhours-db-')
const data = join(dir, 'cluster')
const run = (cmd, ...args) =>
  execFileSync(cmd, args, {
    env: { PATH: process.env.PATH, HOME: dir, LC_ALL: 'C' },
    stdio: 'inherit',
  })
const sql = (...args) =>
  run(
    'psql',
    '-Xq',
    '-h',
    dir,
    '-U',
    'postgres',
    '-d',
    'postgres',
    '-v',
    'ON_ERROR_STOP=1',
    ...args,
  )
let running = false
try {
  run(
    'initdb',
    '-D',
    data,
    '-A',
    'trust',
    '-U',
    'postgres',
    '--no-locale',
    '-E',
    'UTF8',
  )
  run(
    'pg_ctl',
    '-D',
    data,
    '-o',
    '-k ' + dir + " -c listen_addresses=''",
    '-l',
    join(dir, 'log'),
    'start',
  )
  running = true
  sql(
    '-c',
    'create role anon;create role authenticated;create role service_role;create schema extensions;create schema auth;create table auth.users(id uuid primary key);',
  )
  for (const file of readdirSync('supabase/migrations').sort()) {
    if (file.endsWith('.sql')) sql('-f', join('supabase/migrations', file))
  }
  sql('-f', 'supabase/tests/durable.sql')
} finally {
  if (running) run('pg_ctl', '-D', data, 'stop')
  rmSync(dir, { recursive: true, force: true })
}
