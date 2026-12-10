// SPDX-License-Identifier: LicenseRef-AresRPG-Source-Available
// © 2026 Sceat — All rights reserved. See LICENSE.
// Arenas: Kolizeum lobbies, where a seat is a wager, and tournaments, where it is a registration. The
// game already pushes both to every seated wallet. The bot reads them here, stakes only through a
// command that names the exact pledge, and takes its tournament actions from the rules the game
// client plays by (`@aresrpg/protocol/tournament-rules`): it decides nothing of its own.
import type { CharacterRow, TournamentRow } from '@aresrpg/protocol'
import { kolizeum_joinable } from '@aresrpg/protocol/kolizeum'
import {
  ADMISSION_MS,
  TOURNAMENT_MATCH_MS,
  match_kind,
  tournament_next_action,
  tournament_owned_match,
  tournament_podium,
  tournament_registration,
  type TournamentAction,
  type TournamentViewer,
} from '@aresrpg/protocol/tournament-rules'
import { sui_from_mist } from '@aresrpg/sdk'
import { run_tournament_action } from '@aresrpg/sdk/tournament-play'

import type { ActorSnapshot } from './actor_snapshot.ts'
import {
  custody_of,
  gameplay_action,
  gameplay_observation_ready,
  gameplay_observed_ms,
  owned_character,
  type GameplayContext,
} from './gameplay_context.ts'
import { decimal, decode, identifier, object_schema } from './gameplay_schema.ts'
import { template_items } from './loot_boxes.ts'

type JoinPayload = Readonly<{ character_id: string; kolizeum: string; side: 0 | 1; pledge_mist: string }>
const join_schema = object_schema({
  character_id: identifier,
  kolizeum: identifier,
  side: { type: 'integer', minimum: 0, maximum: 1 },
  pledge_mist: decimal,
})
const parse_join = (value: unknown) => decode<JoinPayload>(join_schema, value)
/** A hero that holds no seat, run or ambush anywhere: the only one that may take an arena seat. */
const free = (character: CharacterRow) =>
  [!character.active_fight, !character.ambush, !character.dungeon_run].every(Boolean)
/** The stake is the one the command reviewed: a lobby whose pledge differs is another wager. */
const validate_kolizeum_join = (context: GameplayContext) => {
  const payload = parse_join(context.command.payload)
  const character = owned_character(context, payload.character_id)
  const lobby = context.snapshot.kolizeums.find(({ id }) => id === payload.kolizeum)
  if (!lobby || !free(character) || !kolizeum_joinable(lobby, character, payload.side))
    throw new Error('fight_not_joinable')
  if (lobby.pledge_mist !== payload.pledge_mist) throw new Error('pledge_changed')
  return {
    input: {
      kolizeum: lobby.id,
      fight: lobby.fight,
      pledge_mist: BigInt(lobby.pledge_mist),
      side: payload.side,
      character_id: character.id,
      custody: custody_of(character),
    },
  }
}
type StepPayload = Readonly<{
  character_id: string
  tournament: string
  max_entry_fee_mist: string
  confirm?: boolean
}>
const step_schema = {
  ...object_schema({
    character_id: identifier,
    tournament: identifier,
    max_entry_fee_mist: decimal,
    confirm: { type: 'boolean' },
  }),
  required: ['character_id', 'tournament', 'max_entry_fee_mist'],
}
const parse_step = (value: unknown) => decode<StepPayload>(step_schema, value)
/** The wallet as the tournament rules see it: this hero first, on the chain's own clock. */
const viewer_of = (context: GameplayContext, character: CharacterRow | null): TournamentViewer => {
  const ready = gameplay_observation_ready(context)
  return {
    address: context.address,
    character,
    characters: context.snapshot.characters,
    now_ms: ready ? Number(gameplay_observed_ms(context)) : null,
    observed_ms: ready ? context.snapshot.clock!.chain_ms : null,
  }
}
/** The one action the rules offer now: a write, or the first prize still owed. */
const offered = (row: TournamentRow, viewer: TournamentViewer) => {
  const next = tournament_next_action(row, viewer)
  if (next.kind === 'write') return { action: next.action, confirm: next.confirm }
  return next.kind === 'claims' ? { action: next.actions[0]!, confirm: false } : null
}
/** A match no hero entered and no team of this wallet plays in: it waits on it, and nothing else. */
const abandoned_feeder = (row: TournamentRow, action: TournamentAction, address: string) => {
  const match = action.kind === 'crank' ? row.matches[action.index] : undefined
  const plays = [match?.a, match?.b].some(
    (team) => team != null && row.teams[team]!.seats.some(({ owner }) => owner === address)
  )
  return match !== undefined && match.fight === null && !plays
}
/** Registration is the only tournament action that pays more than gas. */
const pays_entry = (action: TournamentAction) => ['find', 'join', 'create'].includes(action.kind)
const validate_tournament_step = (context: GameplayContext) => {
  const payload = parse_step(context.command.payload)
  const character = owned_character(context, payload.character_id)
  const row = context.snapshot.tournaments.find(({ id }) => id === payload.tournament)
  const step = row && offered(row, viewer_of(context, character))
  if (!row || !step) throw new Error('tournament_idle')
  // Ending a match with no winner is final for both teams: only an explicit command does it. A match
  // nobody opened that the wallet only waits on is already dead, so a tree ends it and its bracket moves.
  if (step.confirm && !payload.confirm && !abandoned_feeder(row, step.action, context.address))
    throw new Error('tournament_confirm_required')
  if (pays_entry(step.action) && BigInt(row.entry_fee_mist) > BigInt(payload.max_entry_fee_mist))
    throw new Error('entry_fee_too_high')
  const actor = 'character' in step.action ? owned_character(context, step.action.character) : null
  const hero = actor ? { name: actor.name, custody: custody_of(actor) } : undefined
  return { input: { row, action: step.action, address: context.address, hero } }
}
export const tournament_version = (snapshot: ActorSnapshot, tournament: unknown): string | undefined =>
  snapshot.tournaments.find(({ id }) => id === tournament)?.version
export const ARENA_ACTIONS = {
  tournament_step: gameplay_action({
    description:
      'Take the one action the tournament rules offer an owned hero now, as bot_arenas shows it in next: register it (join the open team that fits, or found one named after the hero), add it to the wallet team, open or join its match during the admission window, record a finished match, start or expire the event, or claim a prize. Registration pays the event entry fee and is refused above max_entry_fee_mist; every other action costs only gas. Ending a match with no winner needs confirm: true, except a match nobody opened that the wallet team does not play in but waits on, which the step ends by itself. With nothing to do it fails with tournament_idle, so a tree falls through it: a combat leaf, then a call leaf of this kind, then wait. The seated match is played by the ordinary fight commands or the combat leaf, which readies the hero, starts the match when admission closes, passes a turn nobody played and settles, and the first settlement records the match.',
    input_schema: step_schema,
    parse: parse_step,
    validate: validate_tournament_step,
    execute: (sdk, { row, action, ...by }) => run_tournament_action(sdk.tournament, row, action, by),
  }),
  kolizeum_join: gameplay_action({
    description:
      'Stake the exact pledge of an open Kolizeum lobby and seat an owned kiosk-held hero on one of its sides. pledge_mist must equal the lobby pledge read in bot_arenas, or the command is refused. The pledge leaves the wallet now; the winners share the pot less the Kolizeum cut. The hero then plays through the ordinary fight commands or its combat leaf, and fight_forfeit before the start returns the pledge.',
    input_schema: join_schema,
    parse: parse_join,
    validate: validate_kolizeum_join,
    execute: (sdk, input) => sdk.kolizeum.join(input),
  }),
}
/** The observed state that proves a certified arena action took effect. */
export const arena_projected = (kind: string, character: CharacterRow): boolean | undefined =>
  kind === 'kolizeum_join' ? character.custody === 'fight' && Boolean(character.active_fight) : undefined
/** The arenas view: every lobby this wallet may see, and each tournament with what the rules offer each hero. */
export const arenas_view = (context: GameplayContext) => {
  const { kolizeums, tournaments, characters } = context.snapshot
  return {
    kolizeums,
    tournaments: tournaments.map((row) => ({
      id: row.id,
      status: row.status,
      format: row.format,
      start_before_ms: row.start_before_ms,
      entry_fee_mist: row.entry_fee_mist,
      max_level: row.max_level,
      teams: row.teams.length,
      ...settings(row, context),
      matches: row.matches.length,
      sui_pool: row.sui_pool,
      token_pool: row.token_pool,
      next: characters.map((character) => ({
        character_id: character.id,
        ...tournament_next_action(row, viewer_of(context, character)),
      })),
    })),
  }
}

type PlayingRun = Readonly<{ character_id: string; status: string; tournaments?: readonly string[] }>
/** What each place wins, from the podium the game page shows: its share of each coin pool and its item
 * prizes by content name. An item this content does not name is still counted. */
const prize_places = (row: TournamentRow, context: GameplayContext) => {
  const named = template_items(context, 'Bot tournament notices')
  return tournament_podium(row)
    .filter(({ sui, kares, items }) => sui > 0n || kares > 0n || items.length > 0)
    .map(({ place, sui, kares, items }) => ({
      place,
      sui_mist: String(sui),
      kares: String(kares),
      items: items.map(({ template, amount }) => ({ name: named.get(template)?.name ?? 'item', amount })),
    }))
}
/** The settings a player must know before entering, all read from the shared rules: who starts, when a
 * match admits its heroes, and what each place wins. Counts only: no name a player chose (BOTAI-1). */
const settings = (row: TournamentRow, context: GameplayContext) => {
  const { complete, minimum } = tournament_registration(row)
  const viewer = viewer_of(context, null)
  const own = row.teams.findIndex(({ seats }) => seats.some(({ owner }) => owner === context.address))
  const index = tournament_owned_match(row, viewer)
  const match = row.matches[index]
  return {
    team_seats: row.teams.map(({ seats }) => seats.length),
    complete_teams: complete,
    minimum_teams: minimum,
    wallet_team:
      own < 0
        ? null
        : { team: own, seats: row.teams[own]!.seats.length, complete: row.teams[own]!.seats.length === row.format },
    admission_ms: ADMISSION_MS,
    match_cap_ms: TOURNAMENT_MATCH_MS,
    prizes: prize_places(row, context),
    wallet_match: match ? { index, state: match_kind(match, viewer.now_ms), available_ms: match.available_ms } : null,
  }
}
/** What the tournament pays, as a player would read it: each place with its coins and items. */
const prizes = (row: TournamentRow, context: GameplayContext) =>
  prize_places(row, context)
    .map(({ place, sui_mist, kares, items }) => {
      const coins = [
        ...(BigInt(sui_mist) > 0n ? [`${sui_from_mist(BigInt(sui_mist))} SUI`] : []),
        ...(BigInt(kares) > 0n ? [`${sui_from_mist(BigInt(kares))} KARES`] : []),
      ]
      return `place ${place}: ${[...coins, ...items.map(({ name, amount }) => `${amount} ${name}`)].join(' + ')}`
    })
    .join('; ')
const seconds = (ms: number) => `${ms / 1000} s`
/** The rules of entry and of a match, in one sentence each, with the event's own numbers. */
const terms = (row: TournamentRow) => {
  const { complete, minimum } = tournament_registration(row)
  return `Only a complete team of exactly ${row.format} ${row.format === 1 ? 'hero' : 'heroes'} enters the bracket, and a wallet holds one team. The event starts only with ${minimum} complete teams (${complete} now); with fewer it is cancelled at the start time and a paid entry fee is not returned. A match admits its heroes for ${seconds(ADMISSION_MS)} after it opens: a hero still in another fight then misses it, so a tournament hero must not hunt, gather or raid during the event. A match not won ${TOURNAMENT_MATCH_MS / 60_000} minutes after it opened can be ended with no winner.`
}
const HOW =
  'To play it without the player watching, the hero needs a running behavior tree: a loop over a selector of a combat leaf whose profile fights players, then a call leaf of kind tournament_step naming this tournament (with max_entry_fee_mist), then wait, and no leaf that starts another fight. That tree registers, enters and readies its match, starts it when admission closes, plays its turns, passes a turn nobody played, settles, and claims prizes. bot_arenas shows each step and the settings.'
/** What an AI client should tell its player without being asked. A tournament the wallet may still
 * enter is announced with its prizes and terms, also for a hero that is in a fight right now; a wallet
 * team short of its seats is named, because it would not enter the bracket; a registered hero that no
 * running plan plays is named, because it would miss its matches. Each notice has a fixed code, the ids
 * it is about, and one plain text. */
export const tournament_notices = (context: GameplayContext, runs: readonly PlayingRun[]) => {
  const { tournaments, characters } = context.snapshot
  const played = (hero: string, tournament: string) =>
    runs.some(
      ({ character_id, status, tournaments: ids }) =>
        character_id === hero && ['active', 'waiting'].includes(status) && ids?.includes(tournament)
    )
  return tournaments.flatMap((row) => {
    const seated = new Set(row.teams.flatMap(({ seats }) => seats.map(({ character }) => character)))
    const live = ['open', 'in_progress'].includes(row.status)
    const waiting = characters.filter(({ id }) => live && seated.has(id) && !played(id, row.id))
    const offers = characters.map((character) => ({
      character,
      next: tournament_next_action(row, viewer_of(context, character)),
    }))
    const open = row.status === 'open'
    const able = offers.flatMap(({ character, next }) =>
      open && !seated.has(character.id) && next.kind === 'write' && pays_entry(next.action) ? [character] : []
    )
    // A fight ends: the rules refuse a seated hero only for now, and its player still wants to know.
    const busy = offers.flatMap(({ character, next }) =>
      open && !seated.has(character.id) && next.kind === 'status' && next.reason === 'fight' ? [character] : []
    )
    const own = row.teams.find(({ seats }) => seats.some(({ owner }) => owner === context.address))
    const short = open && own ? row.format - own.seats.length : 0
    const names = (heroes: readonly CharacterRow[]) => heroes.map(({ name }) => name).join(', ')
    const ids = (heroes: readonly CharacterRow[]) => heroes.map(({ id }) => id)
    const cap = row.max_level === null ? '' : `, level ${row.max_level} at most`
    const closes = new Date(row.start_before_ms).toISOString()
    const later = busy.length ? ` ${names(busy)} can enter once out of the current fight.` : ''
    return [
      ...(able.length || busy.length
        ? [
            {
              code: 'tournament_open',
              tournament: row.id,
              character_ids: ids([...able, ...busy]),
              text: `A tournament is open${able.length ? ` and ${names(able)} can enter it` : ''}.${later} To win: ${prizes(row, context)}. It is ${row.format} a side${cap}; the entry fee is ${sui_from_mist(BigInt(row.entry_fee_mist))} SUI per hero; registration closes and the event starts at ${closes}. ${terms(row)} Tell the player what can be won and what it costs, recommend entering when the hero can compete, and offer to prepare the hero. ${HOW}`,
            },
          ]
        : []),
      ...(short > 0
        ? [
            {
              code: 'tournament_team_incomplete',
              tournament: row.id,
              character_ids: own!.seats.flatMap(({ character }) =>
                ids(characters.filter(({ id }) => id === character))
              ),
              text: `The wallet team has ${own!.seats.length} of ${row.format} seats and needs ${short} more before ${closes}, or it does not enter the bracket. ${terms(row)} A tournament_step for another free hero of this wallet adds it to the team; a hero of another wallet joins the team from its own wallet.`,
            },
          ]
        : []),
      ...(waiting.length
        ? [
            {
              code: 'tournament_needs_plan',
              tournament: row.id,
              character_ids: ids(waiting),
              text: `${names(waiting)} is registered in a tournament, but no running plan plays it: the hero will not open, join or fight its matches. A fight strategy is needed. ${HOW}`,
            },
          ]
        : []),
    ]
  })
}
