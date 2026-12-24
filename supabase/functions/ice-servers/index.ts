// ice-servers: the STUN/TURN servers for a card table's voice chat (docs/SPEC.md, "Cards tab").
// Body: {table_id}. The caller's JWT identifies them; they must play at or watch that table.
// Answers {ok:true, ice_servers:[...], turn:boolean} or {ok:false, error} (400, 401, 403).
// TURN is optional: with the secrets CLOUDFLARE_TURN_KEY_ID and CLOUDFLARE_TURN_API_TOKEN set,
// short-lived Cloudflare TURN credentials are added; without them (or if Cloudflare does not
// answer) the reply is public STUN only.

import { createClient } from 'npm:@supabase/supabase-js@2'
import { json } from '../_shared/auth.ts'
import { preflight, withCors } from '../_shared/cors.ts'
import { iceServers, type TurnConfig } from '../_shared/ice.ts'
import { errorMessage } from '../_shared/service.ts'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

const env = (name: string): string | null => {
  const v = Deno.env.get(name)
  return v && v.trim() !== '' ? v.trim() : null
}

const turnConfig = (): TurnConfig | null => {
  const keyId = env('CLOUDFLARE_TURN_KEY_ID')
  const apiToken = env('CLOUDFLARE_TURN_API_TOKEN')
  return keyId && apiToken ? { keyId, apiToken } : null
}

const handle = async (req: Request): Promise<Response> => {
  if (req.method !== 'POST') return json({ ok: false, error: 'invalid_request' }, 405)
  const header = req.headers.get('Authorization') ?? ''
  const token = header.startsWith('Bearer ') ? header.slice('Bearer '.length).trim() : null
  if (!token) return json({ ok: false, error: 'unauthorized' }, 401)
  const supabaseUrl = env('SUPABASE_URL')
  const serviceRoleKey = env('SUPABASE_SERVICE_ROLE_KEY')
  if (!supabaseUrl || !serviceRoleKey) throw new Error('missing env SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY')
  const admin = createClient(supabaseUrl, serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  })
  const { data: auth, error: authError } = await admin.auth.getUser(token)
  if (authError || !auth.user) return json({ ok: false, error: 'unauthorized' }, 401)

  const body: unknown = await req.json().catch(() => null)
  const tableId = typeof body === 'object' && body !== null ? (body as Record<string, unknown>).table_id : null
  if (typeof tableId !== 'string' || !UUID.test(tableId)) return json({ ok: false, error: 'invalid_request' }, 400)

  // Only the table's players and its watchers get servers (TURN credentials cost money to relay).
  const at = (table: 'card_table_seats' | 'card_table_watchers') =>
    admin.from(table).select('user_id').eq('table_id', tableId).eq('user_id', auth.user.id).maybeSingle()
  const [seat, watch] = await Promise.all([at('card_table_seats'), at('card_table_watchers')])
  if (seat.error || watch.error) throw new Error(`lookup failed: ${(seat.error ?? watch.error)?.message}`)
  if (!seat.data && !watch.data) return json({ ok: false, error: 'forbidden' }, 403)

  const { servers, turn } = await iceServers(turnConfig(), (url, init) => fetch(url, init))
  return json({ ok: true, ice_servers: servers, turn })
}

// Called from the app, including the web build in a browser: answer preflights, add CORS headers.
Deno.serve(async (req: Request): Promise<Response> => {
  const early = preflight(req)
  if (early) return early
  try {
    return withCors(await handle(req))
  } catch (e: unknown) {
    console.error(JSON.stringify({ fn: 'ice-servers', error: errorMessage(e) }))
    return withCors(json({ ok: false, error: 'failed' }, 500))
  }
})
