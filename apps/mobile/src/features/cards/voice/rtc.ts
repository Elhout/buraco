import { setAudioModeAsync } from 'expo-audio'
import { NativeModules, Platform } from 'react-native'
import type { IceServer, Mic, PeerLike, Playback, RtcAdapter, TrackLike } from './voiceRoom'

// Voice on phones: react-native-webrtc. Its native half only exists in builds from version 1.2.0
// on; a build without it simply has no voice (the module is never loaded there).

type WebRtc = typeof import('react-native-webrtc')

const available = (NativeModules as { WebRTCModule?: unknown }).WebRTCModule != null
let loaded: WebRtc | null = null
const lib = (): WebRtc => {
  // Loaded on first use, never at start-up.
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  loaded ??= require('react-native-webrtc') as WebRtc
  return loaded
}

const adapter: RtcAdapter = {
  createPeer: (iceServers: readonly IceServer[]) => {
    const { RTCPeerConnection } = lib()
    return new RTCPeerConnection({
      iceServers: iceServers.map((s) => ({ ...s, urls: typeof s.urls === 'string' ? s.urls : [...s.urls] })),
    }) as unknown as PeerLike
  },
  getMic: async (): Promise<Mic> => {
    // Asks for the microphone permission the first time.
    const stream = await lib().mediaDevices.getUserMedia({ audio: true, video: false })
    const track = stream.getAudioTracks()[0]
    if (!track) throw new Error('no microphone')
    return {
      track: track as unknown as TrackLike,
      stop: () => {
        for (const t of stream.getTracks()) t.stop()
        stream.release()
      },
    }
  },
  // The phone plays incoming sound by itself; the speaker switch turns the track off and on.
  play: (trackEvent: unknown): Playback => {
    const track = (trackEvent as { track?: TrackLike }).track
    return {
      setEnabled: (on) => {
        if (track) track.enabled = on
      },
      stop: () => undefined,
    }
  },
}

/** The platform's WebRTC, or null in a build without it. */
export const rtc: RtcAdapter | null = available ? adapter : null

/** Table voice comes out of the loudspeaker (a call would otherwise use the earpiece). */
export const routeToSpeaker = (): void => {
  // Android only: there the phone treats voice as a call. (Not tried on a native iPhone build.)
  if (Platform.OS === 'android') void setAudioModeAsync({ shouldRouteThroughEarpiece: false }).catch(() => undefined)
}
