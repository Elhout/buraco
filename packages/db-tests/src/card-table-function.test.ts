import { describe, expect, it } from 'vitest'
import * as cards from '../../../supabase/functions/_shared/cards/index.ts'
import { type LoadedTable, type TableAction, decide, parseTableRequest } from '../../../supabase/functions/_shared/card-table.ts'

const ID = '7f1f2c4e-0a6b-4c8e-9d3a-1b2c3d4e5f60'
const USERS = ['u0', 'u1', 'u2', 'u3']
const seats = USERS.map((user_id, seat) => ({ seat, user_id }))
const random = cards.seededRandom(9)

const waiting = (n = 4): LoadedTable => ({ table: { id: ID, status: 'waiting', version: 0 }, seats: seats.slice(0, n), state: null })
const playing = (state: cards.Match, version = 3): LoadedTable => ({ table: { id: ID, status: 'playing', version }, seats, state })

const ok = (d: ReturnType<typeof decide>) => {
  if (!d.ok) throw new Error(`expected ok, got ${d.error}`)
  return d
}

describe('parseTableRequest', () => {
  it('reads start, next hand and moves', () => {
    expect(parseTableRequest({ table_id: ID, action: 'start' })).toEqual({ tableId: ID, action: { action: 'start' } })
    expect(parseTableRequest({ table_id: ID, action: 'move', move: { type: 'draw' } })).toEqual({
      tableId: ID,
      action: { action: 'move', move: { type: 'draw' } },
    })
  })

  it('refuses anything malformed', () => {
    for (const bad of [
      null,
      {},
      { table_id: 'x', action: 'start' },
      { table_id: ID, action: 'deal' },
      { table_id: ID, action: 'move', move: { type: 'peek' } },
    ]) {
      expect(parseTableRequest(bad)).toBeNull()
    }
  })
})

describe('decide', () => {
  it('a seated player starts a full table: seat 0 plays first, every hand saved, nothing hidden in the view', () => {
    const d = ok(decide(waiting(), 'u2', { action: 'start' }, random))
    expect(d.seat).toBe(2)
    expect(d.commit).toMatchObject({ version: 0, status: 'playing' })
    expect(d.commit.view.turn).toBe(0)
    expect(d.commit.hands.map((h) => h.length)).toEqual([11, 11, 11, 11])
    expect(d.commit.state.hand.stock).toHaveLength(37)
    expect(JSON.stringify(d.commit.view)).not.toContain('"stock"')
  })

  it('refuses outsiders, half-empty tables, and starting twice', () => {
    expect(decide(null, 'u0', { action: 'start' }, random)).toMatchObject({ ok: false, status: 404, error: 'not_found' })
    expect(decide(waiting(), 'stranger', { action: 'start' }, random)).toMatchObject({ ok: false, status: 403, error: 'not_seated' })
    expect(decide(waiting(3), 'u0', { action: 'start' }, random)).toMatchObject({ ok: false, status: 409, error: 'not_full' })
    const state = cards.newMatch(random)
    expect(decide(playing(state), 'u0', { action: 'start' }, random)).toMatchObject({ ok: false, error: 'already_started' })
    expect(
      decide(
        { ...playing(state), table: { id: ID, status: 'abandoned', version: 3 } },
        'u0',
        { action: 'move', move: { type: 'draw' } },
        random,
      ),
    ).toMatchObject({
      ok: false,
      error: 'table_closed',
    })
  })

  it('applies a move for the caller’s own seat only, with the rules engine', () => {
    const state = cards.newMatch(random)
    const drew = ok(decide(playing(state), 'u0', { action: 'move', move: { type: 'draw' } }, random))
    expect(drew.commit.version).toBe(3)
    expect(drew.commit.hands[0]).toHaveLength(12)
    expect(drew.commit.view.lastMove).toEqual({ seat: 0, type: 'draw' })
    // u1 is not on turn: the engine says so.
    expect(decide(playing(state), 'u1', { action: 'move', move: { type: 'draw' } }, random)).toMatchObject({
      ok: false,
      status: 422,
      error: 'not_your_turn',
    })
    expect(decide(playing(drew.commit.state), 'u0', { action: 'move', move: { type: 'draw' } }, random)).toMatchObject({
      error: 'already_drew',
    })
  })

  it('plays whole games through the server path: next hands, and a finished table at the end', () => {
    let state = ok(decide(waiting(), 'u0', { action: 'start' }, random)).commit.state
    let status = 'playing'
    for (let step = 0; step < 100_000 && status === 'playing'; step++) {
      const action: TableAction =
        state.hand.phase === 'over' ? { action: 'next_hand' } : { action: 'move', move: cards.botMove(state.hand, state.hand.turn) }
      const actor = state.hand.phase === 'over' ? 'u3' : USERS[state.hand.turn]!
      const d = ok(decide(playing(state), actor, action, random))
      expect(d.commit.hands.flat().length + d.commit.view.stockCount + d.commit.view.discard.length).toBeLessThanOrEqual(104)
      state = d.commit.state
      status = d.commit.status
    }
    expect(status).toBe('finished')
    expect(state.winner).not.toBeNull()
    expect(decide(playing(state), 'u0', { action: 'next_hand' }, random)).toMatchObject({ ok: false, error: 'hand_over' })
  }, 60_000)
})

describe('turn timer', () => {
  const T0 = Date.parse('2026-12-22T20:00:00Z')
  const timed = (state: cards.Match | null, status: string, view: unknown = null, version = 3): LoadedTable => ({
    table: { id: ID, status, version, turn_seconds: 30, view: view as { deadline: string | null } | null },
    seats,
    state,
  })

  it('starting a timed table gives the first player 30 seconds', () => {
    const d = ok(decide({ ...timed(null, 'waiting'), state: null }, 'u0', { action: 'start' }, random, T0))
    expect(d.commit.view.deadline).toBe(new Date(T0 + 30_000).toISOString())
  })

  it('a table without a timer has no deadline', () => {
    const d = ok(decide(waiting(), 'u0', { action: 'start' }, random, T0))
    expect(d.commit.view.deadline).toBeNull()
  })

  it('the deadline holds within a turn and restarts for the next player', () => {
    const start = ok(decide(timed(null, 'waiting'), 'u0', { action: 'start' }, random, T0)).commit
    const turn = start.state.hand.turn
    const user = USERS[turn]!
    const drew = ok(
      decide(timed(start.state, 'playing', start.view), user, { action: 'move', move: { type: 'draw' } }, random, T0 + 5_000),
    ).commit
    expect(drew.view.deadline).toBe(start.view.deadline)
    const card = drew.state.hand.hands[turn]![0]!
    const passed = ok(
      decide(timed(drew.state, 'playing', drew.view), user, { action: 'move', move: { type: 'discard', card } }, random, T0 + 9_000),
    ).commit
    expect(passed.state.hand.turn).not.toBe(turn)
    expect(passed.view.deadline).toBe(new Date(T0 + 9_000 + 30_000).toISOString())
  })

  it('when time runs out, any seated player can have the computer play that turn', () => {
    const start = ok(decide(timed(null, 'waiting'), 'u0', { action: 'start' }, random, T0)).commit
    const turn = start.state.hand.turn
    const other = USERS[(turn + 1) % 4]!
    const early = decide(timed(start.state, 'playing', start.view), other, { action: 'timeout' }, random, T0 + 10_000)
    expect(early).toMatchObject({ ok: false, status: 409, error: 'not_expired' })
    const late = ok(decide(timed(start.state, 'playing', start.view), other, { action: 'timeout' }, random, T0 + 31_000)).commit
    expect(late.state.hand.turn).not.toBe(turn)
    expect(late.view.deadline).toBe(new Date(T0 + 31_000 + 30_000).toISOString())
  })

  it('a timeout is refused at a table without a timer', () => {
    const start = ok(decide(waiting(), 'u0', { action: 'start' }, random, T0)).commit
    expect(decide(playing(start.state), 'u1', { action: 'timeout' }, random, T0 + 999_000)).toMatchObject({
      ok: false,
      error: 'not_expired',
    })
  })

  it('reads the timeout action', () => {
    expect(parseTableRequest({ table_id: ID, action: 'timeout' })).toEqual({ tableId: ID, action: { action: 'timeout' } })
  })
})
