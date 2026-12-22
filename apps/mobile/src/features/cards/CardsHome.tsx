import { router } from 'expo-router'
import { useTranslation } from 'react-i18next'
import { StyleSheet, View } from 'react-native'
import { Button, Card, Screen, SectionTitle, Stack, Text } from '@/components/ui'
import { formatNumber } from '@/lib/format'
import { color, space } from '@/theme/tokens'
import { PlayingCard } from './PlayingCard'
import { PRACTICE_TARGET } from './practice'
import { cards } from '@buraco/shared'

const SHOWCASE = [cards.cardId(1, 'S', 0), cards.cardId(13, 'H', 0), cards.cardId(2, 'D', 0)]

/** The Cards tab: play Buraco in the app. Practice against the computer now; club tables come next. */
export function CardsHome() {
  const { t } = useTranslation('cards')
  return (
    <Screen title={t('title')} subtitle={t('subtitle')}>
      <Card>
        <Stack gap={space.md}>
          <View style={styles.fan}>
            {SHOWCASE.map((id, i) => (
              <View key={id} style={[i > 0 && styles.overlap, { transform: [{ rotate: `${(i - 1) * 8}deg` }] }]}>
                <PlayingCard id={id} />
              </View>
            ))}
          </View>
          <Text variant="title">{t('practice.title')}</Text>
          <Text variant="body" tone={color.inkMuted}>
            {t('practice.body', { n: formatNumber(PRACTICE_TARGET) })}
          </Text>
          <Button label={t('practice.start')} size="lg" block onPress={() => router.push('/cards/practice')} />
        </Stack>
      </Card>
      <Card>
        <Stack gap={space.xs}>
          <Text variant="bodyStrong">{t('online.title')}</Text>
          <Text variant="body" tone={color.inkMuted}>
            {t('online.body')}
          </Text>
        </Stack>
      </Card>
      <SectionTitle>{t('rules.title')}</SectionTitle>
      <Card>
        <Stack gap={space.sm}>
          {(['deck', 'turn', 'melds', 'buraco', 'morto', 'makart', 'points', 'minimum'] as const).map((key) => (
            <Text key={key} variant="body">
              {'• '}
              {t(`rules.${key}`)}
            </Text>
          ))}
        </Stack>
      </Card>
    </Screen>
  )
}

const styles = StyleSheet.create({
  fan: { flexDirection: 'row', justifyContent: 'center', paddingVertical: space.sm },
  overlap: { marginStart: -18 },
})
