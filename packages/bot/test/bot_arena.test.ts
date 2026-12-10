// SPDX-License-Identifier: LicenseRef-AresRPG-Source-Available
// © 2026 Sceat — All rights reserved. See LICENSE.
// Arenas: a Kolizeum seat is a wager, and arena and tournament fights are played like any other.
// Owner 2026-11-24.
import { expect, test } from 'bun:test'
import { create_fight } from '@aresrpg/fight'
import type { CharacterRow, FightStateRow, KolizeumLobbyRow, TournamentRow } from '@aresrpg/protocol'

import dungeons from '../../../seed/content/dungeons.json'
import { id } from '../../sdk/test/helpers/transport.ts'
import { arenas_view, tournament_notices, tournament_version } from '../src/arena_actions.ts'
import { next_behavior_action, played_tournaments } from '../src/behavior_plan.ts'
import { next_combat_action } from '../src/combat_plan.ts'
import { fight_checkpoint_id, type GameplayContext } from '../src/gameplay_context.ts'

import { fixture_bot } from './fixture.ts'
import {
  fighter as character,
  fight_character_id as character_id,
  fight_context,
  fight_id,
  placement,
  strike_profile as profile,
  started_fight as started,
} from './fixture_fight.ts'
import { plan_of, run_of } from './fixture_game.ts'

const ally_id = id(77)
const now = 63_000
const [dungeon] = dungeons
const context_of = (checkpoint: ReturnType<typeof placement>, characters: readonly CharacterRow[], chain_ms = now) =>
  fight_context(checkpoint, characters, now, chain_ms)
const plan = (context: GameplayContext, action: Readonly<{ kind: string; payload: object }>) =>
  plan_of({ ...context, command: { ...context.command, ...action } as GameplayContext['command'] })
const free = (patch: Partial<CharacterRow> = {}): CharacterRow => ({
  ...character(),
  id: ally_id,
  custody: 'kiosk',
  active_fight: undefined,
  ...patch,
})
/** A rival of another wallet seated on the other side. */
const with_rival = (checkpoint: ReturnType<typeof placement>) => {
  const seat = structuredClone(checkpoint.contract.fighters[0]!)
  if (seat.kind.type !== 'player') throw new Error('invalid fixture')
  Object.assign(seat.kind, { character: ally_id, owner: id(5) })
  checkpoint.contract.fighters.push(Object.assign(seat, { team: 1n, ready: false }))
  checkpoint.sources.players[ally_id] = structuredClone(checkpoint.sources.players[character_id]!)
  return checkpoint
}

test('an arena seat is a reviewed wager, and arena and match fights use their own doors', () => {
  const lobby_id = id(88)
  const lobby: KolizeumLobbyRow = {
    id: lobby_id,
    fight: fight_id,
    creator: id(5),
    format: 1,
    pledge_mist: '500000000',
    pot_mist: '500000000',
    level_min: 1,
    level_max: 200,
    public: true,
    can_join: true,
    status: 'open',
    fighters: [{ seat: 0, team: 0, character_id: id(6), name: 'rival', classe: 'ikari', level: 12, settled: false }],
  }
  const lobbies = (heroes: readonly CharacterRow[]): GameplayContext => {
    const context = context_of(placement(), heroes)
    return { ...context, snapshot: { ...context.snapshot, kolizeums: [lobby] } }
  }
  const join = (patch: object = {}) => ({
    kind: 'kolizeum_join',
    payload: { character_id: ally_id, kolizeum: lobby_id, side: 1, pledge_mist: '500000000', ...patch },
  })
  expect(plan(lobbies([free()]), join())).toMatchObject({
    input: { kolizeum: lobby_id, fight: fight_id, pledge_mist: 500_000_000n, side: 1, character_id: ally_id },
  })
  // The stake is the one the command read: another pledge is another wager.
  expect(() => plan(lobbies([free()]), join({ pledge_mist: '400000000' }))).toThrow('pledge_changed')
  expect(() => plan(lobbies([free()]), join({ side: 0 }))).toThrow('fight_not_joinable')
  const raiding = free({ dungeon_run: { dungeon: dungeon!.dungeon, room: 1 } })
  expect(() => plan(lobbies([raiding]), join())).toThrow('fight_not_joinable')
  // A seated arena fight: door policy 31 reads as managed and wagered, and its lobby rides the fight row.
  const managed_by = (context: GameplayContext, manager: Partial<FightStateRow>): GameplayContext => ({
    ...context,
    snapshot: {
      ...context.snapshot,
      fights: { [fight_id]: { ...context.snapshot.fights[fight_id]!, ...manager } },
    },
  })
  const arena = started()
  Object.assign(arena.contract, { managed: true, wagered: true })
  const manager = { kolizeum: { id: lobby_id, pledge_mist: lobby.pledge_mist } }
  const seated = managed_by(context_of(arena, [character()]), manager)
  const intent = { fight: fight_id, profiles: [{ character_id, revision: 1, profile }] }
  expect(next_combat_action(intent, seated).action).toMatchObject({ kind: 'fight_turn' })
  const forfeit = { kind: 'fight_forfeit', payload: { character_id } }
  expect(plan(seated, forfeit)).toMatchObject({
    input: { placement: false, mode: { type: 'kolizeum', kolizeum: lobby_id } },
  })
  // Until its lobby row arrives no door is safe to pick.
  expect(() => next_combat_action(intent, context_of(arena, [character()]))).toThrow('unsupported_fight_mode')
  const match = managed_by(context_of(arena, [character()]), { tournament: { id: id(70), index: 3 } })
  expect(plan(match, forfeit)).toMatchObject({
    input: { mode: { type: 'tournament', tournament: id(70), index: 3 } },
  })
  // An arena's clock is unarmed until the lobby is full: a ready hero waits for its rival, however late.
  const filling = with_rival(placement())
  Object.assign(filling.contract, { managed: true, wagered: true, placement_ms: 0n })
  filling.contract.fighters[0]!.ready = true
  const waiting = managed_by(context_of(filling, [character()], 10_000_000), manager)
  expect(next_combat_action(intent, waiting)).toEqual({ state: 'waiting' })
  const before_start = plan(waiting, forfeit)
  expect(before_start).toMatchObject({ input: { placement: true, mode: { type: 'kolizeum' } } })
})

test('a tournament step takes the action the shared rules offer, and pays no more than the fee it named', () => {
  const cup = id(90)
  const seat = (hero: string, owner: string) => ({
    character: hero,
    owner,
    sui_claimed: false,
    token_claimed: false,
    items_claimed: '0',
  })
  const team = (name: string, hero: string, owner: string) => ({
    name,
    revision: '1',
    allowed: [],
    seats: [seat(hero, owner)],
    place: 0,
  })
  const open: TournamentRow = {
    id: cup,
    version: '4',
    name: 'Cup',
    status: 'open',
    organizer: id(5),
    format: 1,
    start_before_ms: 10_000_000,
    entry_fee_mist: '100000000',
    max_level: null,
    sui_bps: [10_000, 0, 0, 0, 0],
    token_bps: [0, 0, 0, 0, 0],
    sui_pool: '0',
    kares_pool: null,
    token_version: '0',
    token_refunded: false,
    token_pool: '0',
    sui_total: '0',
    token_total: '0',
    rewards: [],
    teams: [],
    matches: [],
  }
  const observing = (row: TournamentRow, heroes: readonly CharacterRow[]): GameplayContext => {
    const context = context_of(placement(), heroes)
    return { ...context, snapshot: { ...context.snapshot, tournaments: [row] } }
  }
  const step = (patch: object = {}) => ({
    kind: 'tournament_step',
    payload: { character_id: ally_id, tournament: cup, max_entry_fee_mist: '100000000', ...patch },
  })
  // Registration: the rules offer a free kiosk-held hero the open team that fits, or a team of its own.
  const registering = observing(open, [free()])
  expect(plan(registering, step())).toMatchObject({
    input: {
      action: { kind: 'find', character: ally_id },
      address: fixture_bot.address,
      hero: { name: free().name },
      row: { id: cup, entry_fee_mist: '100000000' },
    },
  })
  expect(() => plan(registering, step({ max_entry_fee_mist: '99999999' }))).toThrow('entry_fee_too_high')
  expect(arenas_view(registering).tournaments[0]).toMatchObject({
    id: cup,
    entry_fee_mist: '100000000',
    next: [{ character_id: ally_id, kind: 'write', name: 'find' }],
  })
  // A hero seated in a fight cannot register, and an unknown event offers nothing.
  expect(() => plan(observing(open, [character()]), step({ character_id }))).toThrow('tournament_idle')
  expect(() => plan(registering, step({ tournament: id(91) }))).toThrow('tournament_idle')
  // Admission: once its match is available the registered hero opens it, with only gas to pay.
  const rival = team('Rivals', id(6), id(5))
  const running: TournamentRow = {
    ...open,
    version: '9',
    status: 'in_progress',
    teams: [team('Ours', ally_id, fixture_bot.address), rival],
    matches: [{ a: 0, b: 1, available_ms: 60_000, state: 1, winner: null, loser: null, fight: null }],
  }
  const admitted = observing(running, [free()])
  expect(plan(admitted, step({ max_entry_fee_mist: '0' })).input.action).toEqual({
    kind: 'enter',
    index: 0,
    character: ally_id,
  })
  // The match is over and nothing is owed: the step fails so a tree moves on to its next leaf.
  const lost: TournamentRow = { ...running, status: 'finished', teams: [{ ...running.teams[0]!, place: 0 }, rival] }
  expect(() => plan(observing(lost, [free()]), step())).toThrow('tournament_idle')
  // Without being asked, a read announces a tournament a hero may still enter, with its prizes and what
  // an unattended hero needs. Once the hero is registered, it says so while no running plan plays it.
  const prize = { place: 1, template: id(40), amount: 1 }
  const funded = { ...open, sui_pool: '2500000000', kares_pool: id(41), token_pool: '7000000000', rewards: [prize] }
  expect(tournament_notices(observing(funded, [free()]), [])).toMatchObject([
    {
      code: 'tournament_open',
      tournament: cup,
      character_ids: [ally_id],
      text: expect.stringMatching(
        /can enter it\. To win: place 1: 2\.5 SUI \+ 1 item\. It is 1 a side.*entry fee is 0\.1 SUI per hero.*exactly 1 hero.*only with 2 complete teams \(0 now\).*60 s.*30 minutes.*combat leaf.*tournament_step/
      ),
    },
  ])
  const hosted = (tournaments?: readonly string[]) => [{ character_id: ally_id, status: 'active', tournaments }]
  expect(tournament_notices(admitted, hosted()).map(({ code }) => code)).toEqual(['tournament_needs_plan'])
  expect(tournament_notices(admitted, hosted([cup]))).toEqual([])
  expect(tournament_notices(observing(lost, [free()]), [])).toEqual([])
  // A tree plays a tournament only when it both takes its steps and fights.
  const leaf = (action: object) => ({ type: 'action' as const, action })
  const steps = leaf({ type: 'call', ...step() })
  const fights = leaf({ type: 'combat', profiles: [] })
  const script = (...children: object[]) =>
    ({ version: '1', objective: { title: 'Cup' }, tree: { type: 'selector', children } }) as never
  expect([
    played_tournaments(script(steps, fights)),
    played_tournaments(script(steps)),
    played_tournaments(undefined),
  ]).toEqual([[cup], [], []])
  // A step is proven by its row moving past the version it read.
  expect([tournament_version(registering.snapshot, cup), tournament_version(admitted.snapshot, cup)]).toEqual([
    '4',
    '9',
  ])
})

test('a hero tree plays a whole bracket unattended, and the reads state the terms of the event', () => {
  const cup = id(90)
  const [second, third] = [id(78), id(79)]
  const rivals = [id(61), id(62), id(63)]
  const seat = (hero: string, owner = fixture_bot.address, patch: object = {}) => ({
    character: hero,
    owner,
    sui_claimed: false,
    token_claimed: false,
    items_claimed: '0',
    ...patch,
  })
  const team = (seats: readonly ReturnType<typeof seat>[], place = 0) => ({
    name: 'A name a player chose',
    revision: '1',
    allowed: [],
    seats,
    place,
  })
  const foes = rivals.map((hero, index) => team([seat(hero, id(5 + index))]))
  const prizes = [
    { place: 1, template: id(40), amount: 1 },
    { place: 1, template: id(42), amount: 2 },
    { place: 3, template: id(40), amount: 1 },
  ]
  const event = (patch: Partial<TournamentRow> = {}): TournamentRow => ({
    id: cup,
    version: '4',
    name: 'Cup',
    status: 'in_progress',
    organizer: id(5),
    format: 1,
    start_before_ms: 1000,
    entry_fee_mist: '0',
    max_level: null,
    sui_bps: [7000, 3000, 0, 0, 0],
    token_bps: [10_000, 0, 0, 0, 0],
    sui_pool: '2000000000',
    kares_pool: id(41),
    token_version: '1',
    token_refunded: false,
    token_pool: '5000000000',
    sui_total: '2000000000',
    token_total: '5000000000',
    rewards: prizes,
    teams: [team([seat(character_id)]), ...foes],
    matches: [],
    ...patch,
  })
  type Match = TournamentRow['matches'][number]
  const match = (patch: Partial<Match> = {}): Match => ({
    a: null,
    b: null,
    available_ms: 1000,
    state: 0,
    winner: null,
    loser: null,
    fight: null,
    ...patch,
  })
  // Four teams: the final, both semi-finals, then the third place match of the two losers.
  const bracket = (...patches: readonly Partial<Match>[]) =>
    [{}, { a: 0, b: 1, state: 1 as const }, { a: 2, b: 3, state: 1 as const }, {}].map((slot, index) =>
      match({ ...slot, ...patches[index] })
    )
  const leaf = (action: object) => ({ type: 'action' as const, action })
  const tree = (hero: string, payload: object = {}) =>
    ({
      version: '1',
      objective: { title: 'Cup' },
      tree: {
        type: 'loop',
        child: {
          type: 'selector',
          children: [
            leaf({ type: 'combat', profiles: [{ character_id: hero, profile }] }),
            leaf({
              type: 'call',
              kind: 'tournament_step',
              payload: { character_id: hero, tournament: cup, max_entry_fee_mist: '0', ...payload },
            }),
            { type: 'wait' },
          ],
        },
      },
    }) as never
  const run = run_of(tree(character_id), { character_id })
  const idle = () => character({ custody: 'kiosk', active_fight: undefined })
  /** One read of the game: the event, this wallet's heroes and, for a seated hero, its fight. */
  const scene = (
    row: TournamentRow,
    heroes: readonly CharacterRow[],
    chain_ms: number,
    fight: ReturnType<typeof placement> = placement(),
    index: number | null = 1
  ): GameplayContext => {
    const context = fight_context(fight, heroes, chain_ms, chain_ms)
    const seated = {
      ...context.snapshot.fights[fight_id]!,
      ...(index === null ? {} : { tournament: { id: cup, index } }),
    }
    return { ...context, snapshot: { ...context.snapshot, tournaments: [row], fights: { [fight_id]: seated } } }
  }
  /** What the tree does on this read: a fight command, the tournament action its step takes, or a wait. */
  const does = (context: GameplayContext, played = run) => {
    const { state, action } = next_behavior_action(played, null, context)
    if (action?.kind !== 'tournament_step') return action?.kind ?? state
    return plan(context, action).input.action
  }
  const step = (context: GameplayContext, payload: object = {}) =>
    plan(context, {
      kind: 'tournament_step',
      payload: { character_id, tournament: cup, max_entry_fee_mist: '0', ...payload },
    }).input.action

  // Registration, three a side: one hero founds the team, and the same step seats the wallet's next hero.
  const trio = (seats: readonly string[], teams: readonly ReturnType<typeof team>[] = []) =>
    event({
      status: 'open',
      format: 3,
      start_before_ms: 10_000_000,
      teams: [...(seats.length ? [team(seats.map((hero) => seat(hero)))] : []), ...teams],
    })
  const mates = [idle(), free({ id: second, name: 'Second' }), free({ id: third, name: 'Third' })]
  expect(does(scene(trio([]), mates, 6000))).toEqual({ kind: 'find', character: character_id })
  const alone = scene(trio([character_id]), mates, 6000)
  expect(does(alone)).toEqual({ kind: 'join', team: 0, revision: '1', character: second })
  // The read states the terms: seats and complete teams against the minimum, the windows, each place.
  const [listed] = arenas_view(alone).tournaments
  expect(listed).toMatchObject({
    format: 3,
    team_seats: [1],
    complete_teams: 0,
    minimum_teams: 4,
    wallet_team: { team: 0, seats: 1, complete: false },
    admission_ms: 60_000,
    match_cap_ms: 1_800_000,
    wallet_match: null,
    prizes: [
      { place: 1, sui_mist: '1400000000', kares: '5000000000', items: [{ amount: 1 }, { amount: 2 }] },
      { place: 2, sui_mist: '600000000', kares: '0', items: [] },
      { place: 3, sui_mist: '0', kares: '0', items: [{ amount: 1 }] },
    ],
  })
  expect(JSON.stringify(listed)).not.toContain('A name a player chose')
  const told = (context: GameplayContext) =>
    tournament_notices(context, [{ character_id, status: 'active', tournaments: [cup] }])
  expect(told(alone)).toMatchObject([
    {
      code: 'tournament_open',
      character_ids: [second, third],
      text: expect.stringMatching(/exactly 3 heroes.*4 complete teams \(0 now\)/),
    },
    {
      code: 'tournament_team_incomplete',
      character_ids: [character_id],
      text: expect.stringMatching(/1 of 3 seats and needs 2 more/),
    },
  ])
  // A hero in a fight cannot register this instant, and its player is still told the event exists.
  expect(told(scene(trio([]), [character()], 6000, placement(), null))).toMatchObject([
    {
      code: 'tournament_open',
      character_ids: [character_id],
      text: expect.stringMatching(/Fixture can enter once out of the current fight/),
    },
  ])
  // A full team waits for the start. At the start time anybody starts a viable event, or expires one
  // that lacks complete teams: nothing else can happen to it, and the incomplete team never plays.
  const full = trio([character_id, second, third])
  expect(does(scene(full, mates, 6000))).toBe('waiting')
  // Each seated hero needs its own running tree: the two without one are named.
  expect(told(scene(full, mates, 6000))).toMatchObject([
    { code: 'tournament_needs_plan', character_ids: [second, third] },
  ])
  expect(does(scene(full, mates, 10_000_001))).toEqual({ kind: 'expire' })
  const filled = trio(
    [character_id, second, third],
    [0, 1, 2].map((n) => team(rivals.map((hero) => seat(hero, id(5 + n)))))
  )
  expect(does(scene(filled, mates, 10_000_001))).toEqual({ kind: 'start' })
  const left_out = event({
    format: 3,
    teams: [team([seat(character_id)]), ...foes],
    matches: bracket({}, { a: 1, b: 2 }, { a: 3, b: 3 }),
  })
  expect(does(scene(left_out, [idle()], 6000))).toBe('waiting')

  // Admission: a free hero opens its match, or joins the fight its rival opened, within the window.
  const semi = (patch: Partial<Match> = {}) => event({ matches: bracket({}, patch) })
  expect(arenas_view(scene(semi(), [idle()], 6000)).tournaments[0]!.wallet_match).toEqual({
    index: 1,
    state: 'admission',
    available_ms: 1000,
  })
  expect(does(scene(semi(), [idle()], 6000))).toEqual({ kind: 'enter', index: 1, character: character_id })
  expect(does(scene(semi({ fight: fight_id, phase: 'placement', joined: [rivals[0]!] }), [idle()], 6000))).toEqual({
    kind: 'enter',
    index: 1,
    character: character_id,
  })
  // A hero still in a hunt when its match opens plays the hunt, and misses the admission.
  expect(does(scene(semi(), [character()], 6000, placement(), null))).toBe('fight_ready')
  // Nobody came: the match can only end with no winner, which a tree never decides by itself.
  const deserted = scene(semi(), [idle()], 61_001)
  expect(does(deserted)).toBe('waiting')
  expect(() => step(deserted)).toThrow('tournament_confirm_required')
  expect(step(deserted, { confirm: true })).toEqual({ kind: 'crank', index: 1 })
  // The other semi-final is the dead one: the winner waits on it, so its tree ends it and the bracket
  // moves on (owner 2026-12-08). A match that was opened is left to its players, even past the cap.
  const won_semi = { state: 2 as const, winner: 0, loser: 1 }
  expect(does(scene(event({ matches: bracket({}, won_semi) }), [idle()], 61_001))).toEqual({ kind: 'crank', index: 2 })
  expect(does(scene(event({ matches: bracket({}, won_semi) }), [idle()], 60_999))).toBe('waiting')
  const stuck = { fight: id(95), phase: 'active' as const }
  expect(does(scene(event({ matches: bracket({}, won_semi, stuck) }), [idle()], 1000 + 1_800_001))).toBe('waiting')
  // The rival opened and this hero never came: the same step hands the rival its walkover.
  const absent = scene(semi({ fight: fight_id, phase: 'placement', joined: [rivals[0]!] }), [idle()], 61_001)
  expect(does(absent)).toEqual({ kind: 'crank', index: 1 })

  // Placement: the hero readies its seat and waits for the missing seats until admission closes. It
  // then starts the match itself, and takes the walkover when no rival came.
  const seats_of = (ready: readonly boolean[]) => {
    const fight = ready.length > 1 ? with_rival(placement()) : placement()
    fight.contract.fighters.splice(1, 1)
    fight.contract.fighters.forEach((fighter, index) => Object.assign(fighter, { ready: ready[index] }))
    return Object.assign(fight, { contract: Object.assign(fight.contract, { managed: true }) })
  }
  const placing = semi({ fight: fight_id, phase: 'placement', joined: [character_id] })
  expect(does(scene(placing, [character()], 6000, seats_of([false])))).toBe('fight_ready')
  expect(does(scene(placing, [character()], 6000, seats_of([true])))).toBe('waiting')
  expect(does(scene(placing, [character()], 61_001, seats_of([true])))).toEqual({ kind: 'crank', index: 1 })
  expect(does(scene(placing, [character()], 6000, seats_of([true, false])))).toBe('waiting')
  // Every seated hero is ready while a larger roster still fills: the crank is refused until the window closes.
  expect(does(scene(placing, [character()], 6000, seats_of([true, true])))).toBe('waiting')
  expect(does(scene(placing, [character()], 61_001, seats_of([true, true])))).toBe('fight_start')
  expect(does(scene(placing, [character()], 61_001, seats_of([true, false])))).toBe('fight_start')

  // Combat: the hero plays its own turn, and passes a turn its rival left unplayed or a dead seat.
  const twin = create_fight({ state: seats_of([true, true]), mode: 'local', seed: 91n })
  expect(twin.apply({ type: 'start', observed_ms: 60_000n }).error).toBeNull()
  const live = twin.state()
  const fighting = semi({ fight: fight_id, phase: 'active', joined: [character_id, rivals[0]!] })
  const turn_of = (seat_index: bigint, dead = false) => {
    const fight = structuredClone(live)
    fight.contract.turn_ptr = BigInt(fight.contract.queue.indexOf(seat_index))
    fight.contract.fighters[1]!.dead = dead
    return fight
  }
  expect(does(scene(fighting, [character()], 65_000, turn_of(0n)))).toBe('fight_turn')
  expect(does(scene(fighting, [character()], 65_000, turn_of(1n)))).toBe('waiting')
  expect(does(scene(fighting, [character()], 60_000 + 45_001, turn_of(1n)))).toBe('fight_crank')
  expect(does(scene(fighting, [character()], 65_000, turn_of(1n, true)))).toBe('fight_crank')
  // Past the match cap the hero still plays: only an explicit command ends a match with no winner.
  expect(does(scene(fighting, [character()], 1000 + 1_800_001, turn_of(0n)))).toBe('fight_turn')

  // The end: the hero settles its seat, which records the match. A hero whose next match already
  // admits settles first, then enters it; the loser of a semi-final goes on to the third place match.
  const over = structuredClone(live)
  over.contract.ended = true
  const ended = semi({ fight: fight_id, phase: 'ended', joined: [character_id, rivals[0]!] })
  expect(does(scene(ended, [character()], 120_000, over))).toBe('fight_settle')
  const won = { state: 2 as const, winner: 0, loser: 1, fight: fight_id, phase: 'ended' as const }
  const final = event({
    matches: bracket({ a: 0, b: 2, state: 1, available_ms: 200_000 }, won, { state: 2, winner: 2, loser: 3 }),
  })
  expect(does(scene(final, [character()], 201_000, over))).toBe('fight_settle')
  expect(does(scene(final, [idle()], 201_000))).toEqual({ kind: 'enter', index: 0, character: character_id })
  const lost = { ...won, winner: 1, loser: 0 }
  const bronze = event({
    matches: bracket(
      { a: 1, b: 2, state: 1 },
      lost,
      { state: 2, winner: 2, loser: 3 },
      { a: 0, b: 3, state: 1, available_ms: 200_000 }
    ),
  })
  expect(does(scene(bronze, [idle()], 201_000))).toEqual({ kind: 'enter', index: 3, character: character_id })

  // Prizes: one claim a step, both coin pools together, then each item, then nothing is owed.
  const podium = (claimed: object) =>
    event({ status: 'finished', teams: [team([seat(character_id, fixture_bot.address, claimed)], 1), ...foes] })
  const claims = [
    {},
    { sui_claimed: true, token_claimed: true },
    { sui_claimed: true, token_claimed: true, items_claimed: '1' },
  ]
  expect(claims.map((claimed) => does(scene(podium(claimed), [idle()], 300_000)))).toEqual([
    { kind: 'coins', team: 0, seat: 0 },
    { kind: 'item', team: 0, seat: 0, reward: 0 },
    { kind: 'item', team: 0, seat: 0, reward: 1 },
  ])
  const paid = podium({ sui_claimed: true, token_claimed: true, items_claimed: '3' })
  expect(does(scene(paid, [idle()], 300_000))).toBe('waiting')
  // A cancelled event leaves the tree waiting once its KARES went back to the organizer.
  expect(does(scene(event({ status: 'cancelled', token_refunded: true }), [idle()], 300_000))).toBe('waiting')
})
