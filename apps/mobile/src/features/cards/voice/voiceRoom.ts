/**
 * Table voice chat: one small peer-to-peer mesh per online table (at most four players, plus
 * watchers who only listen). This file is the whole protocol and holds no platform code: the
 * WebRTC objects and the signalling channel are handed in, so it runs the same on phones, in the
 * browser and in tests.
 *
 * Rules it keeps, whatever the screen does:
 * - Your microphone starts muted, is only opened when you unmute and is closed again when you mute.
 * - A watcher never opens a microphone and never sends sound: towards a watcher a player's
 *   connection only sends, a watcher's own connections only receive, and a player's app never
 *   plays anything that comes from someone who is not seated. (The server refuses the same
 *   things in `card_voice_signal`.)
 * - Watchers do not connect to each other.
 */
export type VoiceRole = 'player' | 'watcher'
export type SignalKind = 'hello' | 'here' | 'offer' | 'answer' | 'ice' | 'state' | 'bye'

/** A signalling message as the server hands it out: `from` and `role` are set by the server. */
export interface SignalMessage {
  readonly from: string
  readonly role: VoiceRole
  readonly to: string | null
  readonly kind: SignalKind
  readonly data: Readonly<Record<string, unknown>>
}

export interface IceServer {
  readonly urls: string | readonly string[]
  readonly username?: string
  readonly credential?: string
}

export type Direction = 'sendrecv' | 'sendonly' | 'recvonly' | 'inactive'

export interface TrackLike {
  enabled: boolean
  stop?: () => void
}
export interface SessionDescriptionLike {
  readonly type: string
  readonly sdp?: string
}
export interface TransceiverLike {
  direction: string
  readonly sender: { replaceTrack: (track: TrackLike | null) => Promise<void> }
}
/** The part of RTCPeerConnection the room uses (browsers and react-native-webrtc both have it). */
export interface PeerLike {
  readonly connectionState: string
  addTransceiver: (kind: 'audio', init: { direction: Direction }) => TransceiverLike
  getTransceivers: () => TransceiverLike[]
  createOffer: () => Promise<SessionDescriptionLike>
  createAnswer: () => Promise<SessionDescriptionLike>
  setLocalDescription: (d: SessionDescriptionLike) => Promise<void>
  setRemoteDescription: (d: SessionDescriptionLike) => Promise<void>
  addIceCandidate: (c: Record<string, unknown>) => Promise<void>
  addEventListener: (type: 'icecandidate' | 'track' | 'connectionstatechange', listener: (event: unknown) => void) => void
  getStats: () => Promise<unknown>
  close: () => void
}
/** Remote sound being played. */
export interface Playback {
  setEnabled: (on: boolean) => void
  stop: () => void
}
export interface Mic {
  readonly track: TrackLike
  stop: () => void
}
/** What the platform provides (see rtc.ts / rtc.web.ts). */
export interface RtcAdapter {
  createPeer: (iceServers: readonly IceServer[]) => PeerLike
  /** Asks for the microphone (the system prompts the first time). */
  getMic: () => Promise<Mic>
  /** Plays what a `track` event brought. */
  play: (trackEvent: unknown) => Playback
}

export interface PeerState {
  readonly role: VoiceRole
  /** Their microphone is muted (always true for a watcher). */
  readonly muted: boolean
  readonly connected: boolean
  readonly speaking: boolean
}

export interface VoiceState {
  readonly muted: boolean
  /** The others' sound is off on this device. */
  readonly deaf: boolean
  /** Watchers cannot talk. */
  readonly canTalk: boolean
  /** The microphone could not be opened (permission refused, or none on this device). */
  readonly micError: boolean
  readonly speaking: boolean
  readonly peers: Readonly<Record<string, PeerState>>
}

export interface VoiceRoomOptions {
  readonly me: string
  readonly role: VoiceRole
  readonly rtc: RtcAdapter
  readonly iceServers: readonly IceServer[]
  /** Sends a signalling message through the server (which stamps who sent it). */
  readonly send: (to: string | null, kind: SignalKind, data: Record<string, unknown>) => Promise<void>
  /** Whether this user is seated at the table, from the table's own seats (never from a message). */
  readonly isPlayer: (userId: string) => boolean
  readonly onChange: (state: VoiceState) => void
}

interface Peer {
  readonly id: string
  role: VoiceRole
  muted: boolean
  speaking: boolean
  pc: PeerLike | null
  /** Names one connection attempt: late messages from an earlier attempt are dropped. */
  cid: string | null
  remoteSet: boolean
  transceiver: TransceiverLike | null
  playback: Playback | null
  pendingIce: Record<string, unknown>[]
  outIce: Record<string, unknown>[]
  outTimer: ReturnType<typeof setTimeout> | null
  retries: number
  retryTimer: ReturnType<typeof setTimeout> | null
}

/** Louder than this counts as speaking (WebRTC audio levels run from 0 to 1). */
const SPEAKING_LEVEL = 0.012
const ICE_BATCH_MS = 120
const MAX_RETRIES = 3
const RETRY_MS = 2000

/** Whether an SDP would send sound (a watcher's must not). */
export const sdpSends = (sdp: unknown): boolean =>
  typeof sdp !== 'string' || /a=(sendrecv|sendonly)/.test(sdp) || !/a=(recvonly|inactive)/.test(sdp)

let counter = 0
const newId = (): string => `${Date.now().toString(36)}-${(counter++).toString(36)}-${Math.floor(Math.random() * 1e9).toString(36)}`

export class VoiceRoom {
  private readonly o: VoiceRoomOptions
  private readonly peers = new Map<string, Peer>()
  private mic: Mic | null = null
  private muted = true
  private deaf = false
  private micError = false
  private speaking = false
  private stopped = false
  private started = false
  private micQueue: Promise<boolean> = Promise.resolve(true)

  constructor(options: VoiceRoomOptions) {
    this.o = options
  }

  get state(): VoiceState {
    const peers: Record<string, PeerState> = {}
    for (const p of this.peers.values()) {
      peers[p.id] = {
        role: p.role,
        muted: p.role === 'watcher' || p.muted,
        connected: p.pc?.connectionState === 'connected',
        speaking: p.speaking,
      }
    }
    return {
      muted: this.muted,
      deaf: this.deaf,
      canTalk: this.o.role === 'player',
      micError: this.micError,
      speaking: this.speaking,
      peers,
    }
  }

  /** Joins: tells everyone at the table you are here (muted). Call again after a reconnect. */
  start(): void {
    if (this.stopped) return
    // After a reconnect everyone starts afresh with you, so do the same with them.
    for (const p of this.peers.values()) this.closePeer(p)
    this.started = true
    this.signal(null, 'hello', { muted: this.muted })
    this.changed()
  }

  /** Leaves: closes every connection and lets go of the microphone. */
  stop(): void {
    if (this.stopped) return
    this.stopped = true
    if (this.started) this.signal(null, 'bye', {})
    for (const p of this.peers.values()) this.closePeer(p)
    this.peers.clear()
    this.mic?.stop()
    this.mic = null
  }

  /**
   * Mutes or unmutes your microphone. Unmuting opens the microphone (the system asks for permission
   * the first time); muting closes it again, so nothing is recorded while you are muted. A watcher
   * stays muted whatever is asked. Returns whether you are muted now.
   */
  setMuted(muted: boolean): Promise<boolean> {
    // One change at a time, in the order asked.
    const next = this.micQueue.then(() => this.applyMuted(muted))
    this.micQueue = next.catch(() => true)
    return next
  }

  private async applyMuted(muted: boolean): Promise<boolean> {
    if (this.stopped || this.o.role !== 'player') return true
    if (muted === this.muted) return muted
    if (muted) {
      const mic = this.mic
      this.mic = null
      this.muted = true
      this.speaking = false
      for (const p of this.peers.values()) void p.transceiver?.sender.replaceTrack(null).catch(() => undefined)
      mic?.stop()
    } else {
      let mic: Mic
      try {
        mic = await this.o.rtc.getMic()
      } catch {
        this.micError = true
        this.changed()
        return true
      }
      if (this.stopped) {
        mic.stop()
        return true
      }
      mic.track.enabled = true
      this.mic = mic
      this.micError = false
      this.muted = false
      for (const p of this.peers.values()) void p.transceiver?.sender.replaceTrack(mic.track).catch(() => undefined)
    }
    this.signal(null, 'state', { muted })
    this.changed()
    return muted
  }

  /** Turns the others' sound off or on, on this device only. */
  setDeaf(deaf: boolean): void {
    this.deaf = deaf
    for (const p of this.peers.values()) p.playback?.setEnabled(!deaf)
    this.changed()
  }

  /** A signalling message from the table's topic. */
  handle(msg: SignalMessage): void {
    if (this.stopped || !this.started) return
    if (msg.from === this.o.me) return
    if (msg.to !== null && msg.to !== this.o.me) return
    // A player is someone the server calls a player and the table's seats list as one.
    const role: VoiceRole = msg.role === 'player' && this.o.isPlayer(msg.from) ? 'player' : 'watcher'
    // Watchers do not connect to each other.
    if (role === 'watcher' && this.o.role === 'watcher') return
    const data = msg.data ?? {}
    switch (msg.kind) {
      case 'hello': {
        // They (re)joined: start afresh with them.
        const old = this.peers.get(msg.from)
        if (old) this.closePeer(old)
        const p = this.peer(msg.from, role)
        p.muted = data.muted !== false
        this.signal(msg.from, 'here', { muted: this.muted })
        if (this.offers(p)) void this.offer(p)
        break
      }
      case 'here': {
        const p = this.peer(msg.from, role)
        p.muted = data.muted !== false
        if (this.offers(p) && !p.pc) void this.offer(p)
        break
      }
      case 'state': {
        const p = this.peers.get(msg.from)
        if (p) {
          p.muted = data.muted !== false
          if (p.muted) p.speaking = false
        }
        break
      }
      case 'bye': {
        const p = this.peers.get(msg.from)
        if (p) {
          this.closePeer(p)
          this.peers.delete(msg.from)
        }
        break
      }
      case 'offer': {
        const p = this.peer(msg.from, role)
        // Only the side whose turn it is to offer may: a watcher never, and of two players one.
        if (this.offers(p) || role !== 'player') return
        void this.answer(p, data)
        break
      }
      case 'answer': {
        const p = this.peers.get(msg.from)
        if (!p?.pc || p.cid !== data.cid || p.remoteSet || !this.offers(p)) return
        // Someone who is not seated may only receive.
        if (p.role !== 'player' && sdpSends(data.sdp)) return
        const pc = p.pc
        void pc
          .setRemoteDescription({ type: 'answer', sdp: String(data.sdp ?? '') })
          .then(() => {
            if (p.pc !== pc) return
            p.remoteSet = true
            this.flushIce(p)
          })
          .catch(() => this.failed(p, pc))
        break
      }
      case 'ice': {
        const p = this.peers.get(msg.from)
        if (!p) return
        const list = Array.isArray(data.candidates) ? (data.candidates as Record<string, unknown>[]) : []
        // Candidates can overtake the offer they belong to: keep them until it is here.
        if (!p.pc || p.cid !== data.cid) {
          if (!this.offers(p)) p.pendingIce = [...p.pendingIce, ...list.map((c) => ({ ...c, cid: data.cid }))].slice(-60)
          return
        }
        if (p.remoteSet) for (const c of list) void p.pc.addIceCandidate(c).catch(() => undefined)
        else p.pendingIce.push(...list.map((c) => ({ ...c, cid: data.cid })))
        break
      }
    }
    this.changed()
  }

  /** Reads the sound levels (call a few times a second) to show who is speaking. */
  async pollLevels(): Promise<void> {
    if (this.stopped) return
    let dirty = false
    for (const p of [...this.peers.values()]) {
      const pc = p.pc
      if (!pc || pc.connectionState !== 'connected' || p.role !== 'player') continue
      const level = levelOf(await pc.getStats().catch(() => null), 'inbound-rtp')
      const speaking = !p.muted && level > SPEAKING_LEVEL
      if (speaking !== p.speaking) {
        p.speaking = speaking
        dirty = true
      }
    }
    // Your own level comes from any connection that carries your microphone.
    let mine = 0
    if (!this.muted && this.mic) {
      for (const p of this.peers.values()) {
        if (p.pc?.connectionState !== 'connected') continue
        mine = levelOf(await p.pc.getStats().catch(() => null), 'media-source')
        break
      }
    }
    const speaking = mine > SPEAKING_LEVEL
    if (speaking !== this.speaking) {
      this.speaking = speaking
      dirty = true
    }
    if (dirty && !this.stopped) this.changed()
  }

  // ---------------------------------------------------------------- internals

  private changed(): void {
    if (!this.stopped) this.o.onChange(this.state)
  }

  private signal(to: string | null, kind: SignalKind, data: Record<string, unknown>): void {
    void this.o.send(to, kind, data).catch(() => undefined)
  }

  private peer(id: string, role: VoiceRole): Peer {
    let p = this.peers.get(id)
    if (!p) {
      p = {
        id,
        role,
        muted: true,
        speaking: false,
        pc: null,
        cid: null,
        remoteSet: false,
        transceiver: null,
        playback: null,
        pendingIce: [],
        outIce: [],
        outTimer: null,
        retries: 0,
        retryTimer: null,
      }
      this.peers.set(id, p)
    }
    p.role = role
    return p
  }

  /** Whether this side makes the offer: players offer to watchers, and of two players the one whose id sorts first. */
  private offers(p: Peer): boolean {
    if (this.o.role === 'watcher') return false
    if (p.role === 'watcher') return true
    return this.o.me < p.id
  }

  /** The sound direction of my end of the connection with this peer. */
  private direction(p: Peer): Direction {
    if (this.o.role === 'watcher') return 'recvonly'
    return p.role === 'watcher' ? 'sendonly' : 'sendrecv'
  }

  private closePeer(p: Peer): void {
    if (p.outTimer) clearTimeout(p.outTimer)
    if (p.retryTimer) clearTimeout(p.retryTimer)
    p.outTimer = null
    p.retryTimer = null
    p.outIce = []
    p.pendingIce = []
    p.playback?.stop()
    p.playback = null
    p.transceiver = null
    p.remoteSet = false
    p.speaking = false
    const pc = p.pc
    p.pc = null
    p.cid = null
    try {
      pc?.close()
    } catch {
      // Already closed.
    }
  }

  private connect(p: Peer, cid: string): PeerLike {
    const keep = p.pendingIce
    this.closePeer(p)
    p.pendingIce = keep.filter((c) => c.cid === cid)
    const pc = this.o.rtc.createPeer(this.o.iceServers)
    p.pc = pc
    p.cid = cid
    pc.addEventListener('icecandidate', (event) => {
      const candidate = (event as { candidate?: { toJSON?: () => Record<string, unknown> } | null }).candidate
      if (!candidate || p.pc !== pc) return
      p.outIce.push(typeof candidate.toJSON === 'function' ? candidate.toJSON() : { ...(candidate as Record<string, unknown>) })
      // A burst of candidates goes out as one message.
      p.outTimer ??= setTimeout(() => {
        p.outTimer = null
        if (p.pc !== pc || p.outIce.length === 0) return
        const candidates = p.outIce
        p.outIce = []
        this.signal(p.id, 'ice', { cid, candidates })
      }, ICE_BATCH_MS)
    })
    pc.addEventListener('track', (event) => {
      if (p.pc !== pc) return
      // Never play what comes from someone who is not seated at the table.
      if (p.role !== 'player') {
        const track = (event as { track?: TrackLike }).track
        if (track) track.enabled = false
        return
      }
      p.playback?.stop()
      p.playback = this.o.rtc.play(event)
      p.playback.setEnabled(!this.deaf)
    })
    pc.addEventListener('connectionstatechange', () => {
      if (p.pc !== pc) return
      if (pc.connectionState === 'connected') p.retries = 0
      if (pc.connectionState === 'failed') this.failed(p, pc)
      this.changed()
    })
    return pc
  }

  /** The connection broke: the offering side tries again a few times. */
  private failed(p: Peer, pc: PeerLike): void {
    if (p.pc !== pc || this.stopped) return
    this.closePeer(p)
    if (this.offers(p) && p.retries < MAX_RETRIES) {
      p.retries++
      p.retryTimer = setTimeout(() => {
        p.retryTimer = null
        if (!this.stopped && this.peers.get(p.id) === p && !p.pc) void this.offer(p)
      }, RETRY_MS)
    }
    this.changed()
  }

  private async offer(p: Peer): Promise<void> {
    const cid = newId()
    const pc = this.connect(p, cid)
    try {
      p.transceiver = pc.addTransceiver('audio', { direction: this.direction(p) })
      if (this.mic) await p.transceiver.sender.replaceTrack(this.mic.track)
      const offer = await pc.createOffer()
      await pc.setLocalDescription(offer)
      if (p.pc !== pc) return
      this.signal(p.id, 'offer', { cid, sdp: offer.sdp ?? '' })
    } catch {
      this.failed(p, pc)
    }
  }

  private async answer(p: Peer, data: Readonly<Record<string, unknown>>): Promise<void> {
    const cid = typeof data.cid === 'string' ? data.cid : newId()
    const pc = this.connect(p, cid)
    try {
      await pc.setRemoteDescription({ type: 'offer', sdp: String(data.sdp ?? '') })
      if (p.pc !== pc) return
      const transceiver = pc.getTransceivers()[0] ?? null
      p.transceiver = transceiver
      if (transceiver) {
        transceiver.direction = this.direction(p)
        if (this.mic && this.o.role === 'player') await transceiver.sender.replaceTrack(this.mic.track)
      }
      p.remoteSet = true
      const answer = await pc.createAnswer()
      await pc.setLocalDescription(answer)
      if (p.pc !== pc) return
      this.signal(p.id, 'answer', { cid, sdp: answer.sdp ?? '' })
      this.flushIce(p)
    } catch {
      this.failed(p, pc)
    }
  }

  private flushIce(p: Peer): void {
    const pc = p.pc
    if (!pc) return
    const mine = p.pendingIce.filter((c) => c.cid === p.cid)
    p.pendingIce = []
    for (const c of mine) {
      const candidate = { ...c }
      delete candidate.cid
      void pc.addIceCandidate(candidate).catch(() => undefined)
    }
  }
}

/** The loudest audio level in a stats report for one kind of entry (0 when there is none). */
export function levelOf(report: unknown, type: 'inbound-rtp' | 'media-source'): number {
  let level = 0
  const read = (entry: unknown): void => {
    if (typeof entry !== 'object' || entry === null) return
    const e = entry as { type?: unknown; kind?: unknown; mediaType?: unknown; audioLevel?: unknown }
    if (e.type !== type || (e.kind ?? e.mediaType) !== 'audio' || typeof e.audioLevel !== 'number') return
    level = Math.max(level, e.audioLevel)
  }
  if (!report) return 0
  const r = report as { forEach?: (fn: (entry: unknown) => void) => void }
  if (typeof r.forEach === 'function') r.forEach(read)
  else if (typeof report === 'object') for (const entry of Object.values(report as Record<string, unknown>)) read(entry)
  return level
}

const KINDS: readonly SignalKind[] = ['hello', 'here', 'offer', 'answer', 'ice', 'state', 'bye']

/** Reads a message off the table's topic; null for anything that is not one. */
export function parseSignal(payload: unknown): SignalMessage | null {
  if (typeof payload !== 'object' || payload === null) return null
  const p = payload as Record<string, unknown>
  if (typeof p.from !== 'string' || (p.role !== 'player' && p.role !== 'watcher')) return null
  if (p.to !== null && p.to !== undefined && typeof p.to !== 'string') return null
  if (typeof p.kind !== 'string' || !KINDS.includes(p.kind as SignalKind)) return null
  const data = typeof p.data === 'object' && p.data !== null && !Array.isArray(p.data) ? (p.data as Record<string, unknown>) : {}
  return { from: p.from, role: p.role, to: (p.to as string | null | undefined) ?? null, kind: p.kind as SignalKind, data }
}

/** Public STUN, used until (or unless) the server sends its own list. */
export const DEFAULT_ICE_SERVERS: readonly IceServer[] = [{ urls: ['stun:stun.cloudflare.com:3478', 'stun:stun.l.google.com:19302'] }]

/** The ICE servers in the ice-servers function's answer, or the default when it has none. */
export function parseIceServers(body: unknown): readonly IceServer[] {
  const list = typeof body === 'object' && body !== null ? (body as { ice_servers?: unknown }).ice_servers : null
  if (!Array.isArray(list)) return DEFAULT_ICE_SERVERS
  const servers = list.flatMap((raw): IceServer[] => {
    if (typeof raw !== 'object' || raw === null) return []
    const s = raw as Record<string, unknown>
    const urls = (typeof s.urls === 'string' ? [s.urls] : Array.isArray(s.urls) ? s.urls : []).filter(
      (u): u is string => typeof u === 'string' && /^(stun|turns?):/.test(u),
    )
    if (urls.length === 0) return []
    return typeof s.username === 'string' && typeof s.credential === 'string'
      ? [{ urls, username: s.username, credential: s.credential }]
      : [{ urls }]
  })
  return servers.length > 0 ? servers : DEFAULT_ICE_SERVERS
}
