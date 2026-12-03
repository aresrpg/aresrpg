// SPDX-License-Identifier: LicenseRef-AresRPG-Source-Available
// © 2026 Sceat — All rights reserved. See LICENSE.
import { LOOT_BOX_BATCH_LIMIT } from '@aresrpg/sdk/character'
import { living_content, resolve_pins } from '@aresrpg/sdk/pins'
import { item_template_id } from '@aresrpg/sdk/seed-ids'
import { receipt_event, receipt_events, type Receipt } from '@aresrpg/sdk/cache'
import { stack_merge_target, encumbered_asset_ids } from '@aresrpg/protocol/inventory'

import items from '../../../seed/content/items.json'

import { object_schema, identifier, decimal, decode, u64 } from './gameplay_schema.ts'
import { owned_character, custody_of, gameplay_action, type GameplayContext } from './gameplay_context.ts'
import { profession_inventory, inventory_projected } from './actor_inventory.ts'
import { profession_item } from './catalog.ts'

const count_schema = { type: 'integer', minimum: 1, maximum: LOOT_BOX_BATCH_LIMIT } as const
const open_schema = object_schema({
  character_id: identifier,
  item_id: identifier,
  count: count_schema,
})
const claim_schema = object_schema({
  character_id: identifier,
  claim_ids: { type: 'array', items: identifier, minItems: 1, maxItems: LOOT_BOX_BATCH_LIMIT, uniqueItems: true },
})
const buy_packs_schema = object_schema({
  character_id: identifier,
  tier: { type: 'string', pattern: '^card_pack_[a-z_]+$', maxLength: 64 },
  count: count_schema,
  max_total: decimal,
})
const sell_card_schema = object_schema({ character_id: identifier, item_id: identifier })
type BuyPacks = Readonly<{ character_id: string; tier: string; count: number; max_total: string }>
const parse_buy_packs = (value: unknown) => decode<BuyPacks>(buy_packs_schema, value)
const parse_sell_card = (value: unknown) =>
  decode<Readonly<{ character_id: string; item_id: string }>>(sell_card_schema, value)
const is_loot_box = (item_type: string): boolean => profession_item(item_type)?.consumable?.type === 'loot_box'
/** Every card a pack can roll: the house buys these back and nothing else. */
const PACK_CARDS = new Set(
  items.flatMap((item) =>
    item.item_type.startsWith('card_pack_') && item.consumable?.type === 'loot_box'
      ? (item.consumable.rewards ?? []).map(({ item_type }) => item_type)
      : []
  )
)
const parse_open = (value: unknown) =>
  decode<Readonly<{ character_id: string; item_id: string; count: number }>>(open_schema, value)
const parse_claim = (value: unknown) =>
  decode<Readonly<{ character_id: string; claim_ids: readonly string[] }>>(claim_schema, value)
const character_inventory = (context: GameplayContext, id: string) => {
  const character = owned_character(context, id)
  if (character.custody !== 'kiosk' || character.active_fight) throw new Error('character_not_available')
  return {
    custody: custody_of(character),
    inventory: profession_inventory(context.snapshot.inventory, character.kiosk),
  }
}
const validate_open_boxes = (context: GameplayContext) => {
  const payload = parse_open(context.command.payload)
  const { custody, inventory } = character_inventory(context, payload.character_id)
  const item = inventory.find(({ id }) => id === payload.item_id)
  if (!item?.version || item.category !== 'consumable' || !is_loot_box(item.item_type))
    throw new Error('loot_box_unavailable')
  if (item.amount < payload.count) throw new Error('insufficient_loot_boxes')
  return {
    input: { box_item_id: item.id, box_item_type: item.item_type, count: payload.count, custody },
  }
}
const validate_buy_packs = (context: GameplayContext) => {
  const payload = parse_buy_packs(context.command.payload)
  character_inventory(context, payload.character_id)
  if (!is_loot_box(payload.tier)) throw new Error('card_pack_unavailable')
  if (u64(payload.max_total) === 0n) throw new Error('invalid_gameplay_payload')
  return { input: { tier_item_type: payload.tier, count: payload.count, max_total: BigInt(payload.max_total) } }
}
const validate_sell_card = (context: GameplayContext) => {
  const payload = parse_sell_card(context.command.payload)
  const { custody, inventory } = character_inventory(context, payload.character_id)
  const state = context.snapshot.inventory!
  const item = inventory.find(({ id }) => id === payload.item_id)
  if (
    !item?.version ||
    !PACK_CARDS.has(item.item_type) ||
    encumbered_asset_ids(state.listings!, state.trades!).has(item.id)
  )
    throw new Error('card_unavailable')
  return { input: { item_ids: [item.id], custody } }
}
/** The item each reward template names, from the published content this wallet plays on. */
export const template_items = (context: Pick<GameplayContext, 'pins'>, reader: string) => {
  const { content_root, seed_package_original } = living_content(
    { pins: resolve_pins('mainnet', context.pins) },
    reader
  )
  return new Map(items.map((item) => [item_template_id(content_root, seed_package_original, item.item_type), item]))
}
const validate_claim_loot = (context: GameplayContext) => {
  const payload = parse_claim(context.command.payload)
  const { custody, inventory } = character_inventory(context, payload.character_id)
  const templates = template_items(context, 'Bot loot claims')
  const state = context.snapshot.inventory!
  const encumbered = encumbered_asset_ids(state.listings!, state.trades!)
  const claims = payload.claim_ids.map((claim_id) => {
    const claim = context.snapshot.inventory?.claims?.find(({ id }) => id === claim_id)
    const rolled_item_type = claim?.rolled_template && templates.get(claim.rolled_template)?.item_type
    if (claim?.kind !== 'box' || !rolled_item_type) throw new Error('loot_claim_unavailable')
    return {
      claim_id,
      rolled_item_type,
      existing: stack_merge_target(inventory, encumbered, rolled_item_type, custody.kiosk),
    }
  })
  return { input: { claims, custody } }
}
export const LOOT_BOX_ACTIONS = {
  open_loot_boxes: gameplay_action({
    description:
      'Open an exact quantity from one available loot-box stack, including resource and mushroom bags. Uses the existing limit of 50. Observe the resulting claims, then explicitly call bot_claim_loot; opening alone does not deliver resources.',
    input_schema: open_schema,
    parse: parse_open,
    validate: validate_open_boxes,
    execute: (sdk, input) => sdk.open_loot_boxes(input),
  }),
  claim_loot: gameplay_action({
    description:
      'Collect up to 50 observed owned box claims into the selected character kiosk through the SDK. Reward templates derive from observed claims, never caller input. Observe inventory before crafting or resuming a profession.',
    input_schema: claim_schema,
    parse: parse_claim,
    validate: validate_claim_loot,
    execute: (sdk, input) => sdk.claim_loot_batch(input),
  }),
  buy_card_packs: gameplay_action({
    description:
      'Buy 1 to 50 card packs of one tier with KARES; they open in the same transaction. `tier` is the pack item type (card_pack_linen, card_pack_brass, card_pack_gilded, card_pack_sovereign) and `max_total` is the most KARES base units to pay for all of them: the purchase is refused when the house price is higher. Observe the resulting claims, then call bot_claim_loot to receive the cards.',
    input_schema: buy_packs_schema,
    parse: parse_buy_packs,
    validate: validate_buy_packs,
    execute: (sdk, input) => sdk.buy_packs(input),
  }),
  sell_card: gameplay_action({
    description:
      'Sell one owned pack card back to the house for its fixed KARES price. The card is destroyed. It is refused while the house pot is short; try again later or list the card on the market.',
    input_schema: sell_card_schema,
    parse: parse_sell_card,
    validate: validate_sell_card,
    execute: (sdk, input) => sdk.sell_cards(input),
  }),
}
export const loot_boxes_projected = (receipt: Receipt, context: GameplayContext) => {
  if (!inventory_projected(receipt, context.snapshot.inventory)) return false
  const { claims } = context.snapshot.inventory!
  if (!claims) return false
  if (context.command.kind === 'sell_card') return true
  if (context.command.kind === 'open_loot_boxes' || context.command.kind === 'buy_card_packs') {
    const ids = receipt_event(receipt, '::loot_box::LootBoxesOpened')?.claim_ids
    return (
      Array.isArray(ids) &&
      ids.length === context.command.payload.count &&
      ids.every((id) => claims.some((claim) => claim.id === id && !!claim.rolled_template))
    )
  }
  const ids = parse_claim(context.command.payload).claim_ids
  return (
    receipt_events(receipt, '::loot_box::LootClaimed').length === ids.length &&
    ids.every((id) => !claims.some((claim) => claim.id === id))
  )
}
