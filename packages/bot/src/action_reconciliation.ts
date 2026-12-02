// SPDX-License-Identifier: LicenseRef-AresRPG-Source-Available
// © 2026 Sceat — All rights reserved. See LICENSE.
import type { CharacterRow } from '@aresrpg/protocol'
import { same_fight_turn } from '@aresrpg/fight'
import { receipt_digest, receipt_event, type Receipt } from '@aresrpg/sdk/cache'

import { consumable_baseline, consumable_projected, type ConsumableBaseline } from './consumable_projection.ts'
import { equipment_projected } from './equipment_actions.ts'
import { market_delist_projected, market_sell_projected } from './market_actions.ts'
import { character_created_projected } from './character_actions.ts'
import { loot_boxes_projected } from './loot_boxes.ts'
import { team_projected } from './team_actions.ts'
import { arena_projected, tournament_version } from './arena_actions.ts'
import { spell_projected } from './spell_allocation.ts'
import { stat_baseline, stats_projected, type StatBaseline, type StatSpending } from './stat_allocation.ts'
import { owned_character, hydrate_gameplay_fight } from './gameplay_context.ts'
import { zone_key } from './actor_world.ts'
import { assert_lease, type Command, type Lane } from './control.ts'
import type { GameplayContext } from './gameplay_context.ts'
import { step_observation, receipt_projected, type ProfessionBaseline } from './action_receipts.ts'
import { inventory_projected } from './actor_inventory.ts'
import type { ControlStore } from './store.ts'

export type ActionBaseline = Readonly<{
  checkpoint_ms: number
  stats?: StatBaseline
  profession?: ProfessionBaseline
  consumable?: ConsumableBaseline
  /** The version of the tournament row a tournament step read. */
  tournament?: string
}>
export const bind_action_baseline = (command: Command, context: GameplayContext): Command => ({
  ...command,
  fight_baseline: command.fight_baseline ?? context.snapshot.fights[String(command.payload.fight)],
  action_baseline: command.action_baseline ?? {
    checkpoint_ms: Number(
      context.snapshot.characters.find(({ id }) => id === command.payload.character_id)?.at_ms ?? 0
    ),
    ...action_baseline(command, context),
  },
})

const action_baseline = (command: Command, context: GameplayContext): Partial<ActionBaseline> => {
  const character = () => owned_character(context, String(command.payload.character_id))
  const profession = () => ({ profession: step_observation(command, context) })
  const baselines: Partial<Record<Command['kind'], () => Partial<ActionBaseline>>> = {
    raise_stats: () => ({ stats: stat_baseline(character()) }),
    use_consumable: () => ({ consumable: consumable_baseline({ ...context, command }) }),
    gather: profession,
    craft: profession,
    tournament_step: () => ({ tournament: tournament_version(context.snapshot, command.payload.tournament) }),
  }
  return baselines[command.kind]?.() ?? {}
}

const projected_fight = (command: Command, context: GameplayContext): boolean => {
  const row = context.snapshot.fights[String(command.payload.fight)]
  if (!row || !command.fight_baseline) return false
  const current = hydrate_gameplay_fight(row).contract
  const before = hydrate_gameplay_fight(command.fight_baseline).contract
  const fighter = current.fighters[Number(command.payload.fighter_idx)]
  const checks: Partial<Record<Command['kind'], () => boolean>> = {
    fight_place: () => fighter?.cell === BigInt(String(command.payload.cell)),
    fight_ready: () => current.round > 0n || fighter?.ready === true,
    fight_start: () => current.round > 0n,
    fight_turn: () => current.ended || (current.round >= before.round && !same_fight_turn(before, current)),
  }
  return checks[command.kind === 'fight_crank' ? 'fight_turn' : command.kind]?.() ?? false
}
/** A wallet-level command names no hero: the account's own rows are its proof. Without this, a settled
 *  hero creation, withdrawal or collection left the wallet waiting for a resync that could never come. */
const wallet_projected = (command: Command, receipt: Receipt, context: GameplayContext): boolean | undefined => {
  const checks: Partial<Record<Command['kind'], () => boolean>> = {
    create_character: () => character_created_projected(receipt, context.snapshot.characters),
    market_delist: () => market_delist_projected(command, context.snapshot.inventory),
    // A collection changes no row the game projects: its certified receipt is the whole proof.
    market_collect: () => true,
    // Every tournament action rewrites its row: the projection moved past the version the step read.
    tournament_step: () =>
      tournament_version(context.snapshot, command.payload.tournament) !== command.action_baseline?.tournament,
  }
  return checks[command.kind]?.()
}
const settled_command = (command: Command, receipt: Receipt): boolean =>
  [
    Boolean(command.action_baseline),
    command.status === 'completed',
    receipt_digest(receipt) === (command.result as { digest?: string })?.digest,
  ].every(Boolean)
export const action_projected = (command: Command, receipt: Receipt, context: GameplayContext): boolean => {
  if (!settled_command(command, receipt)) return false
  const wallet = wallet_projected(command, receipt, context)
  if (wallet !== undefined) return wallet
  const character = context.snapshot.characters.find(({ id }) => id === command.payload.character_id)
  if (!character) return false
  if (['craft', 'gather'].includes(command.kind))
    return Boolean(
      command.action_baseline?.profession &&
      receipt_projected(command.action_baseline.profession, command, receipt, context)
    )
  return character_projected(command, receipt, context, character)
}
const character_projected = (
  command: Command,
  receipt: Receipt,
  context: GameplayContext,
  character: CharacterRow
): boolean => {
  const checks: Partial<Record<Command['kind'], () => boolean>> = {
    equip_item: () => equipment_projected(command.payload as Parameters<typeof equipment_projected>[0], character),
    use_consumable: () => consumable_projected(command.action_baseline?.consumable, receipt, context, character),
    market_buy: () => inventory_projected(receipt, context.snapshot.inventory),
    market_sell: () => market_sell_projected(command, receipt, context.snapshot.inventory),
    open_loot_boxes: () => loot_boxes_projected(receipt, { ...context, command }),
    claim_loot: () => loot_boxes_projected(receipt, { ...context, command }),
    buy_card_packs: () => loot_boxes_projected(receipt, { ...context, command }),
    sell_card: () => loot_boxes_projected(receipt, { ...context, command }),
    world_search: () => searched_world(command, receipt, context, character),
    raise_spell: () => spell_projected(receipt, character),
    raise_stats: () =>
      stats_projected(command.action_baseline?.stats, command.payload.spending as StatSpending, character),
    equip_tool: () => character.equipment.some(({ slot, id }) => slot === 'tool' && id === command.payload.item_id),
    fight_engage: () =>
      character.active_fight?.id === receipt_event(receipt, '::fight::FightCreated')?.fight &&
      character.custody === 'fight',
    fight_settle: () =>
      character.custody === 'kiosk' &&
      character.active_fight?.id !== command.payload.fight &&
      inventory_projected(receipt, context.snapshot.inventory),
  }
  const check = checks[command.kind === 'resolve_ambush' ? 'fight_engage' : command.kind]
  const created = receipt_event(receipt, '::fight::FightCreated')?.fight
  return check
    ? check()
    : (team_projected(command.kind, command.payload, created, character) ??
        arena_projected(command.kind, character) ??
        projected_fight(command, context))
}

/** Receipt settlement and packet delivery may occur in either order. The same proof handles both.
 * An effect that has not appeared after `retry_ms` is no longer waited for: the wallet decides from the
 * game as it is read then, and the dry run refuses an action that state does not allow. */
export const reconcile_action = async (
  store: ControlStore,
  lane_key: string,
  actor_id: string,
  fence: number,
  context: GameplayContext,
  retry_ms: number,
  now: number
) => {
  const retained = await store.read<Lane>(lane_key)
  if (!retained?.reconciliation_command || !context.snapshot.ready) return
  const command_key = `command:${retained.reconciliation_command}`
  await store.transaction([lane_key, command_key], async (tx) => {
    const lane = assert_lease(await tx.get<Lane>(lane_key), actor_id, fence, now)
    const command = await tx.get<Command>(command_key)
    if (lane.pending || lane.reconciliation_command !== command?.id) return
    const overdue = now >= (command?.ended_at ?? 0) + retry_ms
    if (!overdue && !(command?.receipt && action_projected(command, command.receipt, context))) return
    await tx.put(lane_key, { ...lane, reconciliation_command: null, needs_resync: false })
  })
}

const searched_world = (
  command: Command,
  receipt: Receipt,
  context: GameplayContext,
  character: CharacterRow
): boolean => {
  const event = receipt_event(receipt, '::zone::ZoneSearched')
  if (!event || event.world !== command.payload.world) return false
  const row = context.snapshot.zones[zone_key(String(event.world), Number(event.zone_x), Number(event.zone_z))]
  return [
    character.world === command.payload.world,
    character.x === command.payload.x,
    character.z === command.payload.z,
    Number(character.at_ms) > command.action_baseline!.checkpoint_ms,
    row && [row.zone.seed === String(event.seed), row.zone.searched_at_ms > Number(character.at_ms)].some(Boolean),
    row?.spawns !== null && row?.spawns !== undefined,
  ].every(Boolean)
}
