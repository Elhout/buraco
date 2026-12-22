import { cards } from '@buraco/shared'
import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { BackButton } from '@/features/auth/screens/BackButton'
import { CardTable } from './CardTable'
import { type Seat } from './model'

/** How long a computer player "thinks" before each move, so you can follow the table. */
const BOT_DELAY_MS = 650
const ME: Seat = 0

/**
 * /cards/practice: you (seat 0) and a computer partner against two computer players, hands
 * repeating until a team reaches 2,000. On this phone only; nothing is saved or sent.
 */
export function PracticeScreen() {
  const { t } = useTranslation('cards')
  const [match, setMatch] = useState<cards.Match>(() => cards.newMatch(Math.random))
  const view = cards.tableView(match)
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
      header={<BackButton label={t('back')} fallback="/cards" />}
    />
  )
}
