import { Ionicons } from '@expo/vector-icons'
import { useRef } from 'react'
import { useTranslation } from 'react-i18next'
import { Pressable, StyleSheet, Text, View, useWindowDimensions } from 'react-native'
import Animated, { FadeIn, FadeOut } from 'react-native-reanimated'
import { font } from '@/theme/tokens'
import { setSoundEnabled, useSoundEnabled } from './sounds'
import { ON_FELT, ON_FELT_MUTED, type ZoneView } from './TableMelds'
import type { TableVoice } from './voice/useTableVoice'

/**
 * The table's sound button: one tap opens three plainly named switches, game sounds, the other
 * players' voices and your own microphone (online tables only; someone watching can only listen).
 */
/** Where the sound button is on screen (window points), so the panel opens under it. */
export interface SoundAnchor {
  readonly x: number
  readonly y: number
  readonly w: number
  readonly h: number
}

export function SoundButton({ voice, open, onPress }: { voice: TableVoice | null; open: boolean; onPress: (at: SoundAnchor) => void }) {
  const { t } = useTranslation('cards')
  const ref = useRef<ZoneView | null>(null)
  const soundOn = useSoundEnabled()
  // The icon shows at a glance whether anything is off.
  const allOn = soundOn && (!voice || !voice.deaf)
  return (
    <Pressable
      ref={(v) => {
        ref.current = v
      }}
      onPress={() => {
        if (ref.current) ref.current.measureInWindow((x, y, w, h) => onPress({ x, y, w, h }))
        else onPress({ x: 0, y: 0, w: 0, h: 0 })
      }}
      hitSlop={8}
      accessibilityRole="button"
      accessibilityState={{ expanded: open }}
      accessibilityLabel={t('sound.settings')}
      testID="sound-settings"
      style={[styles.button, open && styles.buttonOpen]}>
      <Ionicons name={allOn ? 'volume-high-outline' : 'volume-mute-outline'} size={18} color={allOn ? ON_FELT : ON_FELT_MUTED} />
    </Pressable>
  )
}

export function SoundPanel({ voice, at, onClose }: { voice: TableVoice | null; at: SoundAnchor; onClose: () => void }) {
  const { t, i18n } = useTranslation('cards')
  const soundOn = useSoundEnabled()
  const window = useWindowDimensions()
  // Under the button, kept on screen (placed in window points, so left to right whatever the language).
  const left = Math.max(8, Math.min(window.width - PANEL_W - 8, at.x + at.w / 2 - PANEL_W / 2))
  return (
    <View style={styles.layer}>
      {/* A tap anywhere else closes the panel. */}
      <Pressable style={StyleSheet.absoluteFill} onPress={onClose} accessibilityLabel={t('sound.close')} testID="sound-panel-backdrop" />
      <Animated.View
        entering={FadeIn.duration(120)}
        exiting={FadeOut.duration(100)}
        // Its rows follow the language again.
        style={[styles.panel, { left, top: at.y + at.h + 6, direction: i18n.dir() }]}
        testID="sound-panel">
        <Row
          icon={soundOn ? 'musical-notes' : 'musical-notes-outline'}
          label={t('sound.effects')}
          on={soundOn}
          onPress={() => setSoundEnabled(!soundOn)}
          testID="sound-toggle"
        />
        {voice ? (
          <>
            <Row
              icon={voice.deaf ? 'headset-outline' : 'headset'}
              label={t('sound.voices')}
              on={!voice.deaf}
              onPress={voice.toggleSpeaker}
              testID="voice-speaker"
            />
            {voice.canTalk ? (
              <Row
                icon={voice.muted ? 'mic-off' : 'mic'}
                label={t('sound.mic')}
                on={!voice.muted}
                onPress={voice.toggleMic}
                testID="voice-mic-switch"
              />
            ) : (
              <Text style={styles.note}>{t('voice.listenOnly')}</Text>
            )}
            {voice.connecting ? <Text style={styles.note}>{t('voice.connecting')}</Text> : null}
            {voice.micError ? <Text style={[styles.note, styles.error]}>{t('voice.micBlocked')}</Text> : null}
          </>
        ) : null}
      </Animated.View>
    </View>
  )
}

function Row({
  icon,
  label,
  on,
  onPress,
  testID,
}: {
  icon: keyof typeof Ionicons.glyphMap
  label: string
  on: boolean
  onPress: () => void
  testID: string
}) {
  const { t } = useTranslation('cards')
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="switch"
      accessibilityState={{ checked: on }}
      accessibilityLabel={label}
      testID={testID}
      style={styles.row}>
      <Ionicons name={icon} size={18} color={on ? '#F2C94C' : ON_FELT_MUTED} />
      <Text style={styles.label} numberOfLines={1}>
        {label}
      </Text>
      <View style={[styles.pill, on && styles.pillOn]}>
        <Text style={[styles.pillText, on && styles.pillTextOn]}>{t(on ? 'sound.on' : 'sound.off')}</Text>
      </View>
    </Pressable>
  )
}

const PANEL_W = 250

const styles = StyleSheet.create({
  layer: { position: 'absolute', top: 0, bottom: 0, left: 0, right: 0, direction: 'ltr' },
  button: {
    width: 32,
    height: 32,
    borderRadius: 16,
    alignItems: 'center',
    justifyContent: 'center',
  },
  buttonOpen: { backgroundColor: 'rgba(255,255,255,0.15)' },
  panel: {
    position: 'absolute',
    width: PANEL_W,
    padding: 8,
    gap: 4,
    borderRadius: 12,
    backgroundColor: '#123A29',
    borderWidth: 1,
    borderColor: 'rgba(242,201,76,0.45)',
    shadowColor: '#000',
    shadowOpacity: 0.35,
    shadowRadius: 10,
    shadowOffset: { width: 0, height: 4 },
    elevation: 12,
  },
  row: { flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 40, paddingHorizontal: 6, borderRadius: 8 },
  label: { flex: 1, color: ON_FELT, fontFamily: font.medium, fontSize: 14 },
  pill: {
    minWidth: 46,
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 10,
    alignItems: 'center',
    backgroundColor: 'rgba(0,0,0,0.3)',
  },
  pillOn: { backgroundColor: '#F2C94C' },
  pillText: { color: ON_FELT_MUTED, fontFamily: font.semibold, fontSize: 12 },
  pillTextOn: { color: '#123A29' },
  note: { color: ON_FELT_MUTED, fontFamily: font.regular, fontSize: 12, paddingHorizontal: 6 },
  error: { color: '#FFB4A9' },
})
