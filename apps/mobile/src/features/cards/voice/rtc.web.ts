import type { IceServer, Mic, PeerLike, Playback, RtcAdapter } from './voiceRoom'

// Voice in the browser: its own WebRTC and microphone access.

const hasWebRtc = typeof RTCPeerConnection !== 'undefined' && typeof navigator !== 'undefined' && !!navigator.mediaDevices?.getUserMedia

// Browsers may refuse to play sound before the page was touched: try again on the next touch.
const waiting = new Set<HTMLAudioElement>()
let listening = false
const retry = (): void => {
  for (const el of [...waiting]) {
    el.play().then(
      () => waiting.delete(el),
      () => undefined,
    )
  }
}
const playWhenAllowed = (el: HTMLAudioElement): void => {
  el.play().catch(() => {
    waiting.add(el)
    if (listening) return
    listening = true
    document.addEventListener('pointerdown', retry, true)
    document.addEventListener('keydown', retry, true)
  })
}

const adapter: RtcAdapter = {
  createPeer: (iceServers: readonly IceServer[]) =>
    new RTCPeerConnection({
      iceServers: iceServers.map((s) => ({ ...s, urls: typeof s.urls === 'string' ? s.urls : [...s.urls] })),
    }) as unknown as PeerLike,
  getMic: async (): Promise<Mic> => {
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
    })
    const track = stream.getAudioTracks()[0]
    if (!track) throw new Error('no microphone')
    return { track, stop: () => stream.getTracks().forEach((t) => t.stop()) }
  },
  play: (trackEvent: unknown): Playback => {
    const event = trackEvent as RTCTrackEvent
    const el = new Audio()
    el.autoplay = true
    el.srcObject = event.streams[0] ?? new MediaStream([event.track])
    playWhenAllowed(el)
    return {
      setEnabled: (on) => {
        el.muted = !on
      },
      stop: () => {
        waiting.delete(el)
        el.pause()
        el.srcObject = null
      },
    }
  },
}

/** The platform's WebRTC, or null where there is none (an old browser, or a page without https). */
export const rtc: RtcAdapter | null = hasWebRtc ? adapter : null

/** Nothing to do in a browser: sound already comes out of the speaker. */
export const routeToSpeaker = (): void => undefined
