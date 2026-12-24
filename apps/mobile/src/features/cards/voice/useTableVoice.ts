import type { cards } from '@buraco/shared'
import { useEffect, useRef, useState } from 'react'
import { rpc } from '@/lib/rpc'
import { supabase } from '@/lib/supabase'
import { routeToSpeaker, rtc } from './rtc'
import { type IceServer, type VoiceRole, type VoiceState, DEFAULT_ICE_SERVERS, VoiceRoom, parseIceServers, parseSignal } from './voiceRoom'

/** How a seat shows in voice: not there, muted, microphone open, or speaking right now. */
export type SeatVoice = 'off' | 'muted' | 'open' | 'speaking'

/** What the table needs to show and control voice. */
export interface TableVoice {
  readonly muted: boolean
  readonly deaf: boolean
  /** False for someone watching: they can listen, never talk. */
  readonly canTalk: boolean
  readonly micError: boolean
  readonly speaking: boolean
  readonly toggleMic: () => void
  readonly toggleSpeaker: () => void
  readonly seat: (seat: cards.Seat) => SeatVoice
}

const IDLE: VoiceState = { muted: true, deaf: false, canTalk: false, micError: false, speaking: false, peers: {} }
const LEVELS_MS = 400
const ICE_WAIT_MS = 4000

/** The servers for this table from the ice-servers function (TURN when the club set it up); public STUN if it does not answer in time. */
async function fetchIceServers(tableId: string): Promise<readonly IceServer[]> {
  const asked = supabase.functions.invoke('ice-servers', { body: { table_id: tableId } }).then(
    ({ data, error }) => (error ? DEFAULT_ICE_SERVERS : parseIceServers(data)),
    () => DEFAULT_ICE_SERVERS,
  )
  const late = new Promise<readonly IceServer[]>((resolve) => setTimeout(() => resolve(DEFAULT_ICE_SERVERS), ICE_WAIT_MS))
  return Promise.race([asked, late])
}

/**
 * Live voice at an online table. Joins when the table opens with the microphone muted (nothing is
 * recorded and no permission is asked until you unmute) and the others audible. Signalling goes
 * through `card_voice_signal` and comes back on the table's private Realtime topic, which only its
 * players and watchers can join. Null where the device has no WebRTC (voice simply is not offered).
 */
export function useTableVoice({
  tableId,
  me,
  role,
  seats,
  enabled,
}: {
  tableId: string
  me: string
  role: VoiceRole | null
  seats: readonly { readonly seat: cards.Seat; readonly userId: string }[]
  enabled: boolean
}): TableVoice | null {
  const [state, setState] = useState<VoiceState>(IDLE)
  const room = useRef<VoiceRoom | null>(null)
  const seated = useRef(seats)
  useEffect(() => {
    seated.current = seats
  })
  const on = enabled && rtc !== null && role !== null && tableId !== '' && me !== ''

  useEffect(() => {
    if (!on || !rtc || !role) return
    let disposed = false
    let voice: VoiceRoom | null = null
    let levels: ReturnType<typeof setInterval> | null = null
    const channel = supabase.channel(`card-voice:${tableId}`, { config: { private: true } })
    const adapter = rtc
    void (async () => {
      const iceServers = await fetchIceServers(tableId)
      if (disposed) return
      voice = new VoiceRoom({
        me,
        role,
        rtc: adapter,
        iceServers,
        isPlayer: (userId) => seated.current.some((s) => s.userId === userId),
        send: (to, kind, data) =>
          // The generated types have no nullable arguments; "to nobody in particular" is null.
          rpc('card_voice_signal', { p_table_id: tableId, p_to: to as string, p_kind: kind, p_data: data as never }).then(() => undefined),
        onChange: (next) => {
          if (!disposed) setState(next)
        },
      })
      room.current = voice
      routeToSpeaker()
      channel.on('broadcast', { event: 'signal' }, ({ payload }) => {
        const msg = parseSignal(payload)
        if (msg) voice?.handle(msg)
      })
      // Private topics check who you are when you join.
      await supabase.realtime.setAuth().catch(() => undefined)
      if (disposed) return
      // Every (re)connection says hello again, so the others reconnect to you.
      channel.subscribe((status) => {
        if (!disposed && status === 'SUBSCRIBED') voice?.start()
      })
      levels = setInterval(() => void voice?.pollLevels(), LEVELS_MS)
    })()
    return () => {
      disposed = true
      if (levels) clearInterval(levels)
      voice?.stop()
      room.current = null
      void supabase.removeChannel(channel)
      setState(IDLE)
    }
  }, [on, tableId, me, role])

  if (!on) return null
  return {
    muted: state.muted,
    deaf: state.deaf,
    canTalk: role === 'player',
    micError: state.micError,
    speaking: state.speaking,
    toggleMic: () => void room.current?.setMuted(!state.muted),
    toggleSpeaker: () => room.current?.setDeaf(!state.deaf),
    seat: (seat) => {
      const userId = seats.find((s) => s.seat === seat)?.userId
      if (!userId) return 'off'
      if (userId === me) return role !== 'player' ? 'off' : state.muted ? 'muted' : state.speaking ? 'speaking' : 'open'
      const peer = state.peers[userId]
      if (!peer || peer.role !== 'player' || !peer.connected) return 'off'
      return peer.muted ? 'muted' : peer.speaking ? 'speaking' : 'open'
    },
  }
}
