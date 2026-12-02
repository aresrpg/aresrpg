// SPDX-License-Identifier: LicenseRef-AresRPG-Source-Available
// © 2026 Sceat — All rights reserved. See LICENSE.
import { zone_of, type CharacterRow } from '@aresrpg/protocol'
import { zone_key } from '@aresrpg/protocol/world-projection'
import { receipt_event, receipt_events } from '@aresrpg/sdk/cache'

import type { BehaviorRun } from './behavior_script.ts'
import type { Command } from './control.ts'
import { hydrate_gameplay_fight } from './gameplay_context.ts'

type Counts = Readonly<Record<string, number>>
/** The key of a fight won against players only: such a fight has no monster to name. */
export const PLAYERS = 'players'
/** What one run paid, finished and gained since its tree was accepted. The run record owns it and stores
 * it, so it survives a process restart and a stop; a start or a replacement begins a new one. It is
 * written only from certified receipts and from observed game state, never from a script or a client.
 * It holds totals only: no list of actions, no time and no position history. */
export type RunTally = Readonly<{
  /** Net network fees of the settled transactions this run signed, in MIST. */
  fees_mist: string
  /** Dungeon runs this run saw end. */
  dungeon_runs: number
  /** Whether the hero stood inside a dungeon run when this run last looked. */
  in_dungeon: boolean
  /** The hero's experience and each job's when this run first saw it. What the hero gained since is the
   * difference with its row now: its reader derives it, so nothing here can drift from the game. */
  start?: Readonly<{ experience: string; jobs: Readonly<Record<string, string>> }>
  /** Items the run's own certified receipts gave: item type to quantity. */
  items?: Counts
  /** Fights the run settled and won, by the first enemy's monster type (`PLAYERS` when it faced none);
   * and those it lost. */
  won?: Counts
  lost?: number
  /** Fights the run settled, by the zone the fight stands in (`world:zx:zz`), for the `ZONES_KEPT` zones
   * it fought in most recently, oldest first. */
  zones?: Counts
}>
type Tallied = Pick<BehaviorRun, 'tally'>
const EMPTY: RunTally = { fees_mist: '0', dungeon_runs: 0, in_dungeon: false }
export const run_tally = (run: Tallied): RunTally => run.tally ?? EMPTY
/** Add the net gas of one certified receipt. A rebate larger than the cost makes it negative. */
export const charge_run = <Run extends Tallied>(run: Run, gas_mist: bigint): Run => {
  const tally = run_tally(run)
  return { ...run, tally: { ...tally, fees_mist: String(BigInt(tally.fees_mist) + gas_mist) } }
}
/** What the hero's own row tells the run. A dungeon run ended when the hero stood inside one at the last
 * look and stands outside now. The first look also keeps where the hero's experience started. The row is
 * the one slice folded; a hero that is not observed changes nothing. */
export const observe_hero = <Run extends Tallied>(
  run: Run,
  hero?: Pick<CharacterRow, 'dungeon_run' | 'experience' | 'jobs'>
): Run => {
  if (!hero) return run
  const tally = run_tally(run)
  const inside = Boolean(hero.dungeon_run)
  if (tally.start && inside === tally.in_dungeon) return run
  const start = tally.start ?? { experience: hero.experience, jobs: hero.jobs }
  const dungeon_runs = tally.dungeon_runs + Number(tally.in_dungeon && !inside)
  return { ...run, tally: { ...tally, start, in_dungeon: inside, dungeon_runs } }
}

const added = (counts: Counts | undefined, gains: readonly (readonly [string, number])[]): Counts | undefined =>
  gains.reduce<Counts | undefined>(
    (sum, [key, amount]) => (amount > 0 ? { ...sum, [key]: (sum?.[key] ?? 0) + amount } : sum),
    counts
  )
type Gains = readonly (readonly [string, number])[]
/** The drops one seat's settlement rolled, from its own event. */
const rolled_drops = ({ receipt, payload }: Command): Gains =>
  receipt_events(receipt!, '::fight::DropsRolled')
    .filter(({ fighter }) => String(fighter) === String(payload.fighter_idx))
    .flatMap(({ drops }) => (Array.isArray(drops) ? (drops as readonly Record<string, unknown>[]) : []))
    .map(({ item_type, qty }) => [String(item_type), Number(qty)] as const)
/** The fight a seat settled, as the fight itself tells it: whether the seat's team won, the first monster
 * it faced and the zone the fight stands in. Null while the outcome is unknown. */
const fight_outcome = ({ fight_baseline, payload }: Command) => {
  if (!fight_baseline) return null
  const { fighters, winner, world, x, z } = hydrate_gameplay_fight(fight_baseline).contract
  const own = fighters[Number(payload.fighter_idx)]
  if (!own || winner === null) return null
  const mob = fighters.find(({ team, kind }) => team !== own.team && kind.type === 'mob')
  const { zx, zz } = zone_of(Number(x), Number(z))
  return {
    victory: winner === own.team,
    enemy: mob?.kind.type === 'mob' ? mob.kind.snapshot.mob_type : PLAYERS,
    zone: zone_key(world, zx, zz),
  }
}
/** How many zones a run remembers: the ones it fought in most recently. An older one is forgotten, so
 * the record and the status stay small however far a hero roams (owner's limit, 2026-11-30). */
export const ZONES_KEPT = 64
/** One more fight in a zone. The zone moves to the end of the record, which is its order of last use;
 * the record then keeps its last `ZONES_KEPT` entries. */
const fought_in = (zones: Counts = {}, zone: string): Counts => {
  const { [zone]: fights = 0, ...others } = zones
  return Object.fromEntries(Object.entries({ ...others, [zone]: fights + 1 }).slice(-ZONES_KEPT))
}
/** The fight a settlement closed for one seat: its drops, its outcome and its zone. */
const settled_fight = (tally: RunTally, command: Command): RunTally => {
  const items = added(tally.items, rolled_drops(command))
  const outcome = fight_outcome(command)
  if (!outcome) return { ...tally, items }
  return {
    ...tally,
    items,
    won: added(tally.won, outcome.victory ? [[outcome.enemy, 1]] : []),
    lost: outcome.victory ? tally.lost : (tally.lost ?? 0) + 1,
    zones: fought_in(tally.zones, outcome.zone),
  }
}
/** What each action's own event says it gave. An action absent here gives nothing the tally counts. */
const GAINS: Partial<Record<Command['kind'], (tally: RunTally, command: Command) => RunTally>> = {
  fight_settle: settled_fight,
  gather: (tally, { receipt }) => {
    const event = receipt_event(receipt!, '::gathering::ResourceGathered')
    return event ? { ...tally, items: added(tally.items, [[String(event.item_type), Number(event.quantity)]]) } : tally
  },
  craft: (tally, { receipt, payload }) => {
    const event = receipt_event(receipt!, '::crafting::Crafted')
    return event
      ? { ...tally, items: added(tally.items, [[String(payload.output_type), Number(event.successes)]]) }
      : tally
  },
}
/** Count what one completed command gave, from its certified receipt. Its one caller is the settlement
 * of that receipt, which also charges its fee: a receipt is counted once, in one commit. */
export const tally_command = <Run extends Tallied>(run: Run, command: Command): Run => {
  const gain = GAINS[command.kind]
  return gain && command.receipt ? { ...run, tally: gain(run_tally(run), command) } : run
}
