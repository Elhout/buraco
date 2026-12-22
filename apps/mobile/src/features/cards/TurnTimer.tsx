import { Ionicons } from '@expo/vector-icons'
import { useEffect, useRef, useState } from 'react'
import { StyleSheet, Text, View } from 'react-native'
import { font } from '@/theme/tokens'
import { formatNumber } from '@/lib/format'
import { secondsLeft } from './model'

/** After the deadline, wait this long before asking the server (clocks differ a little). */
const GRACE_MS = 1500
/** If the server says "not yet" (its clock is behind), ask again after this long. */
const RETRY_MS = 3000

/**
 * The turn countdown. When it runs out, `onTimeout` asks the server to have the computer play
 * the late player's turn (any player's app may ask; the server checks the time itself).
 */
export function TurnTimer({ deadline, onTimeout }: { deadline: string; onTimeout?: () => void }) {
  const [now, setNow] = useState(() => Date.now())
  const asked = useRef<{ deadline: string; at: number } | null>(null)
  useEffect(() => {
    const tick = setInterval(() => {
      const t = Date.now()
      setNow(t)
      const late = t - Date.parse(deadline) > GRACE_MS
      const last = asked.current
      if (late && onTimeout && (last?.deadline !== deadline || t - last.at > RETRY_MS)) {
        asked.current = { deadline, at: t }
        onTimeout()
      }
    }, 500)
    return () => clearInterval(tick)
  }, [deadline, onTimeout])
  const left = secondsLeft(deadline, now)
  const urgent = left <= 10
  return (
    <View style={[styles.pill, urgent && styles.urgent]} accessibilityRole="timer" accessibilityLabel={`${left}`}>
      <Ionicons name="timer-outline" size={15} color={urgent ? '#FFFFFF' : '#F2C94C'} />
      <Text style={[styles.text, urgent && styles.textUrgent]}>{formatNumber(left)}</Text>
    </View>
  )
}

const styles = StyleSheet.create({
  pill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: 'rgba(242,201,76,0.6)',
    minWidth: 52,
    justifyContent: 'center',
  },
  urgent: { backgroundColor: '#C0262D', borderColor: '#C0262D' },
  text: { color: '#F2C94C', fontFamily: font.score, fontSize: 16 },
  textUrgent: { color: '#FFFFFF' },
})
