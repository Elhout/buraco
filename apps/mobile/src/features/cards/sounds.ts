import { type AudioPlayer, createAudioPlayer } from 'expo-audio'
import { useSyncExternalStore } from 'react'
import { kv } from '@/lib/kv'
import type { SoundName } from './motion'

// The table's sound effects (our own, made by scripts/make-sounds.mjs; see assets/sounds/README.md).
// Static requires so the bundler includes every file.
const FILES: Readonly<Record<SoundName, number>> = {
  deal: require('../../../assets/sounds/deal.wav'),
  draw: require('../../../assets/sounds/draw.wav'),
  place: require('../../../assets/sounds/place.wav'),
  meld: require('../../../assets/sounds/meld.wav'),
  take: require('../../../assets/sounds/take.wav'),
  morto: require('../../../assets/sounds/morto.wav'),
  buracoClean: require('../../../assets/sounds/buracoClean.wav'),
  buracoDirty: require('../../../assets/sounds/buracoDirty.wav'),
  yourTurn: require('../../../assets/sounds/yourTurn.wav'),
  handWon: require('../../../assets/sounds/handWon.wav'),
  handLost: require('../../../assets/sounds/handLost.wav'),
  gameOver: require('../../../assets/sounds/gameOver.wav'),
}

const KEY = 'cards.sound'
const VOLUME = 0.7

// Sounds are on until the player turns them off; the choice stays on this device.
let enabled = ((): boolean => {
  try {
    return kv.getItemSync(KEY) !== 'off'
  } catch {
    return true
  }
})()
const listeners = new Set<() => void>()

export function setSoundEnabled(on: boolean): void {
  enabled = on
  try {
    kv.setItemSync(KEY, on ? 'on' : 'off')
  } catch {
    // Not saved: the choice still holds until the app closes.
  }
  for (const l of listeners) l()
}

const subscribe = (l: () => void): (() => void) => {
  listeners.add(l)
  return () => listeners.delete(l)
}

/** Whether table sounds are on (shared by every table screen). */
export const useSoundEnabled = (): boolean =>
  useSyncExternalStore(
    subscribe,
    () => enabled,
    () => enabled,
  )

// One loaded player per sound, kept while a table is open, so a move never waits for a file.
let players: Partial<Record<SoundName, AudioPlayer>> = {}
let users = 0

/** Loads every sound (call when a table opens); the returned function lets go of them again. */
export function preloadSounds(): () => void {
  users++
  if (users === 1) {
    for (const name of Object.keys(FILES) as SoundName[]) {
      try {
        const player = createAudioPlayer(FILES[name])
        player.volume = VOLUME
        players[name] = player
      } catch {
        // No audio on this device or build: the table simply stays silent.
      }
    }
  }
  return () => {
    users--
    if (users > 0) return
    for (const player of Object.values(players)) {
      try {
        player.remove()
      } catch {
        // Already gone.
      }
    }
    players = {}
  }
}

/** Plays a sound from its start, without waiting for it; silent when sounds are off. */
export function playSound(name: SoundName): void {
  if (!enabled) return
  const player = players[name]
  if (!player) return
  try {
    // A browser refuses sound before the first tap on the page; that is fine.
    void Promise.resolve(player.seekTo(0))
      .then(() => player.play())
      .catch(() => undefined)
  } catch {
    // A sound must never get in the way of a move.
  }
}
