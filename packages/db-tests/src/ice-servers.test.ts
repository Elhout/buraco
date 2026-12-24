import { describe, expect, it } from 'vitest'
import { STUN_ONLY, TURN_TTL_SECONDS, iceServers, parseTurnResponse, turnCredentialsUrl } from '../../../supabase/functions/_shared/ice.ts'

const CLOUDFLARE = {
  iceServers: [
    { urls: ['stun:stun.cloudflare.com:3478', 'stun:stun.cloudflare.com:53'] },
    {
      urls: [
        'turn:turn.cloudflare.com:3478?transport=udp',
        'turn:turn.cloudflare.com:53?transport=udp',
        'turn:turn.cloudflare.com:3478?transport=tcp',
        'turns:turn.cloudflare.com:5349?transport=tcp',
      ],
      username: 'user',
      credential: 'pass',
    },
  ],
}

describe('ICE servers for table voice', () => {
  it("reads Cloudflare's answer and drops the port browsers block", () => {
    expect(parseTurnResponse(CLOUDFLARE)).toEqual([
      { urls: ['stun:stun.cloudflare.com:3478'] },
      {
        urls: [
          'turn:turn.cloudflare.com:3478?transport=udp',
          'turn:turn.cloudflare.com:3478?transport=tcp',
          'turns:turn.cloudflare.com:5349?transport=tcp',
        ],
        username: 'user',
        credential: 'pass',
      },
    ])
  })

  it('also reads the older single-server answer, and refuses anything without a usable TURN server', () => {
    expect(
      parseTurnResponse({ iceServers: { urls: 'turn:turn.cloudflare.com:3478?transport=udp', username: 'u', credential: 'c' } }),
    ).toEqual([{ urls: ['turn:turn.cloudflare.com:3478?transport=udp'], username: 'u', credential: 'c' }])
    expect(parseTurnResponse({ iceServers: [{ urls: ['stun:stun.cloudflare.com:3478'] }] })).toBeNull()
    expect(parseTurnResponse({ iceServers: [{ urls: ['https://evil.example'], username: 'u', credential: 'c' }] })).toBeNull()
    expect(parseTurnResponse({ errors: ['no'] })).toBeNull()
    expect(parseTurnResponse(null)).toBeNull()
  })

  it('without the TURN secrets: public STUN only, and Cloudflare is never called', async () => {
    let called = false
    const out = await iceServers(null, async () => {
      called = true
      return new Response('{}')
    })
    expect(out).toEqual({ servers: [...STUN_ONLY], turn: false })
    expect(called).toBe(false)
  })

  it('with the TURN secrets: asks Cloudflare with the key and token, and returns its servers', async () => {
    const calls: { url: string; headers: Record<string, string>; body: string }[] = []
    const out = await iceServers({ keyId: 'key id', apiToken: 'secret-token' }, async (url, init) => {
      calls.push({ url, headers: init.headers, body: init.body })
      return new Response(JSON.stringify(CLOUDFLARE), { status: 201 })
    })
    expect(calls).toHaveLength(1)
    expect(calls[0]!.url).toBe(turnCredentialsUrl('key id'))
    expect(calls[0]!.url).toContain('/turn/keys/key%20id/credentials/generate-ice-servers')
    expect(calls[0]!.headers.Authorization).toBe('Bearer secret-token')
    expect(JSON.parse(calls[0]!.body)).toEqual({ ttl: TURN_TTL_SECONDS })
    expect(out.turn).toBe(true)
    expect(out.servers[1]!.username).toBe('user')
    // The token itself never leaves the function.
    expect(JSON.stringify(out)).not.toContain('secret-token')
  })

  it('falls back to STUN when Cloudflare refuses, answers nonsense or cannot be reached', async () => {
    const turn = { keyId: 'k', apiToken: 't' }
    const stun = { servers: [...STUN_ONLY], turn: false }
    expect(await iceServers(turn, async () => new Response('denied', { status: 403 }))).toEqual(stun)
    expect(await iceServers(turn, async () => new Response('not json'))).toEqual(stun)
    expect(await iceServers(turn, async () => new Response('{"iceServers":[]}'))).toEqual(stun)
    expect(
      await iceServers(turn, async () => {
        throw new Error('network down')
      }),
    ).toEqual(stun)
  })
})
