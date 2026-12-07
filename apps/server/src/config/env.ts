export function resolveWebOrigins(
  configuredOrigins: string | undefined,
  nodeEnvironment = process.env.NODE_ENV,
) {
  const configured = (configuredOrigins ?? 'http://localhost:5173')
    .split(',')
    .map((value) => value.trim())
    .filter(Boolean)
  if (nodeEnvironment === 'production') return [...new Set(configured)]
  return [...new Set([
    ...configured,
    'http://localhost:5173',
    'http://127.0.0.1:5173',
  ])]
}

export const env = {
  port: Number(process.env.PORT ?? 3001),
  webOrigins: resolveWebOrigins(process.env.WEB_ORIGIN),
  supabaseUrl: process.env.SUPABASE_URL,
  supabaseSecretKey:
    process.env.SUPABASE_SECRET_KEY ?? process.env.SUPABASE_SERVICE_ROLE_KEY,
}

export function assertSupabaseConfigured() {
  if (!env.supabaseUrl || !env.supabaseSecretKey) {
    throw new Error('SUPABASE_URL and SUPABASE_SECRET_KEY must be configured')
  }
}
