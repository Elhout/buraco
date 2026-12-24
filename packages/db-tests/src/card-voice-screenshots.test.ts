import type { PGlite, Transaction } from '@electric-sql/pglite'
import { beforeAll, describe, expect, it } from 'vitest'
import { type Club, rpc, seedClub } from './fixtures'
import { actAs, asService, createDb, createUser, inTx, rejects } from './harness'

// Table voice: signalling goes through card_voice_signal, which stamps who sent it and their role
// (player or watcher) and broadcasts it on the table's private Realtime topic. Watchers may listen
// only: they can never offer, and their answer may not carry a sending direction.
// Screenshots: anyone at the table (player or watcher) reports one; everyone at the table reads it.

let db: PGlite
let club: Club
let outsider: string

beforeAll(async () => {
  db = await createDb()
  club = await seedClub(db, 'Voice', 3)
  outsider = await createUser(db, 'Voice-Outsider')
}, 120_000)

const p = (i: 0 | 1 | 2 | 3) => club.players[i]
const watcher = () => club.others[0]!
const watcher2 = () => club.others[1]!
const bystander = () => club.others[2]!

const waitingTable = async (tx: Transaction): Promise<string> => {
  await actAs(tx, p(0))
  const id = await rpc<string>(tx, 'public.create_card_table($1)', [club.clubId])
  for (const i of [1, 2, 3] as const) {
    await actAs(tx, p(i))
    await rpc(tx, 'public.sit_card_table($1, $2)', [id, i])
  }
  return id
}

/** A table being played, with one member watching seat 0 and another watching seat 1. */
const playingTable = async (tx: Transaction): Promise<string> => {
  const id = await waitingTable(tx)
  await asService(tx, () =>
    rpc<boolean>(tx, 'public.card_table_commit($1, $2, $3, $4::jsonb, $5::jsonb, $6::jsonb)', [
      id,
      0,
      'playing',
      JSON.stringify({ turn: 0, winner: null, phase: 'draw' }),
      JSON.stringify({ secret: 'deck' }),
      JSON.stringify([[1], [2], [3], [4]]),
    ]),
  )
  await actAs(tx, watcher())
  await rpc(tx, 'public.watch_card_table($1, $2)', [id, 0])
  await actAs(tx, watcher2())
  await rpc(tx, 'public.watch_card_table($1, $2)', [id, 1])
  return id
}

const signal = async (tx: Transaction, user: string, id: string, to: string | null, kind: string, data: object = {}) => {
  await actAs(tx, user)
  return rpc(tx, 'public.card_voice_signal($1, $2, $3, $4::jsonb)', [id, to, kind, JSON.stringify(data)])
}

type Sent = {
  topic: string
  event: string
  private: boolean
  payload: { from: string; role: string; to: string | null; kind: string; data: Record<string, unknown> }
}
const sent = async (tx: Transaction): Promise<Sent[]> => {
  await tx.exec('reset role')
  const { rows } = await tx.query<Sent>('select topic, event, private, payload from realtime.messages order by id')
  return rows
}

const SDP = (direction: string) => `v=0\r\no=- 1 2 IN IP4 127.0.0.1\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\na=mid:0\r\na=${direction}\r\n`

describe('card_voice_signal', () => {
  it("stamps the sender and their role and broadcasts on the table's private topic", () =>
    inTx(db, async (tx) => {
      const id = await playingTable(tx)
      await signal(tx, p(0), id, null, 'hello', { muted: true })
      await signal(tx, p(0), id, p(1), 'offer', { sdp: SDP('sendrecv'), from: 'someone-else', role: 'watcher' })
      await signal(tx, watcher(), id, null, 'hello', { muted: true })
      const rows = await sent(tx)
      expect(rows.map((r) => [r.topic, r.event, r.private])).toEqual(Array(3).fill([`card-voice:${id}`, 'signal', true]))
      expect(rows[0]!.payload).toMatchObject({ from: p(0), role: 'player', to: null, kind: 'hello', data: { muted: true } })
      // Whatever the body claims, the stamped sender and role are the caller's own.
      expect(rows[1]!.payload).toMatchObject({ from: p(0), role: 'player', to: p(1), kind: 'offer' })
      expect(rows[2]!.payload).toMatchObject({ from: watcher(), role: 'watcher', to: null, kind: 'hello' })
    }))

  it("only the table's players and its watchers may signal, and only to people at the table", () =>
    inTx(db, async (tx) => {
      const id = await playingTable(tx)
      await rejects(tx, () => signal(tx, bystander(), id, null, 'hello'), /not at this table/)
      await rejects(tx, () => signal(tx, outsider, id, null, 'hello'), /not at this table/)
      await rejects(tx, () => signal(tx, p(0), id, bystander(), 'offer', { sdp: SDP('sendrecv') }), /not at this table/)
      await rejects(tx, () => signal(tx, p(0), id, p(0), 'offer', { sdp: SDP('sendrecv') }), /yourself/)
      await rejects(tx, () => signal(tx, p(0), id, null, 'offer', { sdp: SDP('sendrecv') }), /needs a receiver/)
      await rejects(tx, () => signal(tx, p(0), id, p(1), 'shout'), /unknown kind/)
      await rejects(tx, () => signal(tx, p(0), id, p(1), 'ice', { blob: 'x'.repeat(20_000) }), /too large/)
      expect(await sent(tx)).toHaveLength(0)
    }))

  it('a watcher can only listen: no offer, no sending direction in an answer, always muted', () =>
    inTx(db, async (tx) => {
      const id = await playingTable(tx)
      await rejects(tx, () => signal(tx, watcher(), id, p(0), 'offer', { sdp: SDP('recvonly') }), /watchers cannot/)
      await rejects(tx, () => signal(tx, watcher(), id, p(0), 'answer', { sdp: SDP('sendrecv') }), /listen only/)
      await rejects(tx, () => signal(tx, watcher(), id, p(0), 'answer', { sdp: SDP('sendonly') }), /listen only/)
      await rejects(tx, () => signal(tx, watcher(), id, p(0), 'answer', {}), /listen only/)
      // Two watchers never connect to each other.
      await rejects(tx, () => signal(tx, watcher(), id, watcher2(), 'here'), /watchers cannot/)
      await signal(tx, watcher(), id, p(0), 'answer', { sdp: SDP('recvonly') })
      await signal(tx, watcher(), id, p(0), 'ice', { candidate: 'candidate:1 1 udp 1 10.0.0.1 9 typ host' })
      await signal(tx, watcher(), id, null, 'state', { muted: false })
      await signal(tx, watcher(), id, null, 'hello', { muted: false })
      const rows = await sent(tx)
      expect(rows.map((r) => r.payload.kind)).toEqual(['answer', 'ice', 'state', 'hello'])
      // A watcher is announced as muted whatever their app says.
      expect(rows[2]!.payload.data).toEqual({ muted: true })
      expect(rows[3]!.payload.data).toEqual({ muted: true })
      // A player may offer to a watcher (sending only is the app's choice; the server allows any).
      await signal(tx, p(0), id, watcher(), 'offer', { sdp: SDP('sendonly') })
    }))

  it('no voice before the game starts, and none at an ended table', () =>
    inTx(db, async (tx) => {
      const id = await waitingTable(tx)
      await rejects(tx, () => signal(tx, p(0), id, null, 'hello'), /not being played/)
      const playing = await playingTable(tx)
      await actAs(tx, p(0))
      await rpc(tx, 'public.end_card_table($1)', [playing])
      await rejects(tx, () => signal(tx, p(0), playing, null, 'hello'), /not being played/)
    }))

  it('signed-out callers cannot signal', () =>
    inTx(db, async (tx) => {
      const id = await playingTable(tx)
      await actAs(tx, null)
      await rejects(tx, () => rpc(tx, 'public.card_voice_signal($1, $2, $3, $4::jsonb)', [id, null, 'hello', '{}']), /permission denied/)
    }))
})

describe('the voice topic', () => {
  const canListen = async (tx: Transaction, user: string, topic: string): Promise<boolean> => {
    await actAs(tx, user)
    await tx.query(`select set_config('realtime.topic', $1, true)`, [topic])
    const { rows } = await tx.query<{ n: number }>('select count(*)::int as n from realtime.messages')
    return rows[0]!.n > 0
  }

  it("can be joined by the table's players and watchers only; nobody can broadcast into it directly", () =>
    inTx(db, async (tx) => {
      const id = await playingTable(tx)
      const other = await playingTable(tx)
      await signal(tx, p(0), id, null, 'hello')
      const topic = `card-voice:${id}`
      for (const user of [p(0), p(3), watcher(), watcher2()]) expect(await canListen(tx, user, topic)).toBe(true)
      for (const user of [bystander(), outsider]) expect(await canListen(tx, user, topic)).toBe(false)
      // Reading under another topic's name gives nothing, and a broken name is simply refused.
      expect(await canListen(tx, bystander(), `card-voice:${other}`)).toBe(false)
      expect(await canListen(tx, p(0), 'card-voice:not-a-table')).toBe(false)
      expect(await canListen(tx, p(0), 'something-else')).toBe(false)
      await actAs(tx, p(0))
      await rejects(
        tx,
        () => tx.query(`insert into realtime.messages (topic, event, payload, private) values ($1, 'signal', '{}'::jsonb, true)`, [topic]),
        /row-level security/,
      )
    }))

  it('card_table_role says how you are at a table', () =>
    inTx(db, async (tx) => {
      const id = await playingTable(tx)
      const role = async (user: string) => {
        await actAs(tx, user)
        return rpc<string | null>(tx, 'public.card_table_role($1)', [id])
      }
      expect(await role(p(2))).toBe('player')
      expect(await role(watcher())).toBe('watcher')
      expect(await role(bystander())).toBeNull()
      expect(await role(outsider)).toBeNull()
    }))
})

describe('report_card_screenshot', () => {
  const shots = async (tx: Transaction, user: string, id: string) => {
    await actAs(tx, user)
    const { rows } = await tx.query<{ user_id: string }>(
      'select user_id from public.card_table_screenshots where table_id = $1 order by id',
      [id],
    )
    return rows.map((r) => r.user_id)
  }
  const report = async (tx: Transaction, user: string, id: string) => {
    await actAs(tx, user)
    return rpc<boolean>(tx, 'public.report_card_screenshot($1)', [id])
  }

  it("a player's or a watcher's screenshot is recorded and everyone at the table can read it", () =>
    inTx(db, async (tx) => {
      const id = await playingTable(tx)
      expect(await report(tx, p(1), id)).toBe(true)
      expect(await report(tx, watcher(), id)).toBe(true)
      for (const user of [p(0), p(1), p(2), p(3), watcher(), watcher2()]) expect(await shots(tx, user, id)).toEqual([p(1), watcher()])
      // Members who neither play nor watch, and people outside the club, see nothing.
      expect(await shots(tx, bystander(), id)).toEqual([])
      expect(await shots(tx, outsider, id)).toEqual([])
    }))

  it('only people at the table can report, and only while there is a game to see', () =>
    inTx(db, async (tx) => {
      const id = await playingTable(tx)
      await rejects(tx, () => report(tx, bystander(), id), /not at this table/)
      await rejects(tx, () => report(tx, outsider, id), /not at this table/)
      const waiting = await waitingTable(tx)
      await rejects(tx, () => report(tx, p(0), waiting), /not being played/)
      await actAs(tx, null)
      await rejects(tx, () => rpc(tx, 'public.report_card_screenshot($1)', [id]), /permission denied/)
    }))

  it('cannot be spammed: one notice per person per table every 10 seconds', () =>
    inTx(db, async (tx) => {
      const id = await playingTable(tx)
      expect(await report(tx, p(0), id)).toBe(true)
      expect(await report(tx, p(0), id)).toBe(false)
      expect(await report(tx, p(0), id)).toBe(false)
      // Someone else is not held back by it.
      expect(await report(tx, p(1), id)).toBe(true)
      expect(await shots(tx, p(2), id)).toEqual([p(0), p(1)])
      await tx.exec('reset role')
      await tx.query(`update public.card_table_screenshots set created_at = now() - interval '11 seconds' where user_id = $1`, [p(0)])
      expect(await report(tx, p(0), id)).toBe(true)
      expect(await shots(tx, p(2), id)).toEqual([p(0), p(1), p(0)])
    }))

  it('rows can only be written through the function, and go when the table is deleted', () =>
    inTx(db, async (tx) => {
      const id = await playingTable(tx)
      await actAs(tx, p(0))
      await rejects(
        tx,
        () => tx.query('insert into public.card_table_screenshots (table_id, user_id) values ($1, $2)', [id, p(0)]),
        /permission denied/,
      )
      await report(tx, p(0), id)
      await tx.exec('reset role')
      await tx.query('delete from public.card_tables where id = $1', [id])
      const { rows } = await tx.query('select 1 from public.card_table_screenshots where table_id = $1', [id])
      expect(rows).toHaveLength(0)
    }))
})
