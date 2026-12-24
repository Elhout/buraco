// ICE servers for table voice chat (WebRTC). Pure: no Deno APIs, so it can be unit-tested.
// Without TURN, phones find each other through public STUN only, which fails on some mobile
// networks; with the Cloudflare TURN secrets set, a relay is added for those cases.

export interface IceServer {
  urls: string[]
  username?: string
  credential?: string
}

/** Public STUN: enough wherever both phones can reach each other directly. */
export const STUN_ONLY: readonly IceServer[] = [{ urls: ['stun:stun.cloudflare.com:3478', 'stun:stun.l.google.com:19302'] }]

/** How long a TURN credential is good for: longer than any game. */
export const TURN_TTL_SECONDS = 6 * 60 * 60

export interface TurnConfig {
  keyId: string
  apiToken: string
}

/** Where Cloudflare hands out short-lived TURN credentials for a TURN key. */
export const turnCredentialsUrl = (keyId: string): string =>
  `https://rtc.live.cloudflare.com/v1/turn/keys/${encodeURIComponent(keyId)}/credentials/generate-ice-servers`

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

const toServer = (raw: unknown): IceServer | null => {
  if (!isRecord(raw)) return null
  const list = typeof raw.urls === 'string' ? [raw.urls] : Array.isArray(raw.urls) ? raw.urls : []
  // Port 53 is blocked by browsers (they wait a long time before giving up on it).
  const urls = list.filter((u): u is string => typeof u === 'string' && /^(stun|turn|turns):/.test(u) && !/:53(\?|$)/.test(u))
  if (urls.length === 0) return null
  const server: IceServer = { urls }
  if (typeof raw.username === 'string' && typeof raw.credential === 'string') {
    server.username = raw.username
    server.credential = raw.credential
  }
  return server
}

/**
 * The ICE servers in Cloudflare's answer ({iceServers: [...]}, or one server object as older
 * answers gave); null when it holds no usable TURN server.
 */
export function parseTurnResponse(body: unknown): IceServer[] | null {
  if (!isRecord(body)) return null
  const raw = Array.isArray(body.iceServers) ? body.iceServers : [body.iceServers]
  const servers = raw.map(toServer).filter((s): s is IceServer => s !== null)
  const hasTurn = servers.some((s) => s.username !== undefined && s.urls.some((u) => u.startsWith('turn')))
  return hasTurn ? servers : null
}

type Fetch = (url: string, init: { method: string; headers: Record<string, string>; body: string }) => Promise<Response>

/**
 * The servers a caller should use: Cloudflare's (STUN and TURN) when TURN is set up and answers,
 * public STUN otherwise. Never throws: voice must still start when the relay is down.
 */
export async function iceServers(turn: TurnConfig | null, fetchFn: Fetch): Promise<{ servers: IceServer[]; turn: boolean }> {
  if (!turn) return { servers: [...STUN_ONLY], turn: false }
  try {
    const res = await fetchFn(turnCredentialsUrl(turn.keyId), {
      method: 'POST',
      headers: { Authorization: `Bearer ${turn.apiToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ ttl: TURN_TTL_SECONDS }),
    })
    if (!res.ok) return { servers: [...STUN_ONLY], turn: false }
    const servers = parseTurnResponse(await res.json())
    return servers ? { servers, turn: true } : { servers: [...STUN_ONLY], turn: false }
  } catch {
    return { servers: [...STUN_ONLY], turn: false }
  }
}
