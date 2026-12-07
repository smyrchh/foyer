import { createClient } from '@supabase/supabase-js'
import { assertSupabaseConfigured, env } from '../config/env.js'

assertSupabaseConfigured()
export const supabaseAdmin = createClient(
  env.supabaseUrl!,
  env.supabaseSecretKey!,
  {
    auth: { autoRefreshToken: false, persistSession: false },
  },
)
