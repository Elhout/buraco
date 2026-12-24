import { Image, type ImageRef } from 'expo-image'
import { Platform } from 'react-native'

// Card face images (public domain, see assets/cards/README.md), by suit and rank (1 = ace).
// Static requires so the bundler includes every image.

export const CARD_FACES: Readonly<Record<string, number>> = {
  S1: require('../../../assets/cards/SA.png'),
  S2: require('../../../assets/cards/S2.png'),
  S3: require('../../../assets/cards/S3.png'),
  S4: require('../../../assets/cards/S4.png'),
  S5: require('../../../assets/cards/S5.png'),
  S6: require('../../../assets/cards/S6.png'),
  S7: require('../../../assets/cards/S7.png'),
  S8: require('../../../assets/cards/S8.png'),
  S9: require('../../../assets/cards/S9.png'),
  S10: require('../../../assets/cards/S10.png'),
  S11: require('../../../assets/cards/SJ.png'),
  S12: require('../../../assets/cards/SQ.png'),
  S13: require('../../../assets/cards/SK.png'),
  H1: require('../../../assets/cards/HA.png'),
  H2: require('../../../assets/cards/H2.png'),
  H3: require('../../../assets/cards/H3.png'),
  H4: require('../../../assets/cards/H4.png'),
  H5: require('../../../assets/cards/H5.png'),
  H6: require('../../../assets/cards/H6.png'),
  H7: require('../../../assets/cards/H7.png'),
  H8: require('../../../assets/cards/H8.png'),
  H9: require('../../../assets/cards/H9.png'),
  H10: require('../../../assets/cards/H10.png'),
  H11: require('../../../assets/cards/HJ.png'),
  H12: require('../../../assets/cards/HQ.png'),
  H13: require('../../../assets/cards/HK.png'),
  D1: require('../../../assets/cards/DA.png'),
  D2: require('../../../assets/cards/D2.png'),
  D3: require('../../../assets/cards/D3.png'),
  D4: require('../../../assets/cards/D4.png'),
  D5: require('../../../assets/cards/D5.png'),
  D6: require('../../../assets/cards/D6.png'),
  D7: require('../../../assets/cards/D7.png'),
  D8: require('../../../assets/cards/D8.png'),
  D9: require('../../../assets/cards/D9.png'),
  D10: require('../../../assets/cards/D10.png'),
  D11: require('../../../assets/cards/DJ.png'),
  D12: require('../../../assets/cards/DQ.png'),
  D13: require('../../../assets/cards/DK.png'),
  C1: require('../../../assets/cards/CA.png'),
  C2: require('../../../assets/cards/C2.png'),
  C3: require('../../../assets/cards/C3.png'),
  C4: require('../../../assets/cards/C4.png'),
  C5: require('../../../assets/cards/C5.png'),
  C6: require('../../../assets/cards/C6.png'),
  C7: require('../../../assets/cards/C7.png'),
  C8: require('../../../assets/cards/C8.png'),
  C9: require('../../../assets/cards/C9.png'),
  C10: require('../../../assets/cards/C10.png'),
  C11: require('../../../assets/cards/CJ.png'),
  C12: require('../../../assets/cards/CQ.png'),
  C13: require('../../../assets/cards/CK.png'),
}

export const CARD_BACKS = {
  red: require('../../../assets/cards/B2.png'),
  black: require('../../../assets/cards/B1.png'),
} as const satisfies Record<string, number>

// The first time a card shows, its picture is decoded and the card stays blank (white) for a
// moment: noticeable when a card is drawn or a morto taken. So every picture is decoded once, when a
// table opens, and cards show the decoded picture from then on.
const decoded = new Map<number, ImageRef>()
// Browser pictures held on to, so they stay decoded.
const kept: HTMLImageElement[] = []

/** A bundled picture's address in the web build (the bundler gives a path, or an object with one). */
const webUri = (source: unknown): string | null => {
  if (typeof source === 'string') return source
  if (typeof source === 'object' && source !== null) {
    const o = source as { uri?: unknown; default?: unknown }
    if (typeof o.uri === 'string') return o.uri
    if (typeof o.default === 'string') return o.default
  }
  return null
}
let preloading = false

/** Decodes every card picture (once per app run; call when a table opens). */
export function preloadCardImages(): void {
  if (preloading) return
  preloading = true
  const sources = [...Object.values(CARD_FACES), ...Object.values(CARD_BACKS)]
  if (Platform.OS === 'web') {
    // In a browser (the iPhone app is the web app) each picture is fetched and decoded ahead, and
    // kept, so the browser has it ready the moment a card turns up.
    if (typeof window === 'undefined' || typeof window.Image !== 'function') return
    for (const source of sources) {
      const uri = webUri(source)
      if (!uri) continue
      const img = new window.Image()
      img.decoding = 'async'
      img.src = uri
      void img.decode?.().catch(() => undefined)
      kept.push(img)
    }
    return
  }
  for (const source of sources) {
    Image.loadAsync(source)
      .then((ref) => decoded.set(source, ref))
      .catch(() => undefined)
  }
}

/** The decoded picture when it is ready, else the file (which then decodes as usual). */
export const cardSource = (source: number): ImageRef | number => decoded.get(source) ?? source
