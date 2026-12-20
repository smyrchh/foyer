import type { Session } from '@supabase/supabase-js'
import { supabase } from './supabase'

export { supabase }

// Strict Mode or a second entry attempt can start before anonymous sign-in finishes.
// Share only the pending operation. Supabase remains the source of refreshed tokens.
let pending: Promise<Session> | undefined
export function getOrCreateSession() {
  pending ??= resolveSession().finally(() => {
    pending = undefined
  })
  return pending
}

async function resolveSession(): Promise<Session> {
  if (!supabase)
    throw new Error(
      'Authentication is not configured. Set VITE_SUPABASE_URL and VITE_SUPABASE_PUBLISHABLE_KEY.',
    )
  const { data, error } = await supabase.auth.getSession()
  if (error) throw error
  if (data.session) return data.session
  const created = await supabase.auth.signInAnonymously()
  if (created.error) throw created.error
  if (!created.data.session)
    throw new Error('Could not create an anonymous session.')
  return created.data.session
}
