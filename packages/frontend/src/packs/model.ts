// SPDX-License-Identifier: LicenseRef-AresRPG-Source-Available
// © 2026 Sceat — All rights reserved. See LICENSE.
// Card packs as the authored catalog describes them: a tier is a loot box named `card_pack_*`, and its
// rewards are its cards. A card's grade is its rank by weight, so the likeliest card is the common one.
import type { StatName } from '@aresrpg/immutable'
import { resolve_pins } from '@aresrpg/sdk/pins'

import { rolled_item_types } from '../content/item_templates.ts'
import { box_rewards, items, items_by_type } from '../content/items.ts'
import { env } from '../env.ts'
import { stat_name, type AppCopy } from '../i18n/copy.ts'

export const PACK_GRADES = ['common', 'rare', 'epic', 'legendary', 'secret'] as const
export type PackGrade = (typeof PACK_GRADES)[number]
/** The mob drawn on each grade's card, in every tier. */
export const GRADE_MOB: Readonly<Record<PackGrade, string>> = {
  common: 'ant_red',
  rare: 'cro_wani__green',
  epic: 'golden_lorito',
  legendary: 'araknomath',
  secret: 'fuwa__royal',
}
/** The four drawn packs; a later tier wears the last one until it has its own drawing. */
const PACK_RANKS = [1, 2, 3, 4] as const
export type PackRank = (typeof PACK_RANKS)[number]
/** How many packs one purchase opens; the last one is the chain's batch limit. */
export const PACK_COUNTS = [1, 3, 5, 10, 50] as const

export type PackCard = Readonly<{
  item_type: string
  name: string
  /** The mob on the card: the card's name without its tier and the word Card. */
  title: string
  grade: PackGrade
  percent: number
  stats: readonly (readonly [StatName, number])[]
}>
export type PackTier = Readonly<{
  item_type: string
  name: string
  /** The tier's own word: the pack's name without Card Pack. */
  label: string
  rank: PackRank
  cards: readonly PackCard[]
}>

const stats_of = (item_type: string): PackCard['stats'] =>
  (Object.entries(items_by_type[item_type]?.stats?.max ?? {}) as [StatName, number][]).filter(
    ([, value]) => value !== 0
  )

const tier_of = ({ item_type, name }: Readonly<{ item_type: string; name: string }>, index: number): PackTier => {
  const rewards = box_rewards(item_type).toSorted((left, right) => right.weight - left.weight)
  const total = rewards.reduce((sum, { weight }) => sum + weight, 0)
  const label = name.replace(/ Card Pack$/, '')
  const card_name = (type: string): string => items_by_type[type]?.name ?? type
  return Object.freeze({
    item_type,
    name,
    label,
    rank: PACK_RANKS[Math.min(index, PACK_RANKS.length - 1)]!,
    cards: rewards.slice(0, PACK_GRADES.length).map((reward, rank) =>
      Object.freeze({
        item_type: reward.item_type,
        name: card_name(reward.item_type),
        title: card_name(reward.item_type)
          .replace(`${label} `, '')
          .replace(/ Card$/, ''),
        grade: PACK_GRADES[rank]!,
        percent: (reward.weight * 100) / total,
        stats: stats_of(reward.item_type),
      })
    ),
  })
}

export const PACK_TIERS: readonly PackTier[] = Object.freeze(
  items.filter(({ item_type }) => item_type.startsWith('card_pack_')).map(tier_of)
)

const CARDS: ReadonlyMap<string, PackCard> = new Map(
  PACK_TIERS.flatMap(({ cards }) => cards.map((card) => [card.item_type, card] as const))
)
export const pack_card = (item_type: string): PackCard | undefined => CARDS.get(item_type)

/** The rarest card of a purchase: the one its opening is drawn for. */
export const rarest_card = (item_types: readonly string[]): PackCard | undefined =>
  item_types
    .flatMap((item_type) => pack_card(item_type) ?? [])
    .toSorted((left, right) => PACK_GRADES.indexOf(right.grade) - PACK_GRADES.indexOf(left.grade))[0]

/** The chain names an item by its template id; the catalog names it by type. */
export const template_of = (item_type: string): string | undefined =>
  [...rolled_item_types()].find(([, type]) => type === item_type)?.[0]

export const price_of = (prices: ReadonlyMap<string, bigint>, item_type: string): bigint | null => {
  const template = template_of(item_type)
  return (template ? prices.get(template) : undefined) || null
}

/** How many of the latest pulls the section lists. */
export const PULLS_SHOWN = 10

/** Whether the deployment's pins record a pack house. */
export const house_pinned = (): boolean =>
  !!(resolve_pins(env.network) as Readonly<{ kares_pack_house?: unknown }>).kares_pack_house

/** The site advertises packs only once the house is pinned. */
export const packs_open = (): boolean => PACK_TIERS.length > 0 && house_pinned()

/** A card's stats as one line, in the reader's language. */
export const card_stats = (copy: AppCopy, stats: PackCard['stats']): string =>
  stats.map(([stat, value]) => `${stat_name(copy, stat)} +${String(value)}`).join(' · ')

/** The tier a card belongs to: its sell-back price is that tier's. */
export const tier_of_card = (item_type: string): PackTier | undefined =>
  PACK_TIERS.find(({ cards }) => cards.some((card) => card.item_type === item_type))
