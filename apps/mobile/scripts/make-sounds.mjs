// Writes the card table's sound effects into assets/sounds/ as small mono WAV files.
// Every sound is made here from sine tones and filtered noise (nothing recorded, nothing copied),
// so the files can be rebuilt at any time:  node scripts/make-sounds.mjs
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const RATE = 22050
const OUT = join(dirname(fileURLToPath(import.meta.url)), '..', 'assets', 'sounds')

// A fixed random sequence, so the files come out the same on every run.
let seed = 20261223
const random = () => {
  seed = (seed * 1664525 + 1013904223) >>> 0
  return seed / 0xffffffff
}

const buffer = (seconds) => new Float32Array(Math.ceil(seconds * RATE))

/** Adds filtered noise: a paper-like swish or tick. `low`/`high` are the band edges in Hz. */
function noise(out, at, seconds, { low = 400, high = 6000, gain = 0.5, attack = 0.004, sweep = 1 } = {}) {
  const start = Math.floor(at * RATE)
  const n = Math.floor(seconds * RATE)
  let lp = 0
  let hp = 0
  let prev = 0
  for (let i = 0; i < n && start + i < out.length; i++) {
    const p = i / n
    const white = random() * 2 - 1
    // One-pole low-pass, then one-pole high-pass; `sweep` slides the low-pass edge over the sound.
    const edge = high * (1 + (sweep - 1) * p)
    const a = 1 - Math.exp((-2 * Math.PI * edge) / RATE)
    lp += a * (white - lp)
    const b = Math.exp((-2 * Math.PI * low) / RATE)
    hp = b * (hp + lp - prev)
    prev = lp
    const env = Math.min(1, i / (attack * RATE)) * Math.pow(1 - p, 2)
    out[start + i] += hp * env * gain
  }
}

/** Adds a soft struck tone (a sine with a quick attack and a decaying tail, plus a quiet overtone). */
function tone(out, at, seconds, hz, { gain = 0.3, overtone = 0.25, decay = 5 } = {}) {
  const start = Math.floor(at * RATE)
  const n = Math.floor(seconds * RATE)
  for (let i = 0; i < n && start + i < out.length; i++) {
    const time = i / RATE
    const env = Math.min(1, i / (0.004 * RATE)) * Math.exp((-decay * time) / seconds) * Math.min(1, (n - i) / (0.01 * RATE))
    out[start + i] += (Math.sin(2 * Math.PI * hz * time) + overtone * Math.sin(2 * Math.PI * hz * 2.01 * time)) * env * gain
  }
}

/** A card touching the felt: a short dull tick with a little body. */
function tick(out, at, gain = 0.5) {
  noise(out, at, 0.035, { low: 900, high: 5200, gain, attack: 0.001 })
  tone(out, at, 0.04, 170, { gain: gain * 0.35, overtone: 0, decay: 7 })
}

/** A card sliding: a soft swish. */
function swish(out, at, seconds, gain = 0.4) {
  noise(out, at, seconds, { low: 1400, high: 3200, gain, attack: seconds * 0.35, sweep: 2.2 })
}

const NOTE = { C4: 261.63, E4: 329.63, G4: 392.0, A4: 440.0, C5: 523.25, D5: 587.33, E5: 659.25, G5: 783.99, C6: 1046.5, A3: 220.0, F4: 349.23, D4: 293.66 }

const sounds = {
  // Shuffle and deal: a riffle (many ticks running together), then cards landing one by one.
  deal: () => {
    const out = buffer(1.0)
    for (let i = 0; i < 26; i++) tick(out, 0.01 + i * 0.011 + random() * 0.004, 0.16 + random() * 0.1)
    noise(out, 0, 0.32, { low: 1800, high: 5000, gain: 0.18, attack: 0.05 })
    for (let i = 0; i < 8; i++) {
      swish(out, 0.36 + i * 0.07, 0.05, 0.22)
      tick(out, 0.4 + i * 0.07, 0.3)
    }
    return out
  },
  draw: () => {
    const out = buffer(0.16)
    swish(out, 0, 0.11, 0.5)
    tick(out, 0.1, 0.22)
    return out
  },
  place: () => {
    const out = buffer(0.12)
    swish(out, 0, 0.04, 0.2)
    tick(out, 0.035, 0.6)
    return out
  },
  meld: () => {
    const out = buffer(0.3)
    for (let i = 0; i < 3; i++) {
      swish(out, i * 0.075, 0.04, 0.2)
      tick(out, 0.03 + i * 0.075, 0.5)
    }
    return out
  },
  take: () => {
    const out = buffer(0.36)
    swish(out, 0, 0.28, 0.5)
    for (let i = 0; i < 4; i++) tick(out, 0.05 + i * 0.05, 0.22)
    tick(out, 0.29, 0.4)
    return out
  },
  morto: () => {
    const out = buffer(0.55)
    swish(out, 0, 0.2, 0.35)
    tone(out, 0.08, 0.22, NOTE.G4, { gain: 0.22 })
    tone(out, 0.22, 0.32, NOTE.C5, { gain: 0.24 })
    return out
  },
  buracoClean: () => {
    const out = buffer(0.9)
    ;[NOTE.C5, NOTE.E5, NOTE.G5, NOTE.C6].forEach((hz, i) => tone(out, i * 0.09, 0.55, hz, { gain: 0.2, decay: 4 }))
    return out
  },
  buracoDirty: () => {
    const out = buffer(0.7)
    ;[NOTE.G4, NOTE.C5, NOTE.E5].forEach((hz, i) => tone(out, i * 0.1, 0.45, hz, { gain: 0.2, decay: 5 }))
    return out
  },
  yourTurn: () => {
    const out = buffer(0.4)
    tone(out, 0, 0.18, NOTE.E5, { gain: 0.18, overtone: 0.1 })
    tone(out, 0.11, 0.28, NOTE.A4 * 2, { gain: 0.18, overtone: 0.1 })
    return out
  },
  handWon: () => {
    const out = buffer(0.95)
    ;[NOTE.G4, NOTE.C5, NOTE.E5].forEach((hz, i) => tone(out, i * 0.12, 0.3, hz, { gain: 0.2 }))
    ;[NOTE.C5, NOTE.E5, NOTE.G5].forEach((hz) => tone(out, 0.38, 0.55, hz, { gain: 0.13, decay: 4 }))
    return out
  },
  handLost: () => {
    const out = buffer(0.85)
    ;[NOTE.E4, NOTE.D4, NOTE.A3].forEach((hz, i) => tone(out, i * 0.17, 0.42, hz, { gain: 0.24, overtone: 0.12, decay: 4 }))
    return out
  },
  gameOver: () => {
    const out = buffer(1.5)
    ;[NOTE.C4, NOTE.E4, NOTE.G4, NOTE.C5, NOTE.E5].forEach((hz, i) => tone(out, i * 0.11, 0.35, hz, { gain: 0.18 }))
    ;[NOTE.C4, NOTE.G4, NOTE.C5, NOTE.E5, NOTE.G5].forEach((hz) => tone(out, 0.6, 0.88, hz, { gain: 0.1, decay: 3.5 }))
    return out
  },
}

function wav(samples) {
  // Never clip, and end in silence so nothing clicks.
  let peak = 0
  for (const s of samples) peak = Math.max(peak, Math.abs(s))
  const scale = peak > 0.89 ? 0.89 / peak : 1
  const fade = Math.floor(0.008 * RATE)
  const data = Buffer.alloc(44 + samples.length * 2)
  data.write('RIFF', 0)
  data.writeUInt32LE(36 + samples.length * 2, 4)
  data.write('WAVEfmt ', 8)
  data.writeUInt32LE(16, 16)
  data.writeUInt16LE(1, 20) // PCM
  data.writeUInt16LE(1, 22) // mono
  data.writeUInt32LE(RATE, 24)
  data.writeUInt32LE(RATE * 2, 28)
  data.writeUInt16LE(2, 32)
  data.writeUInt16LE(16, 34)
  data.write('data', 36)
  data.writeUInt32LE(samples.length * 2, 40)
  for (let i = 0; i < samples.length; i++) {
    const tail = Math.min(1, (samples.length - 1 - i) / fade)
    data.writeInt16LE(Math.round(samples[i] * scale * tail * 32767), 44 + i * 2)
  }
  return data
}

mkdirSync(OUT, { recursive: true })
for (const [name, make] of Object.entries(sounds)) {
  const file = wav(make())
  writeFileSync(join(OUT, `${name}.wav`), file)
  console.log(`${name}.wav  ${(file.length / 1024).toFixed(1)} KB`)
}
