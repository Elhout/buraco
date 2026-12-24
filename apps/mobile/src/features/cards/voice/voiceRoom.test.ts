import { describe, expect, it } from 'vitest'
import {
  type Direction,
  type IceServer,
  type Mic,
  type PeerLike,
  type Playback,
  type RtcAdapter,
  type SessionDescriptionLike,
  type SignalKind,
  type SignalMessage,
  type TrackLike,
  type TransceiverLike,
  type VoiceRole,
  type VoiceState,
  VoiceRoom,
  levelOf,
  parseIceServers,
  parseSignal,
  DEFAULT_ICE_SERVERS,
  sdpSends,
} from './voiceRoom'

// A table in memory: fake WebRTC peers that connect once both sides have exchanged descriptions,
// and a fake server that stamps the sender and their role on every message, like card_voice_signal.

type Listener = (event: unknown) => void

class FakePeer implements PeerLike {
  connectionState = 'new'
  closed = false
  local: SessionDescriptionLike | null = null
  remote: SessionDescriptionLike | null = null
  transceivers: (TransceiverLike & { track: TrackLike | null })[] = []
  candidates: Record<string, unknown>[] = []
  level = 0
  private listeners = new Map<string, Listener[]>()
  constructor(
    readonly owner: string,
    readonly iceServers: readonly IceServer[],
  ) {}
  private transceiver(direction: Direction) {
    const t = {
      direction: direction as string,
      track: null as TrackLike | null,
      sender: {
        replaceTrack: async (track: TrackLike | null) => {
          t.track = track
        },
      },
    }
    this.transceivers.push(t)
    return t
  }
  addTransceiver(_kind: 'audio', init: { direction: Direction }) {
    return this.transceiver(init.direction)
  }
  getTransceivers() {
    return this.transceivers
  }
  private sdp(): string {
    return `v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\na=${this.transceivers[0]?.direction ?? 'inactive'}\r\n`
  }
  async createOffer() {
    return { type: 'offer', sdp: this.sdp() }
  }
  async createAnswer() {
    return { type: 'answer', sdp: this.sdp() }
  }
  async setLocalDescription(d: SessionDescriptionLike) {
    this.local = d
    this.emit('icecandidate', { candidate: { toJSON: () => ({ candidate: `candidate:${this.owner}`, sdpMid: '0' }) } })
    this.settle()
  }
  async setRemoteDescription(d: SessionDescriptionLike) {
    if (this.closed) throw new Error('closed')
    this.remote = d
    if (d.type === 'offer' && this.transceivers.length === 0) this.transceiver('recvonly')
    // The other side sends: a remote track arrives.
    if (/a=(sendrecv|sendonly)/.test(d.sdp ?? '')) this.emit('track', { track: { enabled: true } satisfies TrackLike, streams: [] })
    this.settle()
  }
  async addIceCandidate(c: Record<string, unknown>) {
    this.candidates.push(c)
  }
  addEventListener(type: string, listener: Listener) {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener])
  }
  emit(type: string, event: unknown) {
    for (const l of this.listeners.get(type) ?? []) l(event)
  }
  private settle() {
    if (this.local && this.remote && this.connectionState === 'new') {
      this.connectionState = 'connected'
      this.emit('connectionstatechange', {})
    }
  }
  async getStats() {
    return new Map<string, unknown>([
      ['in', { type: 'inbound-rtp', kind: 'audio', audioLevel: this.level }],
      ['src', { type: 'media-source', kind: 'audio', audioLevel: this.level }],
    ])
  }
  close() {
    this.closed = true
    this.connectionState = 'closed'
  }
}

interface Member {
  readonly id: string
  readonly role: VoiceRole
  readonly room: VoiceRoom
  readonly peers: FakePeer[]
  readonly playbacks: { enabled: boolean; stopped: boolean; event: unknown }[]
  readonly sent: { to: string | null; kind: SignalKind; data: Record<string, unknown> }[]
  micOpened: number
  micStopped: number
  state: VoiceState | null
}

function table(seated: readonly string[]) {
  const members = new Map<string, Member>()
  let queue: SignalMessage[] = []
  /** The server's rules for what a watcher may send (card_voice_signal). */
  const serverAllows = (m: Member, to: string | null, kind: SignalKind, data: Record<string, unknown>): boolean => {
    if (m.role !== 'watcher') return true
    if (kind === 'offer') return false
    if (to !== null && members.get(to)?.role === 'watcher') return false
    return !(kind === 'answer' && sdpSends(data.sdp))
  }
  const join = (id: string, role: VoiceRole, micFails = false): Member => {
    const m: Member = {
      id,
      role,
      peers: [],
      playbacks: [],
      sent: [],
      micOpened: 0,
      micStopped: 0,
      state: null,
      room: null as unknown as VoiceRoom,
    }
    const rtc: RtcAdapter = {
      createPeer: (iceServers) => {
        const pc = new FakePeer(id, iceServers)
        m.peers.push(pc)
        return pc
      },
      getMic: async (): Promise<Mic> => {
        if (micFails) throw new Error('denied')
        m.micOpened++
        return { track: { enabled: true }, stop: () => void m.micStopped++ }
      },
      play: (event): Playback => {
        const playback = { enabled: true, stopped: false, event }
        m.playbacks.push(playback)
        return {
          setEnabled: (on) => {
            playback.enabled = on
          },
          stop: () => {
            playback.stopped = true
          },
        }
      },
    }
    ;(m as { room: VoiceRoom }).room = new VoiceRoom({
      me: id,
      role,
      rtc,
      iceServers: [{ urls: 'stun:example.org' }],
      isPlayer: (user) => seated.includes(user),
      send: async (to, kind, data) => {
        m.sent.push({ to, kind, data })
        if (serverAllows(m, to, kind, data))
          queue.push({ from: id, role, to, kind, data: role === 'watcher' && 'muted' in data ? { ...data, muted: true } : data })
      },
      onChange: (state) => {
        m.state = state
      },
    })
    members.set(id, m)
    m.room.start()
    return m
  }
  /** Delivers everything, including what the answers cause, until the table is quiet. */
  const settle = async (): Promise<void> => {
    for (let round = 0; round < 60; round++) {
      await new Promise((r) => setTimeout(r, 15))
      if (queue.length === 0 && round > 10) return
      const batch = queue
      queue = []
      for (const msg of batch) for (const m of members.values()) m.room.handle(msg)
    }
  }
  const inject = (msg: SignalMessage): void => {
    for (const m of members.values()) m.room.handle(msg)
  }
  return { members, join, settle, inject }
}

const live = (m: Member): FakePeer[] => m.peers.filter((p) => !p.closed)
const connectedTo = (m: Member): string[] =>
  Object.entries(m.state?.peers ?? {})
    .filter(([, p]) => p.connected)
    .map(([id]) => id)
    .sort()
const livePlaybacks = (m: Member) => m.playbacks.filter((p) => !p.stopped)

describe('VoiceRoom', () => {
  it('four players: everyone connects to everyone, all muted, and no microphone is opened', async () => {
    const t = table(['a', 'b', 'c', 'd'])
    const [a, b, c, d] = ['a', 'b', 'c', 'd'].map((id) => t.join(id, 'player')) as [Member, Member, Member, Member]
    await t.settle()
    for (const m of [a, b, c, d]) {
      expect(connectedTo(m)).toEqual(['a', 'b', 'c', 'd'].filter((id) => id !== m.id))
      expect(live(m)).toHaveLength(3)
      expect(m.micOpened).toBe(0)
      expect(m.state?.muted).toBe(true)
      expect(m.state?.canTalk).toBe(true)
      expect(Object.values(m.state!.peers).every((p) => p.muted && p.role === 'player')).toBe(true)
      expect(live(m).every((p) => p.transceivers.length === 1 && p.transceivers[0]!.direction === 'sendrecv')).toBe(true)
      expect(live(m).every((p) => p.transceivers[0]!.track === null)).toBe(true)
      expect(live(m).every((p) => p.iceServers[0]!.urls === 'stun:example.org')).toBe(true)
      // Every connection got the other side's candidates.
      expect(live(m).every((p) => p.candidates.length === 1)).toBe(true)
    }
    // One offer per pair, always from the player whose id sorts first.
    const offers = [a, b, c, d].flatMap((m) => m.sent.filter((s) => s.kind === 'offer').map((s) => `${m.id}>${s.to}`))
    expect(offers.sort()).toEqual(['a>b', 'a>c', 'a>d', 'b>c', 'b>d', 'c>d'])
  })

  it('unmuting opens the microphone and sends it to everyone; muting closes it; leaving lets go of it', async () => {
    const t = table(['a', 'b', 'c', 'd'])
    const [a, b, c] = ['a', 'b', 'c'].map((id) => t.join(id, 'player')) as [Member, Member, Member]
    await t.settle()
    expect(await b.room.setMuted(false)).toBe(false)
    await t.settle()
    expect(b.micOpened).toBe(1)
    expect(live(b).every((p) => p.transceivers[0]!.track?.enabled === true)).toBe(true)
    expect(a.state!.peers.b!.muted).toBe(false)
    expect(c.state!.peers.b!.muted).toBe(false)
    expect(a.state!.peers.c!.muted).toBe(true)

    // Muted means the microphone is closed, not just silenced.
    expect(await b.room.setMuted(true)).toBe(true)
    await t.settle()
    expect(b.micStopped).toBe(1)
    expect(live(b).every((p) => p.transceivers[0]!.track === null)).toBe(true)
    expect(a.state!.peers.b!.muted).toBe(true)

    // Quick taps are applied in order and end where the last one says.
    void b.room.setMuted(false)
    void b.room.setMuted(true)
    expect(await b.room.setMuted(false)).toBe(false)
    expect(b.micOpened - b.micStopped).toBe(1)
    await b.room.setMuted(true)
    expect(b.micOpened - b.micStopped).toBe(0)
    expect(b.state!.muted).toBe(true)

    // Someone who joins later gets the open microphone too.
    await b.room.setMuted(false)
    const d = t.join('d', 'player')
    await t.settle()
    expect(connectedTo(d)).toEqual(['a', 'b', 'c'])
    expect(d.state!.peers.b!.muted).toBe(false)
    expect(live(b)).toHaveLength(3)
    expect(live(b).every((p) => p.transceivers[0]!.track?.enabled === true)).toBe(true)

    const closed = b.micStopped
    b.room.stop()
    await t.settle()
    expect(b.micStopped).toBe(closed + 1)
    expect(live(b)).toHaveLength(0)
    expect(a.state!.peers.b).toBeUndefined()
    expect(connectedTo(a)).toEqual(['c', 'd'])
  })

  it('a refused microphone leaves you muted and says so', async () => {
    const t = table(['a', 'b'])
    const a = t.join('a', 'player', true)
    t.join('b', 'player')
    await t.settle()
    expect(await a.room.setMuted(false)).toBe(true)
    expect(a.state).toMatchObject({ muted: true, micError: true })
    expect(a.sent.some((s) => s.kind === 'state' && s.data.muted === false)).toBe(false)
  })

  it('a watcher listens only: never a microphone, never a sending direction, and nobody plays their sound', async () => {
    const t = table(['a', 'b'])
    const a = t.join('a', 'player')
    const b = t.join('b', 'player')
    const w = t.join('w', 'watcher')
    await t.settle()
    expect(connectedTo(w)).toEqual(['a', 'b'])
    expect(w.state).toMatchObject({ muted: true, canTalk: false })
    // The watcher's ends only receive; the players' ends towards the watcher only send.
    expect(live(w).map((p) => p.transceivers[0]!.direction)).toEqual(['recvonly', 'recvonly'])
    const toWatcher = (m: Member) => live(m).find((p) => /a=recvonly/.test(p.remote?.sdp ?? ''))!
    expect(toWatcher(a).transceivers[0]!.direction).toBe('sendonly')
    expect(toWatcher(b).transceivers[0]!.direction).toBe('sendonly')
    // The watcher hears both players; the players play each other only.
    expect(livePlaybacks(w)).toHaveLength(2)
    expect(livePlaybacks(a)).toHaveLength(1)
    expect(livePlaybacks(b)).toHaveLength(1)
    expect(a.state!.peers.w).toMatchObject({ role: 'watcher', muted: true })

    // Asking to unmute does nothing at all.
    expect(await w.room.setMuted(false)).toBe(true)
    await t.settle()
    expect(w.micOpened).toBe(0)
    expect(w.state!.muted).toBe(true)
    expect(w.sent.some((s) => s.kind === 'state')).toBe(false)
    expect(w.sent.some((s) => s.kind === 'offer')).toBe(false)
    expect(live(w).every((p) => p.transceivers[0]!.track === null)).toBe(true)

    // A player's open microphone does reach the watcher's connection.
    await a.room.setMuted(false)
    expect(toWatcher(a).transceivers[0]!.track?.enabled).toBe(true)
  })

  it('two watchers do not connect to each other', async () => {
    const t = table(['a'])
    t.join('a', 'player')
    const w1 = t.join('w1', 'watcher')
    const w2 = t.join('w2', 'watcher')
    await t.settle()
    expect(connectedTo(w1)).toEqual(['a'])
    expect(connectedTo(w2)).toEqual(['a'])
    expect(w1.state!.peers.w2).toBeUndefined()
  })

  it('a tampered watcher app gets nowhere: its offers and sending answers are ignored, its sound is never played', async () => {
    const t = table(['a', 'b'])
    const a = t.join('a', 'player')
    t.join('b', 'player')
    await t.settle()
    const before = a.peers.length

    // An offer stamped "watcher" (the server stamps it): never answered.
    t.inject({ from: 'x', role: 'watcher', to: 'a', kind: 'offer', data: { cid: 'evil', sdp: 'v=0\r\na=sendrecv\r\n' } })
    await t.settle()
    expect(a.peers.length).toBe(before)
    expect(a.sent.some((s) => s.to === 'x' && s.kind === 'answer')).toBe(false)

    // Claiming to be a player does not help when the table's seats say otherwise.
    t.inject({ from: 'x', role: 'player', to: null, kind: 'hello', data: { muted: false } })
    await t.settle()
    expect(a.state!.peers.x).toMatchObject({ role: 'watcher', muted: true })
    const toX = live(a).find((p) => p.transceivers[0]!.direction === 'sendonly')!
    expect(toX).toBeDefined()
    const cid = a.sent.find((s) => s.to === 'x' && s.kind === 'offer')!.data.cid
    // An answer that would send sound is dropped: the connection never completes.
    t.inject({ from: 'x', role: 'player', to: 'a', kind: 'answer', data: { cid, sdp: 'v=0\r\na=sendrecv\r\n' } })
    await t.settle()
    expect(toX.remote).toBeNull()
    expect(a.state!.peers.x!.connected).toBe(false)
    // Even a track that somehow arrives from them is switched off and not played.
    const track: TrackLike = { enabled: true }
    const played = livePlaybacks(a).length
    toX.emit('track', { track, streams: [] })
    expect(track.enabled).toBe(false)
    expect(livePlaybacks(a).length).toBe(played)
    // A proper listening answer is accepted, and still nothing of theirs is played.
    t.inject({ from: 'x', role: 'watcher', to: 'a', kind: 'answer', data: { cid, sdp: 'v=0\r\na=recvonly\r\n' } })
    await t.settle()
    expect(a.state!.peers.x!.connected).toBe(true)
    expect(livePlaybacks(a).length).toBe(played)
  })

  it('of two players only the one whose turn it is may offer', async () => {
    const t = table(['a', 'b'])
    const a = t.join('a', 'player')
    t.join('b', 'player')
    await t.settle()
    const before = a.peers.length
    // b sorts after a, so a offers; an offer from b is ignored.
    t.inject({ from: 'b', role: 'player', to: 'a', kind: 'offer', data: { cid: 'wrong-way', sdp: 'v=0\r\na=sendrecv\r\n' } })
    await t.settle()
    expect(a.peers.length).toBe(before)
    expect(connectedTo(a)).toEqual(['b'])
  })

  it('the speaker switch silences everyone on this device, including people who join later', async () => {
    const t = table(['a', 'b', 'c'])
    const a = t.join('a', 'player')
    t.join('b', 'player')
    await t.settle()
    a.room.setDeaf(true)
    expect(a.state!.deaf).toBe(true)
    expect(livePlaybacks(a).every((p) => !p.enabled)).toBe(true)
    t.join('c', 'player')
    await t.settle()
    expect(livePlaybacks(a)).toHaveLength(2)
    expect(livePlaybacks(a).every((p) => !p.enabled)).toBe(true)
    a.room.setDeaf(false)
    expect(livePlaybacks(a).every((p) => p.enabled)).toBe(true)
  })

  it('messages for someone else, from yourself, or before you joined are ignored', async () => {
    const t = table(['a', 'b'])
    const a = t.join('a', 'player')
    await t.settle()
    t.inject({ from: 'a', role: 'player', to: null, kind: 'hello', data: {} })
    t.inject({ from: 'b', role: 'player', to: 'c', kind: 'here', data: {} })
    await t.settle()
    expect(Object.keys(a.state!.peers)).toEqual([])
  })

  it('a dropped connection is offered again; a rejoining player starts afresh', async () => {
    const t = table(['a', 'b'])
    const a = t.join('a', 'player')
    const b = t.join('b', 'player')
    await t.settle()
    const first = live(a)[0]!
    b.room.start() // b reconnected and says hello again
    await t.settle()
    expect(first.closed).toBe(true)
    expect(live(a)).toHaveLength(1)
    expect(live(b)).toHaveLength(1)
    expect(connectedTo(a)).toEqual(['b'])
    expect(connectedTo(b)).toEqual(['a'])
  })

  it('shows who is speaking from the sound levels, never for someone muted', async () => {
    const t = table(['a', 'b'])
    const a = t.join('a', 'player')
    const b = t.join('b', 'player')
    await t.settle()
    live(a)[0]!.level = 0.4
    await a.room.pollLevels()
    // b is muted: whatever the level says, they are not shown as speaking.
    expect(a.state!.peers.b!.speaking).toBe(false)
    await b.room.setMuted(false)
    await t.settle()
    await a.room.pollLevels()
    expect(a.state!.peers.b!.speaking).toBe(true)
    expect(a.state!.speaking).toBe(false)
    live(b)[0]!.level = 0.5
    await b.room.pollLevels()
    expect(b.state!.speaking).toBe(true)
    live(a)[0]!.level = 0
    await a.room.pollLevels()
    expect(a.state!.peers.b!.speaking).toBe(false)
  })
})

describe('helpers', () => {
  it('sdpSends: only a listening description counts as not sending', () => {
    expect(sdpSends('a=recvonly')).toBe(false)
    expect(sdpSends('a=inactive')).toBe(false)
    expect(sdpSends('a=sendrecv')).toBe(true)
    expect(sdpSends('a=sendonly')).toBe(true)
    expect(sdpSends('a=recvonly\r\na=sendrecv')).toBe(true)
    expect(sdpSends('')).toBe(true)
    expect(sdpSends(undefined)).toBe(true)
  })

  it('levelOf reads the audio level from a stats report (a Map in browsers, a plain object elsewhere)', () => {
    const entries = {
      a: { type: 'inbound-rtp', kind: 'audio', audioLevel: 0.2 },
      b: { type: 'inbound-rtp', kind: 'video', audioLevel: 0.9 },
    }
    expect(levelOf(new Map(Object.entries(entries)), 'inbound-rtp')).toBe(0.2)
    expect(levelOf(entries, 'inbound-rtp')).toBe(0.2)
    expect(levelOf(entries, 'media-source')).toBe(0)
    expect(levelOf(null, 'inbound-rtp')).toBe(0)
  })
})

describe('what comes off the wire', () => {
  it('parseSignal accepts only well-formed messages', () => {
    expect(parseSignal({ from: 'a', role: 'player', to: null, kind: 'hello', data: { muted: true } })).toEqual({
      from: 'a',
      role: 'player',
      to: null,
      kind: 'hello',
      data: { muted: true },
    })
    expect(parseSignal({ from: 'a', role: 'watcher', kind: 'bye' })).toEqual({
      from: 'a',
      role: 'watcher',
      to: null,
      kind: 'bye',
      data: {},
    })
    expect(parseSignal({ from: 'a', role: 'owner', to: null, kind: 'hello' })).toBeNull()
    expect(parseSignal({ from: 'a', role: 'player', to: null, kind: 'shout' })).toBeNull()
    expect(parseSignal({ role: 'player', kind: 'hello' })).toBeNull()
    expect(parseSignal('hello')).toBeNull()
  })

  it("parseIceServers reads the function's answer and falls back to public STUN", () => {
    const turn = { urls: ['turn:turn.example:3478?transport=udp'], username: 'u', credential: 'c' }
    expect(parseIceServers({ ok: true, ice_servers: [{ urls: 'stun:stun.example:3478' }, turn] })).toEqual([
      { urls: ['stun:stun.example:3478'] },
      turn,
    ])
    expect(parseIceServers({ ok: true, ice_servers: [{ urls: ['https://nope'] }] })).toBe(DEFAULT_ICE_SERVERS)
    expect(parseIceServers({ ok: false, error: 'forbidden' })).toBe(DEFAULT_ICE_SERVERS)
    expect(parseIceServers(null)).toBe(DEFAULT_ICE_SERVERS)
  })
})
