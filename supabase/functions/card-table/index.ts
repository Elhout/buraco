// card-table: every action at an online card table (docs/SPEC.md, "Cards tab").
// Body: {table_id, action: 'start' | 'next_hand'} or {table_id, action: 'move', move}.
// The caller's JWT identifies them; they must be seated at the table. The shared rules engine
// checks the move, then card_table_commit saves it with a version check.
// Answers {ok:true, version, view, hand} or {ok:false, error} (400, 401, 403, 404, 409, 422).

import { createClient } from 'npm:@supabase/supabase-js@2'
import { json } from '../_shared/auth.ts'
import { decide, type LoadedTable, parseTableRequest, secureRandom } from '../_shared/card-table.ts'
import { preflight, withCors } from '../_shared/cors.ts'
import { errorMessage, readEnv, type ServiceEnv } from '../_shared/service.ts'

const bearer = (req: Request): string | null => {
  const header = req.headers.get('Authorization') ?? ''
  return header.startsWith('Bearer ') ? header.slice('Bearer '.length).trim() : null
}

const handle = async (req: Request, env: ServiceEnv): Promise<Response> => {
  if (req.method !== 'POST') return json({ ok: false, error: 'invalid_request' }, 405)
  const token = bearer(req)
  if (!token) return json({ ok: false, error: 'unauthorized' }, 401)
  const admin = createClient(env.supabaseUrl, env.serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  })
  const { data: auth, error: authError } = await admin.auth.getUser(token)
  if (authError || !auth.user) return json({ ok: false, error: 'unauthorized' }, 401)

  const request = parseTableRequest(await req.json().catch(() => null))
  if (!request) return json({ ok: false, error: 'invalid_request' }, 400)

  const loaded = await admin.rpc('card_table_load', { p_table_id: request.tableId })
  if (loaded.error) throw new Error(`load failed: ${loaded.error.message}`)
  const decision = decide(loaded.data as LoadedTable | null, auth.user.id, request.action, secureRandom)
  if (!decision.ok) return json({ ok: false, error: decision.error }, decision.status)

  const { commit, seat } = decision
  const saved = await admin.rpc('card_table_commit', {
    p_table_id: request.tableId,
    p_version: commit.version,
    p_status: commit.status,
    p_view: commit.view,
    p_state: commit.state,
    p_hands: commit.hands,
  })
  if (saved.error) throw new Error(`commit failed: ${saved.error.message}`)
  if (saved.data !== true) return json({ ok: false, error: 'conflict' }, 409)
  return json({ ok: true, version: commit.version + 1, view: commit.view, hand: commit.hands[seat] })
}

// Called from the app, including the web build in a browser: answer preflights, add CORS headers.
Deno.serve(async (req: Request): Promise<Response> => {
  const early = preflight(req)
  if (early) return early
  try {
    return withCors(await handle(req, readEnv()))
  } catch (e: unknown) {
    console.error(JSON.stringify({ fn: 'card-table', error: errorMessage(e) }))
    return withCors(json({ ok: false, error: 'failed' }, 500))
  }
})
