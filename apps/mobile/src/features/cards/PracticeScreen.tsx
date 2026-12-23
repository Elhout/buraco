import { cards } from '@buraco/shared'
import { useEffect, useState } from 'react'
import { Platform } from 'react-native'
import { useTranslation } from 'react-i18next'
import { goBackOr } from '@/features/auth/screens/BackButton'
import { CardTable } from './CardTable'
import { type Seat } from './model'

/**
 * Automated browser tests (web, `?e2e=1` in the address): the computer players move quickly and
 * the match is readable from the page, so a test can check every move against the rules. It only
 * shows this practice game, played on this device against the computer.
 */
const E2E = Platform.OS === 'web' && typeof location !== 'undefined' && new URLSearchParams(location.search).has('e2e')

/** How long a computer player "thinks" before each move, so you can follow the table. */
const BOT_DELAY_MS = E2E ? 150 : 650
const ME: Seat = 0

/**
 * /cards/practice: you (seat 0) and a computer partner against two computer players, hands
 * repeating until a team reaches 2,000. On this phone only; nothing is saved or sent.
 */
export function PracticeScreen() {
  const { t } = useTranslation('cards')
  const [match, setMatch] = useState<cards.Match>(() => cards.newMatch(Math.random))
  const view = cards.tableView(match)
  useEffect(() => {
    if (E2E) (globalThis as { __practice?: cards.Match }).__practice = match
  }, [match])
  const botTurn = view.phase !== 'over' && view.turn !== ME

  // The computer players move one step at a time.
  useEffect(() => {
    if (!botTurn) return
    const timer = setTimeout(
      () => setMatch((m) => (m.hand.phase !== 'over' && m.hand.turn !== ME ? cards.botMatchStep(m) : m)),
      BOT_DELAY_MS,
    )
    return () => clearTimeout(timer)
  }, [botTurn, match])

  return (
    <CardTable
      view={view}
      myHand={match.hand.hands[ME]!}
      mySeat={ME}
      seatName={(seat) => t(`practiceSeats.${seat}`)}
      onMove={(move) => {
        try {
          setMatch(cards.matchStep(match, ME, move))
          return null
        } catch (e) {
          if (e instanceof cards.CardMoveError) return e.code
          throw e
        }
      }}
      onNextHand={() => setMatch((m) => cards.nextHand(m, Math.random))}
      onGameOver={() => setMatch(cards.newMatch(Math.random))}
      gameOverLabel={t('result.playAgain')}
      onBack={() => goBackOr('/cards')}
    />
  )
}
