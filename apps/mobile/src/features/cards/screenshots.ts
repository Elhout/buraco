import { useQuery } from '@tanstack/react-query'
import { requireOptionalNativeModule } from 'expo'
import { useEffect, useState } from 'react'
import { Platform } from 'react-native'
import { qk } from '@/lib/queryKeys'
import { useRealtimeInvalidate } from '@/lib/realtime'
import { rpc } from '@/lib/rpc'
import { supabase } from '@/lib/supabase'
import { type ScreenshotNotice, SCREENSHOT_NOTICE_MS, newestSince } from './model'

/**
 * Tells the table when this phone takes a screenshot (Android and iPhone apps; a browser cannot
 * know). Android 14 and later report it by themselves; older Androids only do after allowing
 * access to photos, which is asked once here.
 */
export function useReportScreenshots(tableId: string, enabled: boolean): void {
  useEffect(() => {
    if (!enabled || Platform.OS === 'web' || tableId === '') return
    let sub: { remove: () => void } | null = null
    let disposed = false
    void (async () => {
      try {
        // Only builds from 1.2.0 on have the native half; the library is loaded only where it exists.
        if (!requireOptionalNativeModule('ExpoScreenCapture')) return
        // eslint-disable-next-line @typescript-eslint/no-require-imports
        const ScreenCapture = require('expo-screen-capture') as typeof import('expo-screen-capture')
        if (!(await ScreenCapture.isAvailableAsync())) return
        if (Platform.OS === 'android' && Number(Platform.Version) < 34) {
          const { granted } = await ScreenCapture.requestPermissionsAsync()
          if (!granted) return
        }
        if (disposed) return
        sub = ScreenCapture.addScreenshotListener(() => {
          // The server holds back repeats; a failed report must not disturb the game.
          void rpc('report_card_screenshot', { p_table_id: tableId }).catch(() => undefined)
        })
      } catch {
        // No screenshot detection in this build.
      }
    })()
    return () => {
      disposed = true
      sub?.remove()
    }
  }, [tableId, enabled])
}

async function fetchScreenshots(tableId: string): Promise<ScreenshotNotice[]> {
  const { data, error } = await supabase
    .from('card_table_screenshots')
    .select('id, user_id')
    .eq('table_id', tableId)
    .order('id', { ascending: false })
    .limit(5)
  if (error) throw error
  return data.map((r) => ({ id: r.id, userId: r.user_id }))
}

/**
 * Screenshot notices for everyone at the table (players and watchers), live: the latest one that
 * arrived while the table was open, for a few seconds.
 */
export function useScreenshotNotices(tableId: string, enabled: boolean): ScreenshotNotice | null {
  const query = useQuery({
    queryKey: qk.cardScreenshots(tableId),
    queryFn: () => fetchScreenshots(tableId),
    enabled,
    // Asked afresh every time the table opens: see `rows` below.
    refetchOnMount: 'always',
  })
  useRealtimeInvalidate(
    `cardShots:${tableId}`,
    [{ table: 'card_table_screenshots', filter: `table_id=eq.${tableId}` }],
    [qk.cardScreenshots(tableId)],
    enabled,
  )
  // Whatever was there when the table opened is old news; so is a notice once it has had its time.
  const [known, setKnown] = useState<number | null>(null)
  // Only what the server says now counts as "already there": rows kept from an earlier visit (the
  // saved cache) would turn every screenshot taken since into a notice the moment the table opens.
  const rows = query.isFetchedAfterMount ? query.data : undefined
  if (rows && known === null) setKnown(rows.reduce((max, r) => Math.max(max, r.id), 0))
  const latest = rows && known !== null ? newestSince(rows, known) : null
  const latestId = latest?.id ?? null
  useEffect(() => {
    if (latestId === null) return
    const timer = setTimeout(() => setKnown((k) => Math.max(k ?? 0, latestId)), SCREENSHOT_NOTICE_MS)
    return () => clearTimeout(timer)
  }, [latestId])
  return latest
}
