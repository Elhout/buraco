import type { PGlite, Transaction } from '@electric-sql/pglite'
import { beforeAll, describe, expect, it } from 'vitest'
import { type Club, normalSeats, rpc, seedClub } from './fixtures'
import { actAs, asService, createDb, inTx } from './harness'

// A finished online card table counts like any game: it is saved as a finished, verified scoreboard
// game (one round per hand), so it shows in history, stats and the club board, and it also feeds
// the separate Cards board (v_card_player_stats). Practice games never reach the server.

let db: PGlite
let club: Club

beforeAll(async () => {
  db = await createDb()
  club = await seedClub(db, 'CardsCount', 1)
}, 120_000)

const p = (i: 0 | 1 | 2 | 3) => club.players[i]

const fullTable = async (tx: Transaction): Promise<string> => {
  await actAs(tx, p(0))
  const id = await rpc<string>(tx, 'public.create_card_table($1)', [club.clubId])
  for (const i of [1, 2, 3] as const) {
    await actAs(tx, p(i))
    await rpc(tx, 'public.sit_card_table($1, $2)', [id, i])
  }
  return id
}

/** One hand's result as the shared engine writes it into the view (only what the database reads). */
const hand = (a: number, b: number, penaltyA = 0, penaltyB = 0) => ({
  score: { A: { total: a }, B: { total: b } },
  minimumPenalty: { A: penaltyA, B: penaltyB },
  end: { reason: 'closed', team: a > b ? 'A' : 'B' },
})

const results = [hand(900, 300), hand(250, 1100), hand(-50, 1050, -20, 0)]

const commit = (tx: Transaction, id: string, version: number, status: string, view: object) =>
  asService(tx, () =>
    rpc<boolean>(tx, 'public.card_table_commit($1, $2, $3, $4::jsonb, $5::jsonb, $6::jsonb)', [
      id,
      version,
      status,
      JSON.stringify(view),
      JSON.stringify({ secret: 'deck' }),
      JSON.stringify([[1], [2], [3], [4]]),
    ]),
  )

const playToEnd = async (tx: Transaction, id: string) => {
  expect(await commit(tx, id, 0, 'playing', { winner: null, results: [], totals: { A: 0, B: 0 } })).toBe(true)
  expect(await commit(tx, id, 1, 'finished', { winner: 'B', results, totals: { A: 1080, B: 2450 } })).toBe(true)
}

const gameOf = async (tx: Transaction, tableId: string) => {
  await tx.exec('reset role')
  const { rows } = await tx.query<{
    id: string
    status: string
    mode: string
    verified: boolean
    winner_team: string
    started_at: string | null
    finished_at: string | null
  }>('select id, status, mode, verified, winner_team, started_at, finished_at from public.games where card_table_id = $1', [tableId])
  return rows
}

describe('finished online card tables count as games', () => {
  it('saves a finished, verified game with one round per hand and the four players', async () => {
    await inTx(db, async (tx) => {
      const id = await fullTable(tx)
      await playToEnd(tx, id)
      const games = await gameOf(tx, id)
      expect(games).toHaveLength(1)
      const g = games[0]!
      expect(g).toMatchObject({ status: 'finished', mode: 'normal', verified: true, winner_team: 'B' })
      expect(g.started_at).not.toBeNull()
      expect(g.finished_at).not.toBeNull()

      const seats = await tx.query<{ seat: number; team: string; user_id: string; verified_at: string | null }>(
        'select seat, team, user_id, verified_at from public.game_seats where game_id = $1 order by seat',
        [g.id],
      )
      expect(seats.rows.map((s) => [s.seat, s.team, s.user_id])).toEqual([
        [1, 'A', p(0)],
        [2, 'B', p(1)],
        [3, 'A', p(2)],
        [4, 'B', p(3)],
      ])
      expect(seats.rows.every((s) => s.verified_at !== null)).toBe(true)

      const rounds = await tx.query<{ round_no: number; team_a_score: number; team_b_score: number; status: string }>(
        'select round_no, team_a_score, team_b_score, status from public.rounds where game_id = $1 order by round_no',
        [g.id],
      )
      expect(rounds.rows).toEqual([
        { round_no: 1, team_a_score: 900, team_b_score: 300, status: 'confirmed' },
        { round_no: 2, team_a_score: 250, team_b_score: 1100, status: 'confirmed' },
        { round_no: 3, team_a_score: -70, team_b_score: 1050, status: 'confirmed' },
      ])
      const totals = await tx.query<{ team_a_total: number; team_b_total: number }>(
        'select team_a_total, team_b_total from public.v_game_totals where game_id = $1',
        [g.id],
      )
      expect(totals.rows[0]).toEqual({ team_a_total: 1080, team_b_total: 2450 })
    })
  })

  it('counts on the club board and on the Cards board; paper games stay off the Cards board', async () => {
    await inTx(db, async (tx) => {
      // A paper game first: p0..p3 play it with real cards (ghost scoring, finished at once).
      await actAs(tx, p(0))
      const paper = await rpc<string>(tx, `public.create_game($1, $2::jsonb, 'ghost')`, [club.clubId, JSON.stringify(normalSeats(club))])
      await rpc(tx, 'public.submit_round($1, 2100, 300)', [paper])
      await rpc(tx, 'public.confirm_result($1)', [paper])
      await tx.exec(`update public.games set verified = true where id = '${paper}'`)

      const id = await fullTable(tx)
      await playToEnd(tx, id)

      await actAs(tx, p(1))
      const all = await tx.query<{ user_id: string; games: number; wins: number }>(
        'select user_id, games, wins from public.v_player_stats where club_id = $1 and user_id = $2',
        [club.clubId, p(1)],
      )
      expect(all.rows[0]).toMatchObject({ games: 2 })
      const cards = await tx.query<{ user_id: string; games: number; wins: number; losses: number }>(
        'select user_id, games, wins, losses from public.v_card_player_stats where club_id = $1 order by user_id',
        [club.clubId],
      )
      expect(cards.rows).toHaveLength(4)
      const byUser = new Map(cards.rows.map((r) => [r.user_id, r]))
      expect(byUser.get(p(1))).toMatchObject({ games: 1, wins: 1, losses: 0 })
      expect(byUser.get(p(0))).toMatchObject({ games: 1, wins: 0, losses: 1 })
    })
  })

  it('tells the club the result, like any finished game', async () => {
    await inTx(db, async (tx) => {
      const id = await fullTable(tx)
      await playToEnd(tx, id)
      const g = (await gameOf(tx, id))[0]!
      const { rows } = await tx.query<{ user_id: string; payload: Record<string, unknown> }>(
        `select user_id, payload from public.notification_queue where game_id = $1 and event = 'game_finished'`,
        [g.id],
      )
      expect(new Set(rows.map((r) => r.user_id))).toEqual(new Set([...club.players, ...club.others]))
      expect(rows[0]!.payload).toMatchObject({ winner: 'B', a: 1080, b: 2450 })
      const live = await tx.query(`select 1 from public.notification_queue where game_id = $1 and event = 'live_score'`, [g.id])
      expect(live.rows).toHaveLength(0)
    })
  })

  it('still counts when a player is also seated in a live paper game', async () => {
    await inTx(db, async (tx) => {
      await actAs(tx, p(0))
      await rpc(tx, `public.create_game($1, $2::jsonb, 'ghost')`, [club.clubId, JSON.stringify(normalSeats(club))])
      const id = await fullTable(tx)
      await playToEnd(tx, id)
      expect(await gameOf(tx, id)).toHaveLength(1)
    })
  })

  it('a table ended early, or one that never finished, does not count', async () => {
    await inTx(db, async (tx) => {
      const ended = await fullTable(tx)
      expect(await commit(tx, ended, 0, 'playing', { winner: null, results: [hand(500, 200)] })).toBe(true)
      await actAs(tx, p(0))
      await rpc(tx, 'public.end_card_table($1)', [ended])
      expect(await gameOf(tx, ended)).toHaveLength(0)

      const playing = await fullTable(tx)
      expect(await commit(tx, playing, 0, 'playing', { winner: null, results: [hand(500, 200)] })).toBe(true)
      expect(await gameOf(tx, playing)).toHaveLength(0)
    })
  })

  it('a finished table without a played hand is not saved', async () => {
    await inTx(db, async (tx) => {
      const id = await fullTable(tx)
      expect(await commit(tx, id, 0, 'finished', { winner: 'B', results: [] })).toBe(true)
      expect(await gameOf(tx, id)).toHaveLength(0)
    })
  })

  it('players cannot record a card game themselves', async () => {
    await inTx(db, async (tx) => {
      const id = await fullTable(tx)
      await actAs(tx, p(0))
      await expect(rpc(tx, 'public.record_card_game($1)', [id])).rejects.toThrow(/permission denied/)
    })
  })
})

describe('review fixes', () => {
  it('the table opener can still delete their account; the game stays on both boards', async () => {
    await inTx(db, async (tx) => {
      const id = await fullTable(tx)
      await playToEnd(tx, id)
      const g = (await gameOf(tx, id))[0]!
      await asService(tx, () => tx.query(`select public.anonymize_user($1)`, [p(0)]))
      await tx.query(`delete from auth.users where id = $1`, [p(0)])
      const { rows } = await tx.query<{ created_by: string | null }>('select created_by from public.card_tables where id = $1', [id])
      expect(rows).toEqual([{ created_by: null }])
      const game = await tx.query<{ from_cards: boolean; status: string }>('select from_cards, status from public.games where id = $1', [
        g.id,
      ])
      expect(game.rows).toEqual([{ from_cards: true, status: 'finished' }])
      await actAs(tx, p(1))
      const cards = await tx.query('select 1 from public.v_card_player_stats where club_id = $1 and user_id = $2', [club.clubId, p(1)])
      expect(cards.rows).toHaveLength(1)
    })
  })

  it('a card game is played to 2,000 whatever the club target', async () => {
    await inTx(db, async (tx) => {
      await tx.query('update public.clubs set target_score = 3000 where id = $1', [club.clubId])
      const id = await fullTable(tx)
      await playToEnd(tx, id)
      const { rows } = await tx.query<{ target: number }>(
        `select (config_snapshot ->> 'target_score')::integer as target from public.games where card_table_id = $1`,
        [id],
      )
      expect(rows).toEqual([{ target: 2000 }])
    })
  })

  it('rounds of a card game cannot be edited, even by the owner (the server scored them)', async () => {
    await inTx(db, async (tx) => {
      const id = await fullTable(tx)
      await playToEnd(tx, id)
      const g = (await gameOf(tx, id))[0]!
      const { rows } = await tx.query<{ id: string }>('select id from public.rounds where game_id = $1 and round_no = 1', [g.id])
      await actAs(tx, p(0)) // the club owner
      await expect(rpc(tx, 'public.edit_round_scores($1, 2000, 0)', [rows[0]!.id])).rejects.toThrow(/card games cannot be edited/)
    })
  })
})
