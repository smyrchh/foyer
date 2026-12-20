type Environment = NodeJS.ProcessEnv

const localOrigins = ['http://localhost:5173', 'http://127.0.0.1:5173']

export function resolveWebOrigins(
  configuredOrigins: string | undefined,
  nodeEnvironment = process.env.NODE_ENV,
) {
  const configured = (configuredOrigins ?? '')
    .split(',')
    .map((value) => value.trim())
    .filter(Boolean)

  if (nodeEnvironment === 'production' && configured.length === 0) {
    throw new Error('WEB_ORIGIN must be configured in production')
  }

  const origins =
    nodeEnvironment === 'production'
      ? configured
      : [...configured, ...localOrigins]

  for (const origin of origins) {
    let parsed: URL
    try {
      parsed = new URL(origin)
    } catch {
      throw new Error('WEB_ORIGIN must contain valid origin URLs')
    }
    if (
      !['http:', 'https:'].includes(parsed.protocol) ||
      parsed.origin !== origin.replace(/\/$/, '') ||
      (nodeEnvironment === 'production' && parsed.protocol !== 'https:')
    ) {
      throw new Error(
        nodeEnvironment === 'production'
          ? 'WEB_ORIGIN must contain HTTPS origins without paths in production'
          : 'WEB_ORIGIN must contain HTTP or HTTPS origins without paths',
      )
    }
  }

  return [...new Set(origins)]
}

function parsePort(value: string | undefined, production: boolean) {
  if (value === undefined || value === '') {
    if (production) throw new Error('PORT must be provided in production')
    return 3001
  }
  const port = Number(value)
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('PORT must be an integer between 1 and 65535')
  }
  return port
}

export function parseServerEnvironment(source: Environment = process.env) {
  const nodeEnvironment = source.NODE_ENV ?? 'development'
  const production = nodeEnvironment === 'production'
  const supabaseUrl = source.SUPABASE_URL
  const supabaseSecretKey =
    source.SUPABASE_SECRET_KEY ?? source.SUPABASE_SERVICE_ROLE_KEY

  if (supabaseUrl) {
    let parsedSupabaseUrl: URL
    try {
      parsedSupabaseUrl = new URL(supabaseUrl)
    } catch {
      throw new Error('SUPABASE_URL must be a valid URL')
    }
    if (
      !['http:', 'https:'].includes(parsedSupabaseUrl.protocol) ||
      (production && parsedSupabaseUrl.protocol !== 'https:')
    ) {
      throw new Error('SUPABASE_URL must use HTTPS in production')
    }
  }

  return {
    port: parsePort(source.PORT, production),
    host: nodeEnvironment === 'test' ? '127.0.0.1' : '0.0.0.0',
    webOrigins: resolveWebOrigins(source.WEB_ORIGIN, nodeEnvironment),
    supabaseUrl,
    supabaseSecretKey,
    nodeEnvironment,
  }
}

export const env = parseServerEnvironment()

export function assertSupabaseConfigured() {
  if (!env.supabaseUrl || !env.supabaseSecretKey) {
    throw new Error('SUPABASE_URL and SUPABASE_SECRET_KEY must be configured')
  }
}
