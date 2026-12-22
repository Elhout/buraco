import type { PGlite, Transaction } from '@electric-sql/pglite'
import { beforeAll, describe, expect, it } from 'vitest'
import { type Club, rpc, seedClub } from './fixtures'
import { actAs, asService, createDb, createUser, inTx, rejects } from './harness'

let db: PGlite
let club: Club
let outsider: string

beforeAll(async () => {
  db = await createDb()
  club = await seedClub(db, 'Cards', 2)
  outsider = await createUser(db, 'Cards-Outsider')
}, 120_000)

const p = (i: 0 | 1 | 2 | 3) => club.players[i]

/** A table with all four players seated: players[0..3] in seats 0..3. */
const fullTable = async (tx: Transaction): Promise<string> => {
  await actAs(tx, p(0))
  const id = await rpc<string>(tx, 'public.create_card_table($1)', [club.clubId])
  for (const i of [1, 2, 3] as const) {
    await actAs(tx, p(i))
    await rpc(tx, 'public.sit_card_table($1, $2)', [id, i])
  }
  return id
}

const hands = [[1, 2], [3], [4, 5, 6], [7]]
const commit = (tx: Transaction, id: string, version: number, status = 'playing') =>
  asService(tx, () =>
    rpc<boolean>(tx, 'public.card_table_commit($1, $2, $3, $4::jsonb, $5::jsonb, $6::jsonb)', [
      id,
      version,
      status,
      JSON.stringify({ turn: 0, winner: status === 'finished' ? 'B' : null }),
      JSON.stringify({ secret: 'deck' }),
      JSON.stringify(hands),
    ]),
  )

const table = async (tx: Transaction, id: string) => {
  await tx.exec('reset role')
  const { rows } = await tx.query<{ status: string; version: number; winner: string | null }>(
    'select status, version, winner from public.card_tables where id = $1',
    [id],
  )
  return rows[0]
}

describe('card tables: seats', () => {
  it('a member opens a table in seat 0 and others sit, change seat, or leave', async () => {
    await inTx(db, async (tx) => {
      const id = await fullTable(tx)
      await tx.exec('reset role')
      const { rows } = await tx.query<{ seat: number; user_id: string }>(
        'select seat, user_id from public.card_table_seats where table_id = $1 order by seat',
        [id],
      )
      expect(rows.map((r) => r.user_id)).toEqual([p(0), p(1), p(2), p(3)])
      expect(await table(tx, id)).toMatchObject({ status: 'waiting', version: 0 })

      await actAs(tx, club.others[0]!)
      await rejects(tx, () => rpc(tx, 'public.sit_card_table($1, 2)', [id]), /seat is taken/)
      await actAs(tx, p(3))
      await rpc(tx, 'public.leave_card_table($1)', [id])
      await actAs(tx, p(2))
      await rpc(tx, 'public.sit_card_table($1, 3)', [id]) // moves from seat 2 to 3
      await tx.exec('reset role')
      const after = await tx.query<{ seat: number; user_id: string }>(
        'select seat, user_id from public.card_table_seats where table_id = $1 order by seat',
        [id],
      )
      expect(after.rows).toEqual([
        { seat: 0, user_id: p(0) },
        { seat: 1, user_id: p(1) },
        { seat: 3, user_id: p(2) },
      ])
    })
  })

  it('refuses outsiders, bad seats, and sitting once the game started', async () => {
    await inTx(db, async (tx) => {
      await actAs(tx, outsider)
      await rejects(tx, () => rpc(tx, 'public.create_card_table($1)', [club.clubId]), /not a member/)
      const id = await fullTable(tx)
      await actAs(tx, outsider)
      await rejects(tx, () => rpc(tx, 'public.sit_card_table($1, 1)', [id]), /table not found/)
      await actAs(tx, club.others[0]!)
      await rejects(tx, () => rpc(tx, 'public.sit_card_table($1, 4)', [id]), /no such seat/)
      expect(await commit(tx, id, 0)).toBe(true)
      await actAs(tx, p(1))
      await rejects(tx, () => rpc(tx, 'public.sit_card_table($1, 1)', [id]), /already started/)
      await rejects(tx, () => rpc(tx, 'public.leave_card_table($1)', [id]), /already started/)
    })
  })

  it('a table everyone left is closed', async () => {
    await inTx(db, async (tx) => {
      await actAs(tx, p(0))
      const id = await rpc<string>(tx, 'public.create_card_table($1)', [club.clubId])
      await rpc(tx, 'public.leave_card_table($1)', [id])
      expect(await table(tx, id)).toMatchObject({ status: 'abandoned' })
    })
  })
})

describe('card tables: what each player can read', () => {
  it('members see the table and seats; each player reads only their own hand; nobody reads the deck', async () => {
    await inTx(db, async (tx) => {
      const id = await fullTable(tx)
      expect(await commit(tx, id, 0)).toBe(true)
      await actAs(tx, p(2))
      const mine = await tx.query<{ seat: number; cards: number[] }>('select seat, cards from public.card_hands where table_id = $1', [id])
      expect(mine.rows).toEqual([{ seat: 2, cards: [4, 5, 6] }])
      await rejects(tx, () => tx.query('select * from public.card_table_secrets'), /permission denied/)
      await actAs(tx, club.others[0]!)
      expect((await tx.query('select 1 from public.card_tables where id = $1', [id])).rows).toHaveLength(1)
      expect((await tx.query('select 1 from public.card_table_seats where table_id = $1', [id])).rows).toHaveLength(4)
      expect((await tx.query('select 1 from public.card_hands where table_id = $1', [id])).rows).toHaveLength(0)
      await actAs(tx, outsider)
      expect((await tx.query('select 1 from public.card_tables where id = $1', [id])).rows).toHaveLength(0)
      expect((await tx.query('select 1 from public.card_table_seats where table_id = $1', [id])).rows).toHaveLength(0)
    })
  })

  it('players cannot write tables, seats or hands directly', async () => {
    await inTx(db, async (tx) => {
      const id = await fullTable(tx)
      await actAs(tx, p(0))
      await rejects(tx, () => tx.query(`update public.card_tables set status = 'finished' where id = $1`, [id]), /permission denied/)
      await rejects(
        tx,
        () => tx.query(`insert into public.card_hands (table_id, seat, user_id, cards, version) values ($1, 0, $2, '{}', 1)`, [id, p(0)]),
        /permission denied/,
      )
      await rejects(tx, () => tx.query(`delete from public.card_table_seats where table_id = $1`, [id]), /permission denied/)
    })
  })
})

describe('card_table_commit and card_table_load (the card-table Edge Function only)', () => {
  it('starts a full table, saves every move with a version check, and ends with the winner', async () => {
    await inTx(db, async (tx) => {
      const id = await fullTable(tx)
      expect(await commit(tx, id, 0)).toBe(true)
      expect(await table(tx, id)).toMatchObject({ status: 'playing', version: 1 })
      expect(await commit(tx, id, 0)).toBe(false) // stale version: someone else moved first
      expect(await commit(tx, id, 1)).toBe(true)
      const loaded = await asService(tx, () =>
        rpc<{ table: { status: string; version: number }; seats: { seat: number; user_id: string }[]; state: unknown }>(
          tx,
          'public.card_table_load($1)',
          [id],
        ),
      )
      expect(loaded.table).toMatchObject({ status: 'playing', version: 2 })
      expect(loaded.seats.map((s) => s.seat)).toEqual([0, 1, 2, 3])
      expect(loaded.state).toEqual({ secret: 'deck' })
      expect(await commit(tx, id, 2, 'finished')).toBe(true)
      expect(await table(tx, id)).toMatchObject({ status: 'finished', winner: 'B' })
      expect(await commit(tx, id, 3)).toBe(false) // a finished table is frozen
    })
  })

  it('will not start without four players, and players cannot call it', async () => {
    await inTx(db, async (tx) => {
      await actAs(tx, p(0))
      const id = await rpc<string>(tx, 'public.create_card_table($1)', [club.clubId])
      await rejects(tx, () => commit(tx, id, 0), /four players/)
      await actAs(tx, p(0))
      await rejects(
        tx,
        () => rpc(tx, `public.card_table_commit($1, 0, 'playing', '{}'::jsonb, '{}'::jsonb, '[]'::jsonb)`, [id]),
        /permission denied/,
      )
      await rejects(tx, () => rpc(tx, 'public.card_table_load($1)', [id]), /permission denied/)
    })
  })
})

describe('end_card_table', () => {
  it('a seated player or a club admin ends a table; other members cannot', async () => {
    await inTx(db, async (tx) => {
      const id = await fullTable(tx)
      expect(await commit(tx, id, 0)).toBe(true)
      await actAs(tx, club.others[0]!)
      await rejects(tx, () => rpc(tx, 'public.end_card_table($1)', [id]), /only the players/)
      await actAs(tx, p(3))
      await rpc(tx, 'public.end_card_table($1)', [id])
      expect(await table(tx, id)).toMatchObject({ status: 'abandoned' })
      expect(await commit(tx, id, 1)).toBe(false)

      const other = await fullTable(tx)
      await tx.exec('reset role')
      await tx.query(`update public.club_members set role = 'admin' where club_id = $1 and user_id = $2`, [club.clubId, club.others[1]])
      await actAs(tx, club.others[1]!)
      await rpc(tx, 'public.end_card_table($1)', [other])
      expect(await table(tx, other)).toMatchObject({ status: 'abandoned' })
    })
  })
})

describe('card tables: turn timer', () => {
  it('a table can be opened with 30, 45 or 60 seconds a turn, or no timer', async () => {
    await inTx(db, async (tx) => {
      await actAs(tx, p(0))
      const timed = await rpc<string>(tx, 'public.create_card_table($1, $2)', [club.clubId, 45])
      const free = await rpc<string>(tx, 'public.create_card_table($1)', [club.clubId])
      await tx.exec('reset role')
      const { rows } = await tx.query<{ id: string; turn_seconds: number | null }>(
        'select id, turn_seconds from public.card_tables where id = any($1)',
        [[timed, free]],
      )
      expect(Object.fromEntries(rows.map((r) => [r.id, r.turn_seconds]))).toEqual({ [timed]: 45, [free]: null })
    })
  })

  it('refuses any other turn time', async () => {
    await inTx(db, async (tx) => {
      await actAs(tx, p(0))
      await rejects(tx, () => rpc(tx, 'public.create_card_table($1, $2)', [club.clubId, 10]), /turn time/)
    })
  })

  it('the Edge Function reads the turn time with the table', async () => {
    await inTx(db, async (tx) => {
      await actAs(tx, p(0))
      const id = await rpc<string>(tx, 'public.create_card_table($1, $2)', [club.clubId, 30])
      const loaded = await asService(tx, () => rpc<{ table: { turn_seconds: number } }>(tx, 'public.card_table_load($1)', [id]))
      expect(loaded.table.turn_seconds).toBe(30)
    })
  })
})
