// Screen orientation: the app stays upright, card tables turn sideways.
// The native module only exists in APKs built with expo-screen-orientation; older installs (and the
// web app, where browsers don't allow it) get null, and card tables then ask you to turn the phone.
import { requireOptionalNativeModule } from 'expo'
import { Platform } from 'react-native'

/** OrientationLock values from expo-screen-orientation. */
const PORTRAIT_UP = 3
const LANDSCAPE = 5

type NativeOrientation = { lockAsync: (lock: number) => Promise<void> }

const native: NativeOrientation | null =
  Platform.OS === 'web' ? null : requireOptionalNativeModule<NativeOrientation>('ExpoScreenOrientation')

/** Whether this install can turn the screen itself. */
export const canLockOrientation = native !== null

const lock = (value: number): void => {
  native?.lockAsync(value).catch(() => undefined)
}

export const lockPortrait = (): void => lock(PORTRAIT_UP)
export const lockLandscape = (): void => lock(LANDSCAPE)
