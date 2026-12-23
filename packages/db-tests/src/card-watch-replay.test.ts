import type { PGlite, Transaction } from '@electric-sql/pglite'
import { beforeAll, describe, expect, it } from 'vitest'
import { type Club, rpc, seedClub } from './fixtures'
import { actAs, asService, createDb, createUser, inTx, rejects } from './harness'

// Members who are not playing may watch a running table from one player's seat (that player's hand
// only, and never another seat at the same table). Every move is kept as a replay frame with all
// four hands; frames can be read only once the table is over, and are deleted after 3 days.

let db: PGlite
let club: Club
let outsider: string

beforeAll(async () => {
  db = await createDb()
  club = await seedClub(db, 'Watch', 2)
  outsider = await createUser(db, 'Watch-Outsider')
}, 120_000)

const p = (i: 0 | 1 | 2 | 3) => club.players[i]
const watcher = () => club.others[0]!
const other = () => club.others[1]!

const fullTable = async (tx: Transaction): Promise<string> => {
  await actAs(tx, p(0))
  const id = await rpc<string>(tx, 'public.create_card_table($1)', [club.clubId])
  for (const i of [1, 2, 3] as const) {
    await actAs(tx, p(i))
    await rpc(tx, 'public.sit_card_table($1, $2)', [id, i])
  }
  return id
}

const hands = [
  [1, 2],
  [3, 4],
  [5, 6],
  [7, 8],
]
const commit = (
  tx: Transaction,
  id: string,
  version: number,
  status = 'playing',
  view: object = { turn: 0, winner: null, phase: 'draw' },
) =>
  asService(tx, () =>
    rpc<boolean>(tx, 'public.card_table_commit($1, $2, $3, $4::jsonb, $5::jsonb, $6::jsonb)', [
      id,
      version,
      status,
      JSON.stringify(view),
      JSON.stringify({ secret: 'deck' }),
      JSON.stringify(hands),
    ]),
  )

const visibleHands = async (tx: Transaction, id: string, user: string) => {
  await actAs(tx, user)
  const { rows } = await tx.query<{ seat: number; cards: number[] }>(
    'select seat, cards from public.card_hands where table_id = $1 order by seat',
    [id],
  )
  return rows
}

const frames = async (tx: Transaction, id: string, user: string) => {
  await actAs(tx, user)
  const { rows } = await tx.query<{ version: number; frame: { view: Record<string, unknown>; hands: number[][] } }>(
    'select version, frame from public.card_table_frames where table_id = $1 order by version',
    [id],
  )
  return rows
}

describe('watching one player', () => {
  it('a member who is not playing watches one seat and sees only that hand', async () => {
    await inTx(db, async (tx) => {
      const id = await fullTable(tx)
      expect(await commit(tx, id, 0)).toBe(true)
      expect(await visibleHands(tx, id, watcher())).toEqual([])
      await actAs(tx, watcher())
      await rpc(tx, 'public.watch_card_table($1, 2)', [id])
      expect(await visibleHands(tx, id, watcher())).toEqual([{ seat: 2, cards: [5, 6] }])
      // Choosing the same seat again is fine; players still see only their own hand.
      await actAs(tx, watcher())
      await rpc(tx, 'public.watch_card_table($1, 2)', [id])
      expect(await visibleHands(tx, id, p(1))).toEqual([{ seat: 1, cards: [3, 4] }])
    })
  })

  it('cannot switch to another player at the same table', async () => {
    await inTx(db, async (tx) => {
      const id = await fullTable(tx)
      expect(await commit(tx, id, 0)).toBe(true)
      await actAs(tx, watcher())
      await rpc(tx, 'public.watch_card_table($1, 1)', [id])
      await rejects(tx, () => rpc(tx, 'public.watch_card_table($1, 3)', [id]), /already watching/)
      expect(await visibleHands(tx, id, watcher())).toEqual([{ seat: 1, cards: [3, 4] }])
      // Someone else may pick any player, the same one included.
      await actAs(tx, other())
      await rpc(tx, 'public.watch_card_table($1, 1)', [id])
    })
  })

  it('players, outsiders, bad seats and tables not playing are refused', async () => {
    await inTx(db, async (tx) => {
      const id = await fullTable(tx)
      await actAs(tx, watcher())
      await rejects(tx, () => rpc(tx, 'public.watch_card_table($1, 0)', [id]), /not being played/)
      expect(await commit(tx, id, 0)).toBe(true)
      await actAs(tx, p(0))
      await rejects(tx, () => rpc(tx, 'public.watch_card_table($1, 1)', [id]), /players cannot watch/)
      await actAs(tx, outsider)
      await rejects(tx, () => rpc(tx, 'public.watch_card_table($1, 1)', [id]), /not found/)
      await actAs(tx, watcher())
      await rejects(tx, () => rpc(tx, 'public.watch_card_table($1, 4)', [id]), /seat/)
    })
  })

  it('members see who is watching; nobody writes the watch list directly', async () => {
    await inTx(db, async (tx) => {
      const id = await fullTable(tx)
      expect(await commit(tx, id, 0)).toBe(true)
      await actAs(tx, watcher())
      await rpc(tx, 'public.watch_card_table($1, 2)', [id])
      await actAs(tx, p(2))
      const { rows } = await tx.query<{ user_id: string; seat: number }>(
        'select user_id, seat from public.card_table_watchers where table_id = $1',
        [id],
      )
      expect(rows).toEqual([{ user_id: watcher(), seat: 2 }])
      await actAs(tx, watcher())
      await rejects(tx, () => tx.query(`update public.card_table_watchers set seat = 3 where table_id = '${id}'`), /permission denied/)
    })
  })
})

describe('replays', () => {
  it('keeps every move with all hands, readable by club members only once the table is over', async () => {
    await inTx(db, async (tx) => {
      const id = await fullTable(tx)
      expect(await commit(tx, id, 0)).toBe(true)
      expect(await commit(tx, id, 1)).toBe(true)
      // Nobody, players included, can read the frames while the game runs.
      expect(await frames(tx, id, p(0))).toEqual([])
      expect(await frames(tx, id, watcher())).toEqual([])
      expect(await commit(tx, id, 2, 'finished', { turn: 1, winner: 'A', phase: 'over', results: [{ end: 'x' }] })).toBe(true)

      const seen = await frames(tx, id, watcher())
      expect(seen.map((f) => f.version)).toEqual([1, 2, 3])
      expect(seen[0]!.frame.hands).toEqual(hands)
      // Results only where a hand ended, to keep frames small.
      expect(seen[0]!.frame.view).not.toHaveProperty('results')
      expect(seen[2]!.frame.view).toMatchObject({ winner: 'A', results: [{ end: 'x' }] })
      expect(await frames(tx, id, outsider)).toEqual([])
    })
  })

  it('a table ended early can be replayed too', async () => {
    await inTx(db, async (tx) => {
      const id = await fullTable(tx)
      expect(await commit(tx, id, 0)).toBe(true)
      await actAs(tx, p(0))
      await rpc(tx, 'public.end_card_table($1)', [id])
      expect(await frames(tx, id, other())).toHaveLength(1)
    })
  })

  it('frames older than 3 days are hidden and then deleted', async () => {
    await inTx(db, async (tx) => {
      const old = await fullTable(tx)
      expect(await commit(tx, old, 0)).toBe(true)
      expect(await commit(tx, old, 1, 'finished', { turn: 0, winner: 'B', phase: 'over', results: [] })).toBe(true)
      await tx.exec('reset role')
      await tx.query(`update public.card_tables set updated_at = now() - interval '3 days 1 minute' where id = $1`, [old])
      expect(await frames(tx, old, watcher())).toEqual([])

      // The next table to finish clears them out.
      const fresh = await fullTable(tx)
      expect(await commit(tx, fresh, 0)).toBe(true)
      expect(await commit(tx, fresh, 1, 'finished', { turn: 0, winner: 'B', phase: 'over', results: [] })).toBe(true)
      await tx.exec('reset role')
      const { rows } = await tx.query('select 1 from public.card_table_frames where table_id = $1', [old])
      expect(rows).toHaveLength(0)
    })
  })

  it('players cannot write frames', async () => {
    await inTx(db, async (tx) => {
      const id = await fullTable(tx)
      await actAs(tx, p(0))
      await rejects(
        tx,
        () => tx.query(`insert into public.card_table_frames (table_id, version, frame) values ('${id}', 9, '{}')`),
        /permission denied/,
      )
    })
  })
})

describe('replays: cleanup keeps running tables', () => {
  it('a paused table older than 3 days keeps its frames', async () => {
    await inTx(db, async (tx) => {
      const paused = await fullTable(tx)
      expect(await commit(tx, paused, 0)).toBe(true)
      await tx.exec('reset role')
      await tx.query(`update public.card_tables set updated_at = now() - interval '4 days' where id = $1`, [paused])
      const other = await fullTable(tx)
      expect(await commit(tx, other, 0)).toBe(true)
      expect(await commit(tx, other, 1, 'finished', { turn: 0, winner: 'B', phase: 'over', results: [] })).toBe(true)
      await tx.exec('reset role')
      const { rows } = await tx.query('select 1 from public.card_table_frames where table_id = $1', [paused])
      expect(rows).toHaveLength(1)
    })
  })
})
