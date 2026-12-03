// SPDX-License-Identifier: LicenseRef-AresRPG-Source-Available
// © 2026 Sceat — All rights reserved. See LICENSE.
/* eslint-disable max-lines -- the wire keeps packet shapes and their exhaustive parser in one auditable contract. */
// The wire contract: every packet is a declared shape with a `packet/<name>` discriminant; an
// undeclared packet does not exist. Clients send intents, never broad queries; the server pushes one
// snapshot, then every fact the player's own transactions did not cause. Correlated, rate-limited
// requests exist only for facts a client cannot derive, such as current custody.

import { cosmetic_slots } from '@aresrpg/immutable'
import { experience_progress } from '@aresrpg/immutable'
import { parse_fight_wire_action, type FightWireAction } from '@aresrpg/fight'

import type { TournamentLink, TournamentRow } from './tournament.ts'
import {
  valid_agent_observation,
  valid_agent_status,
  type AgentObservation,
  type AgentStatus,
} from './agent_identity.ts'
export type {
  AgentSignerMode,
  AgentPairingIdentity,
  AgentObservation,
  AgentStatus,
  HostedObjective,
  RunEnding,
} from './agent_identity.ts'
export { DIRECT_UNSETTLED, RUN_ENDINGS, run_ending } from './agent_identity.ts'
export type { TournamentLink, TournamentRow, TournamentTeam, TournamentSeat, TournamentMatch } from './tournament.ts'
export { coin_share, tournament_coin_claims, TOURNAMENT_RESULTS_MS, recent_tournament_result } from './tournament.ts'
import { parse_inspection_request, type InspectionQuery, type InspectionResult } from './inspection.ts'
import { parse_leaderboard_observation, type LeaderboardObservation, type LeaderboardSnapshot } from './leaderboards.ts'
import {
  parse_market_price_observation,
  type MarketPriceObservation,
  type MarketPriceSnapshot,
} from './market_prices.ts'
import { parse_market_observation, type BoxOpeningRow, type MarketObservation, type MarketType } from './marketplace.ts'
export * from './marketplace.ts'
export * from './market_prices.ts'
export * from './leaderboards.ts'
export * from './inspection.ts'
import type { PlayerPosition } from './position.ts'
export * from './position.ts'
import { ZONE_SIZE } from './zone.ts'
export * from './zone.ts'
export * from './fights.ts'

export type { FightWireAction } from '@aresrpg/fight'

export const MAX_TRACKED_CHARACTERS = 6

// ╔════════════════ [ Shared model rows (graph-projected shapes) ] ════════════ ]

/** A worn item: its slot and projected row; the character's kiosk covers its custody. */
export type EquippedItem = { slot: string } & Omit<ItemRow, 'kiosk'>

export type ItemAmountChange = Readonly<{ id: string; amount: number; version: string }>

/** `kiosk` is the custody id for building transactions, never a player-facing grouping. */
export type ItemRow = {
  id: string
  /** Certified Sui object version; local trade previews have no chain revision. */
  version?: string
  name: string
  item_type: string
  category: string
  level: number
  amount: number
  kiosk: string
  /** the rolled stat block (StatsKey DF), stat_names order, RAW centered u16 values —
   *  present only on gear that carries a roll */
  stats?: Record<string, number>
  /** weapon damage lines (DamagesKey DF — from/to are u16s, JSON ships them as numbers) */
  damages?: { element: string; from: number; to: number; damage_type: string }[]
  /** pet FeedKey DF — feeds so far (0..60, the pet's power) + last-feed UTC day index */
  pet_power?: number
  pet_last_day?: number
  /** Forgemagie sink in rune_catalog's integer weight units. */
  puits?: string
}

export type CharacterRow = {
  id: string
  /** Native root version, published only after all transaction projection writes complete. */
  version?: string
  name: string
  classe: string
  sex: string
  level: number
  experience: string
  color_1: number
  color_2: number
  color_3: number
  vitality: number
  wisdom: number
  strength: number
  intelligence: number
  chance: number
  agility: number
  available_points: number
  /** persistent hp + its last-write timestamp (regen derives client-side) */
  hp?: string
  hp_ms?: number
  /** Absent spells are level 1. */
  spells: Record<string, number>
  available_spell_points: number
  jobs: Record<string, string>
  world?: string
  /** x/z are trusted only when checkpoint_world equals world. */
  checkpoint_world?: string
  x?: number
  z?: number
  at_ms?: number
  /** the checkpoint's equipment-derived mount flag (×1.5 speed law) */
  pet?: boolean
  /** fired gathering protector verdict; while present, resolve_ambush is the character's only
   * legal exit. Absent/null verdicts are deliberately omitted from the row. */
  ambush?: Readonly<{
    protector: string
    x: number
    z: number
    scalar: number
    board_seed: string
    hp: string
  }>
  /** Live dungeon staging identity. Presence and zone tracking stop while this exists. */
  dungeon_run?: Readonly<{ dungeon: string; room: number }>
  /** the chain's own equipment fold (FoldedKey DF), stat_names order, RAW centered values —
   *  absent while the character never equipped anything (fold neutral) */
  folded_stats?: Record<string, number>
  kiosk: string
  /** personal kiosk cap identity (graph `Kiosk.personal_cap`); the SDK refreshes its exact mutable
   *  ref before custody transactions. Absent until the indexer first meets the cap object. */
  kiosk_cap?: string
  equipment: EquippedItem[]
  /** Current object custody. A seated character remains in the roster but cannot be listed. */
  custody?: 'kiosk' | 'fight'
  /** Exact fight custody. Present iff custody is `fight`; tab selection projects this fact. */
  active_fight?: Readonly<{ id: string; seat: number }>
}

/** A searched zone: the seed draws its population and the bitmaps say what is still alive, so
 *  `packet/zones` is the one door for "a zone changed". */
export type ZoneRow = {
  world: string
  zx: number
  zz: number
  seed: string
  searched_at_ms: number
  mob_taken: string
  res_taken: number[]
}

/** One mob group the zone seed draws — deterministic (zone_math.move twin, server-side);
 *  positions are CHAIN space. `index` is the on-chain engage key AND the bit this group owns
 *  in the zone's `mob_taken` bitmap: a group whose bit is set has been engaged and is gone. */
export type MobGroupRow = {
  index: number
  x: number
  z: number
  members: { mob_type: string; level_scalar: number }[]
}

/** One resource pack the zone seed draws. `nodes` is the pack's total; what is left is
 *  `nodes - res_taken[index]`. The chain gathers a pack by `index`. `item_type` is the whole
 *  identity: job, tier and links are fields of the authored resource row every client holds. */
export type ResourcePackRow = {
  index: number
  x: number
  z: number
  item_type: string
  nodes: number
}

/** A live fight marker in the world — enough to render and approach; details come on watch.
 *  `placement_ms` is the chain's birth wall-clock (u64 as string): it drives the join-window
 *  clock every surface derives (the sword's sink, join/spectate gating). */
export type FightRow = {
  tournament?: string | null
  id: string
  world: string
  x: number
  z: number
  phase: string
  access_a: number
  access_b: number
  /** each side's OPENING character — side B of a duel names the character its seat is
   *  RESERVED for (`ACCESS_INVITED`), which is how the challenged player learns a fight is
   *  theirs to answer. Null while a side is unclaimed. */
  opener_a: string | null
  opener_b: string | null
  managed: boolean
  wagered: boolean
  placement_ms: string
}

export type DungeonLobbyPlayerRow = {
  character_id: string
  name: string
  level: number
  room: number
}

export type DungeonLobbyFightRow = {
  id: string
  room: number
  phase: string
  access: number
  opener: string | null
  players: readonly DungeonLobbyPlayerRow[]
}

export type DungeonLobbyRow = {
  dungeon: string
  players: readonly DungeonLobbyPlayerRow[]
  fights: readonly DungeonLobbyFightRow[]
}

/** One fighter's replay source — the chain numbers @aresrpg/fight needs for a player seat:
 *  base stats, the chain's OWN folded gear total (projected from equipment::FoldedKey, never
 *  recomputed), the spell book, and the equipped weapon's damage lines. Spell templates are
 *  seed content the client already holds — they never ride the wire. */
export type FightPlayerSourceRow = {
  name: string
  classe: string
  sex: string
  color_1: number
  color_2: number
  color_3: number
  /** Immutable visible equipment while fight custody prevents loadout changes. */
  hat: string | null
  cloak: string | null
  title: string | null
  level: number
  experience: string
  vitality: number
  wisdom: number
  strength: number
  intelligence: number
  chance: number
  agility: number
  spell_levels: Record<string, number>
  folded_stats: Record<string, number>
  weapon: { category: string; damages: { element: string; from: string; to: string }[] } | null
}

/** The full projected fight for hydration — `contract` is the indexer's machine document
 *  (graph.rs fight_machine + the node's top-level props), decoded ONCE client-side by
 *  @aresrpg/fight's normalize_checkpoint: the shape is that package's contract, not re-typed
 *  here (one home per fact). `players` keys player-fighter character ids. */
export type FightStateRow = {
  contract: unknown
  players: Record<string, FightPlayerSourceRow>
  /** Immutable wager terms stay beside, never inside, the wager-blind fight core. */
  kolizeum: Readonly<{ id: string; pledge_mist: string }> | null
  tournament?: TournamentLink | null
}

/** The equipment slots other players see; the rest never rides presence. */
export const VISIBLE_SLOTS = ['hat', 'cloak', 'pet', 'title', ...cosmetic_slots] as const
export type VisibleSlot = (typeof VISIBLE_SLOTS)[number]

export const visible_equipment = (
  worn: readonly Readonly<{ slot: string | null; item_type: string | null }>[]
): Record<VisibleSlot, string | null> =>
  Object.fromEntries(
    VISIBLE_SLOTS.map((slot) => [slot, worn.find((entry) => entry.slot === slot)?.item_type ?? null])
  ) as Record<VisibleSlot, string | null>

/** What a nearby player looks like — the display payload published once on appearance.
 *  Visible slots retain raw equipment identities; presentation resolves cosmetic overrides. */
export type PresenceRow = Record<VisibleSlot, string | null> & {
  character_id: string
  world: string
  /** the character's current custody wallet (public chain fact) — client-signed social
   *  transactions (trade create, whisper) address the player by it */
  owner: string
  name: string
  classe: string
  sex: string
  level: number
  color_1: number
  color_2: number
  color_3: number
  /** actually mounted right now — rides the position stream (one flag, no extra packets);
   *  only meaningful while `pet` is non-null (the server clamps a petless claim) */
  riding: boolean
  /** Active mounted descent, rather than the held jump input. */
  gliding: boolean
  x: number
  /** Null until a live controller supplies elevation; checkpoints contain only x/z. */
  y: number | null
  z: number
}

export type ListingRow = Pick<ItemRow, 'stats' | 'damages' | 'pet_power' | 'pet_last_day' | 'puits'> & {
  /** Opaque server grouping identity within the observed item type; absent on owned listings. */
  group_key?: string
  /** Native version of the public Listing dynamic field, scoped by item + kiosk. */
  version: string
  kind: 'item' | 'character'
  id: string
  name: string
  item_type: string | null
  category: string | null
  level: number
  amount: number
  classe?: string
  price_mist: string
  kiosk: string
  seller: string
  at_ms: number
}

/** One coherent graph read: catalogue revisions also cover empty kiosks. */
export type MarketSnapshot = {
  listings: ListingRow[]
  kiosk_versions: Record<string, string>
}

/** One immutable realised marketplace sale from the player's retained history. */
export type MarketSaleRow = {
  id: string
  object: string
  kind: 'item' | 'character'
  name: string | null
  item_type: string | null
  amount: number
  price_mist: string
  counterparty: string | null
  ts_ms: number
}

export type AdminRangeDays = 1 | 7 | 30 | 90 | 365
export type AdminBucket = '15m' | 'hour' | 'day' | 'week' | 'month'

export type AdminMoneyPoint = Readonly<{
  at_ms: number
  item_royalty_mist: string
  character_royalty_mist: string
  character_creation_mist: string
  kolizeum_mist: string
  tournament_mist: string
  /** The treasury's fee on the KARES market: paid in SUI on a buy, in KARES on a sell. */
  market_fee_mist: string
  market_fee_kares: string
}>

export type AdminActivityPoint = Readonly<{
  at_ms: number
  active: number
}>

type AdminTransactionPoint = Readonly<{ at_ms: number; transactions: number }>

/** Per bucket: the most addresses online at once, and the most players and the most hosted bots among them. */
export type AdminOnlinePoint = Readonly<{ at_ms: number; peak: number; players: number; agents: number }>
type AdminTotalPoint = Readonly<{ at_ms: number; total: number }>

export type AdminRevenueOverview = Readonly<{
  days: AdminRangeDays
  bucket: AdminBucket
  item_royalty_mist: string
  character_royalty_mist: string
  character_creation_mist: string
  kolizeum_mist: string
  tournament_mist: string
  market_fee_mist: string
  /** KARES is never converted to SUI: a price-based total would change after the fact. */
  market_fee_kares: string
  /** The fee's two sides apart: SUI from buys, KARES from sells. */
  last_30d_market_fee_mist: string
  all_time_market_fee_mist: string
  last_30d_market_fee_kares: string
  all_time_market_fee_kares: string
  last_30d_revenue_mist: string
  month_to_date_revenue_mist: string
  all_time_revenue_mist: string
  money: readonly AdminMoneyPoint[]
}>

/** Card packs over one window, in KARES base units. The pot's result is `pot_in_kares - payout_kares`. */
export type AdminPackTotals = Readonly<{
  cards: number
  volume_kares: string
  fee_kares: string
  pot_in_kares: string
  payout_kares: string
  burned_kares: string
}>
export type AdminPackWindow = AdminPackTotals &
  Readonly<{ /** Distinct addresses that bought a pack. */ openers: number }>
export type AdminPacksOverview = Readonly<{
  last_24h: AdminPackWindow
  last_30d: AdminPackWindow
  all_time: AdminPackTotals
}>

export type AdminPlayersOverview = Readonly<{
  days: AdminRangeDays
  bucket: AdminBucket
  dau: number
  rolling_30d: number
  activity: readonly AdminActivityPoint[]
}>

export type AdminTransactionsOverview = Readonly<{
  days: AdminRangeDays
  bucket: AdminBucket
  total: number
  last_24h: number
  last_30d: number
  all_time: number
  gas_range_mist: string
  gas_last_24h_mist: string
  gas_last_30d_mist: string
  gas_all_time_mist: string
  transactions: readonly AdminTransactionPoint[]
}>

export type AdminOnlineOverview = Readonly<{
  days: AdminRangeDays
  bucket: AdminBucket
  online_peak: number
  online: readonly AdminOnlinePoint[]
}>

export type AdminAddressesOverview = Readonly<{
  days: AdminRangeDays
  bucket: AdminBucket
  total: number
  addresses: readonly AdminTotalPoint[]
}>

export type AdminCharactersOverview = Readonly<{
  days: AdminRangeDays
  bucket: AdminBucket
  total: number
  characters: readonly AdminTotalPoint[]
}>

export type AdminOverviewResult = Readonly<{
  as_of_checkpoint: number | null
  as_of_ms: number
  revenue: AdminRevenueOverview
  players: AdminPlayersOverview
  transactions: AdminTransactionsOverview
  online: AdminOnlineOverview
  addresses: AdminAddressesOverview
  characters: AdminCharactersOverview
  packs: AdminPacksOverview
}>

export type AdminOverviewSection = 'revenue' | 'players' | 'transactions' | 'online' | 'addresses' | 'characters'
export type AdminOverviewSectionResult =
  | Readonly<{ section: 'revenue'; data: AdminRevenueOverview }>
  | Readonly<{ section: 'players'; data: AdminPlayersOverview }>
  | Readonly<{ section: 'transactions'; data: AdminTransactionsOverview }>
  | Readonly<{ section: 'online'; data: AdminOnlineOverview }>
  | Readonly<{ section: 'addresses'; data: AdminAddressesOverview }>
  | Readonly<{ section: 'characters'; data: AdminCharactersOverview }>

export type MarketPage = MarketSnapshot & Readonly<{ next_cursor: string | null }>

export type PartyRow = {
  id: string
  members: readonly { character_id: string; name: string }[]
  invited: readonly { character_id: string; name: string }[]
}

export type FriendRow = Readonly<{ address: string; characters: readonly string[] }>

/** One parked item cap inside a trade — characters remain marketplace-only. */
export type TradeCapRow = {
  object: string
  name: string
  level: number
  amount: number
  item_type: string
  category: string
  kiosk: string
}

export type TradePhase = 'requested' | 'negotiating' | 'settling' | 'cancelled'

export type TradeRow = {
  id: string
  a: string
  b: string
  phase: TradePhase
  /** Exact identity of the editable offer. Terminal escrow shrinks without changing it. */
  offer_revision: number
  accept_a: boolean
  accept_b: boolean
  sui_a: string
  sui_b: string
  kares_a: string
  kares_b: string
  caps_a: readonly TradeCapRow[]
  caps_b: readonly TradeCapRow[]
}

/** A pending grind-safe claim (soulbound — the app redeems it silently). A box claim
 *  carries its projected roll so the redeem transaction composes without any chain read. */
export type ClaimRow = { id: string; kind: 'crush' | 'box'; rolled_template?: string; amount?: number }

/** Portable distribution voucher. It remains recoverable from the holder snapshot until redeemed. */
export type GiftcardRow = Readonly<{ id: string; template: string; amount: number }>

export type MasteryRow = Readonly<{
  id: string
  owner: string
  points: string
  last_completed_epoch: string | null
  quest_epoch: string
  quest_started_ms: string
  quest_world: string
  quest_dungeon: string
  quest_reward: number
  quest_completed: boolean
}>

export type MasteryOfferRow = Readonly<{
  id: string
  item_type: string
  template: string
  cost: string
  enabled: boolean
}>

/** Durable post-fight work projected from an ended Fight. Presence means settlement or loot is
 *  still owed; disappearance is the chain proof that the seat is completely reconciled. */
export type FightResolutionRow = {
  fight: string
  world: string
  dungeon: string | null
  dungeon_room: number | null
  kolizeum: string | null
  tournament?: TournamentLink | null
  fighter: number
  character: string
  team: number
  winner: number | null
  dead: boolean
  settled: boolean
  /** Every immutable template the terminal settlement may need after rolling enemy tables. */
  boss_weight: number
  kares: string
  loot_types: string[]
  drops: { item_type: string; qty: number }[]
}

export type KolizeumFighterRow = Readonly<{
  seat: number
  team: 0 | 1
  character_id: string
  name: string
  classe: string
  level: number
  settled: boolean
}>

export type KolizeumLobbyRow = Readonly<{
  id: string
  fight: string
  creator: string
  format: 1 | 3 | 6
  pledge_mist: string
  pot_mist: string
  level_min: number
  level_max: number
  public: boolean
  can_join: boolean
  status: 'open' | 'started' | 'settling'
  fighters: readonly KolizeumFighterRow[]
}>

export type ClosableFightRow = Readonly<{ fight: string; kolizeum: string | null; tournament?: TournamentLink | null }>

/** zone.move RESEARCH_TTL_MS: after this age Search draws a fresh seed and resets consumption. */
export const ZONE_RESEARCH_TTL_MS = 7_200_000
export const zone_of = (x: number, z: number) => ({ zx: Math.floor(x / ZONE_SIZE), zz: Math.floor(z / ZONE_SIZE) })

type ZoneConsumption = Readonly<{ mob_taken: string; res_taken: readonly number[] }>

/** The groups still standing: a group owns bit `index` of `mob_taken`, and a set bit means an
 *  engage already consumed it (zone.move `consume_mob_group`). */
export const live_mob_groups = (
  groups: readonly MobGroupRow[],
  { mob_taken }: ZoneConsumption
): readonly MobGroupRow[] => {
  const taken = BigInt(mob_taken)
  return groups.filter(({ index }) => (taken & (1n << BigInt(index))) === 0n)
}

/** The packs still standing, each with what remains: `res_taken` grows lazily on chain, so an
 *  index past its end was never touched (zone.move `consume_resource_node`). */
export const live_resource_packs = (
  packs: readonly ResourcePackRow[],
  { res_taken }: ZoneConsumption
): readonly ResourcePackRow[] =>
  packs.flatMap((pack) => {
    const left = pack.nodes - (res_taken[pack.index] ?? 0)
    return left > 0 ? [{ ...pack, nodes: left }] : []
  })

/** The AUTHORED speed law (world.move SPEED_BUDGET 1150 ×100 fixed-point): 11.5 blocks/s —
 *  engine RUN_SPEED 10.5 + 10% terrain slack. The server enforces the SAME number the chain
 *  proves travel against; never a separate constant. */
const SPEED_BUDGET_FIXED = 1150n
const SPEED_SCALE = 100_000n
const PET_SPEED_NUMERATOR = 3n
const PET_SPEED_DENOMINATOR = 2n
export const SPEED_BUDGET_BLOCKS_PER_SECOND = Number(SPEED_BUDGET_FIXED) / 100

/** The 1008-close reasons that mean the SERVER dropped this client for a rule violation —
 *  the server's cool-off ban and the client's red connection state both key on this ONE set
 *  (lifecycle closes like REPLACED / ALREADY_CONNECTED share the code, never the meaning). */
export const VIOLATION_DROP_REASONS: ReadonlySet<string> = new Set(['SPEED', 'RATE_LIMIT'])
/** the same account connected elsewhere and this socket lost the seat — terminal for the kicked tab */
export const TAKEOVER_DROP_REASONS: ReadonlySet<string> = new Set(['ALREADY_CONNECTED', 'REPLACED'])

/** What one socket may do, fixed at upgrade by its URL and echoed in its acceptance. `open` (no
 *  `address`) reads public data with nothing to prove; `signed` (`address`) adds its own account's
 *  reads; `seated` (`address` and `seat=1`) is the game seat and mounts everything. Only the seat is
 *  one per address. */
export type Claim = Readonly<{ stage: 'open' }> | Readonly<{ stage: 'signed' | 'seated'; address: string }>
/** The query flag that asks for the game seat beside `address`. */
export const SEAT_FLAG = Object.freeze({ param: 'seat', value: '1' })
/** Mounted pet = ×1.5 (world.move PET_NUM/PET_DEN, the both-end rule chain-side). */
export const PET_SPEED_MULTIPLIER = Number(PET_SPEED_NUMERATOR) / Number(PET_SPEED_DENOMINATOR)

/** Exact client twin of `world_map::travel_ok`. This is a presentation gate, never authority:
 *  it keeps transaction controls hidden until the chain can prove the same checkpoint leg. */
export const travel_proof_ready = ({
  from_x,
  from_z,
  from_ms,
  pet_at_start,
  to_x,
  to_z,
  now_ms,
  pet_now,
}: Readonly<{
  from_x: number
  from_z: number
  from_ms: number
  pet_at_start: boolean
  to_x: number
  to_z: number
  now_ms: number
  pet_now: boolean
}>): boolean => {
  const integers = [from_x, from_z, from_ms, to_x, to_z, now_ms]
  if (!integers.every(Number.isSafeInteger) || now_ms < from_ms) return false
  const speed =
    pet_at_start && pet_now ? (SPEED_BUDGET_FIXED * PET_SPEED_NUMERATOR) / PET_SPEED_DENOMINATOR : SPEED_BUDGET_FIXED
  const budget = (BigInt(now_ms - from_ms) * speed) / SPEED_SCALE
  const dx = BigInt(Math.abs(to_x - from_x))
  const dz = BigInt(Math.abs(to_z - from_z))
  return budget * budget >= dx * dx + dz * dz
}

/** Chat limits — shared so the client pre-limits what the server's flood gate enforces. */
export const CHAT_MAX_LENGTH = 240
export const CHAT_MIN_INTERVAL_MS = 1000
export const CHAT_MAX_ITEM_LINKS = 16

export type ChatItemLink = Readonly<{ id: string; name: string }>
export type ChatMessage = Readonly<{ text: string; items: readonly ChatItemLink[] }>
export type ChatMessagePart =
  | Readonly<{ kind: 'text'; text: string }>
  | Readonly<{ kind: 'position'; world: string; x: number; z: number }>
  | Readonly<{ kind: 'item'; id: string; name: string }>

export type ChatMacroContext = Readonly<{
  classe: string
  level: number
  experience: string
  world: string
  x: number
  z: number
}>

const class_name = (classe: string): string =>
  classe
    .split('_')
    .filter(Boolean)
    .map((part) => `${part.slice(0, 1).toUpperCase()}${part.slice(1)}`)
    .join(' ')

/** Resolve sender-owned chat macros once. Item markers consume their matching submitted link
 *  in order, so two objects with the same display name remain distinct. */
export const expand_chat_message = (
  message: Readonly<ChatMessage>,
  context: Readonly<ChatMacroContext>
): readonly ChatMessagePart[] => {
  const pending = [...message.items]
  const parts: ChatMessagePart[] = []
  const push_text = (text: string): void => {
    if (!text) return
    const previous = parts.at(-1)
    if (previous?.kind === 'text') parts[parts.length - 1] = Object.freeze({ kind: 'text', text: previous.text + text })
    // eslint-disable-next-line fp-law/no-mutating-methods -- local construction of the returned immutable parts.
    else parts.push(Object.freeze({ kind: 'text', text }))
  }
  let cursor = 0
  while (cursor < message.text.length) {
    const candidates = [
      { at: message.text.indexOf('%pos%', cursor), kind: 'position' as const, item: -1 },
      { at: message.text.indexOf('%xp%', cursor), kind: 'xp' as const, item: -1 },
      ...pending.map((item, index) => ({
        at: message.text.indexOf(`[${item.name}]`, cursor),
        kind: 'item' as const,
        item: index,
      })),
    ].filter(({ at }) => at >= 0)
    const [next] = candidates.sort((left, right) => left.at - right.at || left.item - right.item)
    if (!next) {
      push_text(message.text.slice(cursor))
      break
    }
    push_text(message.text.slice(cursor, next.at))
    if (next.kind === 'position') {
      parts.push(Object.freeze({ kind: 'position', world: context.world, x: context.x, z: context.z }))
      cursor = next.at + '%pos%'.length
    } else if (next.kind === 'xp') {
      const { percent } = experience_progress(Number(context.experience))
      push_text(`${class_name(context.classe)} Lvl ${context.level} (${percent}%)`)
      cursor = next.at + '%xp%'.length
    } else {
      const [item] = pending.splice(next.item, 1)
      parts.push(Object.freeze({ kind: 'item', id: item!.id, name: item!.name }))
      cursor = next.at + item!.name.length + 2
    }
  }
  return Object.freeze(parts)
}

/** The owner's admin address — ONE home: the server's `ADMIN_ADDRESSES` default and the
 *  client's admin-page gate both derive from it. UI-side gating is cosmetic; authority stays
 *  the server whitelist and the on-chain caps. */
export const DEFAULT_ADMIN_ADDRESS = '0x3d1342fb7de99c69ce821183bcfc5b6374d81453bf5ca9bf7e383e75b3722983'

// ╔════════════════ [ client → server (intents, never queries) ] ══════════════ ]

export type ClientPackets = {
  'packet/agent_observe': { id: number; observation: AgentObservation | null }
  'packet/inventory_observe': { id: number; observation: AgentObservation | null }
  /** A hosted bot's own status, relayed to the owner observing its account. Never stored. */
  'packet/agent_status': { status: AgentStatus }
  /** The sole pre-auth packet: proof over the challenge issued by this exact socket. */
  'packet/signature_response': { bytes: string; signature: string }
  'packet/position': {
    character_id: string
    checkpoint: string
    x: number
    y: number
    z: number
    riding: boolean
    gliding: boolean
  }
  'packet/chat': { character_id: string; parts: readonly ChatMessagePart[] }
  'packet/chat_party': { character_id: string; parts: readonly ChatMessagePart[] }
  'packet/chat_whisper': { character_id: string; to: string; parts: readonly ChatMessagePart[] }
  /** A live fight action relayed to the other fighters. The fight package owns its shape. */
  'packet/fight_action': { fight: string; action: FightWireAction }
  /** A rejected drafted turn asks every watcher to replace from indexed chain truth. */
  'packet/fight_resync': { fight: string }
  /** One sampled public profile/equipment read; null retires the current inspection. */
  'packet/inspection_request': { id: number; query: InspectionQuery | null }
  /** Browse intents — each folds its observation into state; the server pushes what it observes and
   *  streams its changes while observed. Null stops observing. Not a query: state, then push. */
  'packet/leaderboard_observe': { observation: LeaderboardObservation | null }
  'packet/market_prices_observe': { observation: MarketPriceObservation | null }
  'packet/market_observe': { observation: MarketObservation | null }
  /** Commit this character as a spectator of one nearby fight. */
  'packet/spectate': { character_id: string; fight: string | null }
  /** Temporary F-modal hydration; never changes committed spectator state. */
  'packet/fight_preview': { character_id: string; fight: string | null }
  /** One ambient fight per connection; locality is checked against this character. */
  'packet/fight_nearby': { character_id: string; fight: string | null }
  /** Registry + name derived the character ID client-side. Current wallet custody is mutable,
   *  so this narrowly asks the indexed owner of that exact object. */
  'packet/character_owner_request': { id: number; character_id: string }
  /** Privileged dashboard request — whitelisted addresses only; everyone else gets a refusal. */
  'packet/admin_request':
    | {
        id: number
        kind: 'overview'
        revenue_days: AdminRangeDays
        players_days: AdminRangeDays
        transactions_days: AdminRangeDays
        online_days: AdminRangeDays
        addresses_days: AdminRangeDays
        characters_days: AdminRangeDays
      }
    | { id: number; kind: 'overview_section'; section: AdminOverviewSection; days: AdminRangeDays }
  /** Authenticated transport probe. The server echoes the opaque id; neither side stores it. */
  'packet/ping': { id: number }
}

// ╔════════════════ [ server → client (the push stream) ] ═════════════════════ ]

type InventoryPacketType =
  | 'packet/inventory'
  | 'packet/item_updated'
  | 'packet/item_removed'
  | 'packet/listings'
  | 'packet/trades'
  | 'packet/characters'
  | 'packet/fight_state'
  | 'packet/fight_resolutions'
  | 'packet/agent_status'
export type InventoryPacket = { [K in InventoryPacketType]: { type: K } & ServerPackets[K] }[InventoryPacketType]

export type ServerPackets = {
  'packet/inventory_observed': { id: number; packet: InventoryPacket | null }
  /** Only ever carried inside `packet/inventory_observed`. `null` says the bot's socket closed. */
  'packet/agent_status': { status: AgentStatus | null }
  /** To a hosted bot only: an owner started watching its wallet, so it sends its current status. */
  'packet/agent_status_wanted': Record<never, never>
  /** To a hosted bot only: no owner received the status it stamped `sampled_at`. The bot shares no more
   * until an owner asks again. It names the status it answers, so a late one never quiets a newer status. */
  'packet/agent_status_unwatched': { sampled_at: number }
  'packet/agent_observed': {
    id: number
    characters: readonly CharacterRow[]
    selected_character_id: string | null
    failed: boolean
  }
  'packet/signature_request': { payload: string }
  'packet/connection_accepted': Claim
  'packet/pong': { id: number }
  'packet/characters': { characters: CharacterRow[] }
  /** Every held item, whatever kiosk custody it sits in. */
  'packet/inventory': { items: ItemRow[] }
  'packet/friends': { friends: FriendRow[] }
  'packet/claims': { claims: ClaimRow[] }
  /** Ended fight seats still owing settlement or automatic loot claims. */
  'packet/fight_resolutions': { resolutions: FightResolutionRow[] }
  /** Fully settled fights this participant may reclaim after reconnect. */
  'packet/closable_fights': { fights: ClosableFightRow[] }
  'packet/giftcards': { giftcards: GiftcardRow[] }
  'packet/listings': MarketSnapshot
  'packet/mastery': { mastery: MasteryRow | null; offers: MasteryOfferRow[] }
  'packet/trades': { trades: TradeRow[] }
  'packet/trade_destroyed': { trade: string }

  'packet/server_info': {
    /** Unique authenticated addresses across the cluster, not a census of humans. */
    online: number
    /** Unique live server-tracked characters across all worlds, including fights and dungeons. */
    online_characters: number | null
    /** Every live socket across the cluster, visitors included; null or absent while unknown. */
    online_sockets?: number | null
    /** Of `online`, the sockets sharing a hosted bot status. Sent to admins only; null while unknown. */
    online_agents?: number | null
    indexing_lag: number | null
    current_epoch: string | null
    chain_timestamp_ms: number | null
    /** Elapsed server time since reading this checkpoint; cache reuse must not rewind interpolation. */
    chain_sample_age_ms: number | null
    /** Rolling public sale prices before fees; a null window has incomplete history. */
    market_volume?: MarketVolume | null
  }
  /** Version 0 is the global emergency brake; null means the projection is not available yet. */
  'packet/game_state': { frozen: boolean | null }
  'packet/character_owner_response': { id: number; character_id: string; name: string; owner: string }

  /** The complete zone subscription window for this connection. Rows outside it are obsolete;
   *  rows inside it stay until their normal deltas replace them. */
  'packet/tracked_zones': { character_id: string; world: string; zones: { zx: number; zz: number }[] }
  'packet/zones': { zones: ZoneRow[] }
  'packet/fights': { fights: FightRow[] }
  /** A tracked zone's SEED-DERIVED population — every group and every pack the seed draws,
   *  consumption NOT applied. It is a pure function of the seed, so it is sent once per zone
   *  per seed (when a discovered zone enters the spiral, and again when the zone re-rolls).
   *  What is still ALIVE derives from the zone's own `mob_taken`/`res_taken`, which ride
   *  `packet/zones` — one home for a zone's mutable state, ~200 bytes per change instead of
   *  the whole population. */
  'packet/zone_spawns': {
    world: string
    zx: number
    zz: number
    mobs: MobGroupRow[]
    resources: ResourcePackRow[]
  }
  /** One dungeon-slug-scoped lobby; refreshed from graph truth on run/fight writes. */
  'packet/dungeon_lobby': { lobby: DungeonLobbyRow }

  'packet/player_appeared': { player: PresenceRow }
  'packet/players_moved': { positions: readonly PlayerPosition[] }
  'packet/player_left': { character_id: string }

  /** One of the player's items changed in a way its receipt could not carry (capped scribe
   *  roll, pet feed scaling, a fresh mint's rolled stats) — the projected row, whole. */
  'packet/item_updated': { item: ItemRow }
  /** A held item left this wallet's kiosks or was destroyed. */
  'packet/item_removed': { item: string; version: string }

  /** A fight was born in a tracked zone: the whole projected row, as in `packet/fights`. */
  'packet/fight_created': { fight: FightRow }
  /** A nearby fight changed phase (started or ended) — the zone's bystanders keep their sword
   *  markers honest without ever re-pulling the fights list. */
  'packet/fight_phase': { fight: string; phase: 'active' | 'ended' }
  'packet/player_equipment': { character_id: string; slot: VisibleSlot; item_type: string | null }

  'packet/chat_message': {
    name?: string | null
    channel: 'world' | 'party' | 'whisper'
    scope: string | null
    from: string
    character_id: string
    character: string
    parts: readonly ChatMessagePart[]
  }

  'packet/fight_state': { fight: string; state: FightStateRow; seats: Record<string, number> }
  /** `started_ms` is the relay's wall-clock witness of the transition (absent when this socket
   *  armed after the fight had already begun). */
  'packet/fight_started': { fight: string; queue: string[]; started_ms?: string }
  /** The per-turn seed witness (fight.move TurnSeedUsed — every turn, player and mob) — the
   *  client's fight core replays the pending boundary deterministically off it. */
  'packet/turn_seed': { fight: string; seat: string; seed: string }
  /** A fighter walked out (fight.move FighterForfeited). The mesh relay carries a forfeit to
   *  whoever was listening at that instant; this is the durable witness — the chain's, so a
   *  peer who reconnects or missed the relay still replays the walk-out on its own screen. */
  'packet/fighter_forfeited': { fight: string; fighter: string }
  'packet/fight_ended': { fight: string; winner: number | null }
  'packet/fight_drops': { fight: string; fighter: string; kares: string; drops: { item_type: string; qty: number }[] }
  /** Another fighter's live turn intent, relayed after a shape check only. */
  'packet/fight_action': { fight: string; from: string; action: FightWireAction }

  'packet/party': { character_id: string; party: PartyRow | null }
  'packet/party_invites': { character_id: string; parties: PartyRow[] }

  'packet/inspection_result': { id: number; result: InspectionResult }
  'packet/inspection_error': { id: number }
  'packet/leaderboard': { snapshot: LeaderboardSnapshot }
  'packet/leaderboard_error': { observation: LeaderboardObservation; reason: 'unavailable' }
  'packet/market_slice': MarketPage & { observation: MarketObservation }
  /** The newest openings of the boxes an `openings` observation names, sent again when one of them opens. */
  'packet/box_openings': {
    observation: MarketObservation
    openings: readonly BoxOpeningRow[]
    /** Every KARES card packs have burned since the first one, in base units. */
    burned_kares: string
  }
  /** Every publicly listed type with its quote, sent when the list changes while any market surface is observed. */
  'packet/market_types': { items: readonly MarketType[] }
  'packet/market_prices': { observation: MarketPriceObservation } & MarketPriceSnapshot
  'packet/market_history': {
    sales: MarketSaleRow[]
    revenue_30d_mist: string
    total: number
    profits: { kiosk: string; amount_mist: string }[]
  }
  'packet/listing_sold': { sale: MarketSaleRow }

  'packet/kolizeums': { lobbies: KolizeumLobbyRow[] }
  'packet/tournaments': { tournaments: readonly TournamentRow[] }
  'packet/tournaments_error': { reason: 'unavailable' }

  'packet/admin_response':
    | { id: number; kind: 'overview'; result: AdminOverviewResult }
    | { id: number; kind: 'overview_section'; result: AdminOverviewSectionResult }

  'packet/error': { id?: number; reason: string }
}

// ╔════════════════ [ Derived unions + the parse door ] ═══════════════════════ ]

export type ClientPacket = { [K in keyof ClientPackets]: { type: K } & ClientPackets[K] }[keyof ClientPackets]
export type ServerPacket = { [K in keyof ServerPackets]: { type: K } & ServerPackets[K] }[keyof ServerPackets]
export type Packet = ClientPacket | ServerPacket

/** The server is trusted and shares this package; the client only decodes JSON syntax here. */
export const parse_server_packet = (raw: string): ServerPacket => JSON.parse(raw) as ServerPacket

const is_finite_number = (value: unknown): value is number => Number.isFinite(value)

const is_id = (value: unknown): value is string => typeof value === 'string' && value.startsWith('0x')
const parse_character_owner_request = (packet: Record<string, unknown>): ClientPacket => {
  if (!Number.isInteger(packet.id)) throw new Error('packet/character_owner_request needs an integer id')
  if (!is_id(packet.character_id)) throw new Error('packet/character_owner_request needs a character id')
  return packet as ClientPacket
}

const chat_part_record = (part: unknown): Record<string, unknown> => {
  if (typeof part !== 'object' || part === null || Array.isArray(part)) throw new Error('chat part is invalid')
  return part as Record<string, unknown>
}

const parse_chat_text_part = (part: Readonly<Record<string, unknown>>): ChatMessagePart => {
  if (typeof part.text !== 'string') throw new Error('chat text part is invalid')
  return Object.freeze({ kind: 'text', text: part.text })
}

const parse_chat_position_part = (part: Readonly<Record<string, unknown>>): ChatMessagePart => {
  const { world, x, z } = part
  if (
    typeof world !== 'string' ||
    world.length === 0 ||
    world.length > 64 ||
    !is_finite_number(x) ||
    !is_finite_number(z)
  )
    throw new Error('chat position part is invalid')
  return Object.freeze({ kind: 'position', world, x, z })
}

const parse_chat_item_part = (part: Readonly<Record<string, unknown>>): ChatMessagePart => {
  const { id, name } = part
  if (!is_id(id) || typeof name !== 'string' || name.length === 0 || name.length > 80)
    throw new Error('chat item part is invalid')
  return Object.freeze({ kind: 'item', id, name })
}

const parse_chat_part = (part: unknown): ChatMessagePart => {
  const row = chat_part_record(part)
  if (row.kind === 'text') return parse_chat_text_part(row)
  if (row.kind === 'position') return parse_chat_position_part(row)
  if (row.kind === 'item') return parse_chat_item_part(row)
  throw new Error('chat part kind is invalid')
}

const chat_part_length = (part: Readonly<ChatMessagePart>): number => {
  if (part.kind === 'text') return part.text.length
  if (part.kind === 'item') return part.name.length + 2
  return part.world.length + String(part.x).length + String(part.z).length + 6
}

const meaningful_chat_part = (part: Readonly<ChatMessagePart>): boolean =>
  part.kind !== 'text' || part.text.trim().length > 0

const assert_chat_parts = (value: unknown): readonly ChatMessagePart[] => {
  if (!Array.isArray(value) || value.length === 0 || value.length > 64) throw new Error('chat needs bounded parts')
  const parts = value.map(parse_chat_part)
  const display_length = parts.reduce((total, part) => total + chat_part_length(part), 0)
  if (!parts.some(meaningful_chat_part)) throw new Error('chat text is empty')
  if (display_length > CHAT_MAX_LENGTH) throw new Error(`chat text exceeds ${CHAT_MAX_LENGTH}`)
  return Object.freeze(parts)
}

const assert_bounded_json = (value: unknown, depth = 0): void => {
  if (depth > 5) throw new Error('packet data is nested too deeply')
  if (value === null || ['string', 'number', 'boolean'].includes(typeof value)) return
  if (Array.isArray(value)) {
    if (value.length > 380) throw new Error('packet array is too large')
    value.forEach((entry) => assert_bounded_json(entry, depth + 1))
    return
  }
  if (typeof value !== 'object') throw new Error('packet data is not JSON')
  const entries = Object.entries(value)
  if (entries.length > 128) throw new Error('packet object is too large')
  entries.forEach(([, entry]) => assert_bounded_json(entry, depth + 1))
}

const parse_fight_action_packet = (
  packet: Readonly<Record<string, unknown>>
): Extract<ClientPacket, { type: 'packet/fight_action' }> => {
  if (!is_id(packet.fight)) throw new Error('packet/fight_action needs a fight id')
  if (typeof packet.action !== 'object' || packet.action === null || Array.isArray(packet.action))
    throw new Error('packet/fight_action needs an action object')
  assert_bounded_json(packet.action)
  return { type: 'packet/fight_action', fight: packet.fight, action: parse_fight_wire_action(packet.action) }
}

const parse_market_observe_packet = (
  packet: Readonly<Record<string, unknown>>
): Extract<ClientPacket, { type: 'packet/market_observe' }> => ({
  type: 'packet/market_observe',
  observation: parse_market_observation(packet.observation),
})

const valid_admin_range = (days: unknown): days is AdminRangeDays =>
  typeof days === 'number' && [1, 7, 30, 90, 365].includes(days)
const valid_overview_ranges = (packet: Readonly<Record<string, unknown>>): boolean =>
  [
    packet.revenue_days,
    packet.players_days,
    packet.transactions_days,
    packet.online_days,
    packet.addresses_days,
    packet.characters_days,
  ].every(valid_admin_range)

const ADMIN_OVERVIEW_SECTIONS: readonly AdminOverviewSection[] = Object.freeze([
  'revenue',
  'players',
  'transactions',
  'online',
  'addresses',
  'characters',
])

type ParsedAdminRequest = Extract<ClientPacket, { type: 'packet/admin_request' }>
type AdminRequestParser = (packet: Readonly<Record<string, unknown>>, id: number) => ParsedAdminRequest

const parse_overview_request: AdminRequestParser = (packet, id) => {
  if (!valid_overview_ranges(packet)) throw new Error('packet/admin_request needs supported overview ranges')
  return {
    type: 'packet/admin_request',
    id,
    kind: 'overview',
    revenue_days: packet.revenue_days as AdminRangeDays,
    players_days: packet.players_days as AdminRangeDays,
    transactions_days: packet.transactions_days as AdminRangeDays,
    online_days: packet.online_days as AdminRangeDays,
    addresses_days: packet.addresses_days as AdminRangeDays,
    characters_days: packet.characters_days as AdminRangeDays,
  }
}

const parse_overview_section_request: AdminRequestParser = (packet, id) => {
  if (!ADMIN_OVERVIEW_SECTIONS.includes(packet.section as AdminOverviewSection) || !valid_admin_range(packet.days))
    throw new Error('packet/admin_request needs a supported overview section and range')
  return {
    type: 'packet/admin_request',
    id,
    kind: 'overview_section',
    section: packet.section as AdminOverviewSection,
    days: packet.days,
  }
}

const ADMIN_REQUEST_PARSERS: Readonly<Record<string, AdminRequestParser>> = Object.freeze({
  overview: parse_overview_request,
  overview_section: parse_overview_section_request,
})

const parse_admin_request_packet = (
  packet: Readonly<Record<string, unknown>>
): Extract<ClientPacket, { type: 'packet/admin_request' }> => {
  if (!Number.isInteger(packet.id)) throw new Error('packet/admin_request needs an integer id')
  const id = packet.id as number
  const parser = ADMIN_REQUEST_PARSERS[String(packet.kind)]
  if (!parser) throw new Error(`unknown admin kind "${String(packet.kind)}"`)
  return parser(packet, id)
}

type ObservationParser = (packet: Readonly<Record<string, unknown>>) => ClientPacket
const OBSERVATION_PARSERS: ReadonlyMap<string, ObservationParser> = new Map<string, ObservationParser>([
  [
    'packet/inventory_observe',
    (packet) => {
      if (
        !Number.isSafeInteger(packet.id) ||
        Number(packet.id) < 0 ||
        (packet.observation !== null && !valid_agent_observation(packet.observation))
      )
        throw new Error('Invalid inventory observation')
      return { type: 'packet/inventory_observe', id: packet.id as number, observation: packet.observation }
    },
  ],
  [
    'packet/agent_observe',
    (packet) => {
      if (
        !Number.isSafeInteger(packet.id) ||
        Number(packet.id) < 0 ||
        (packet.observation !== null && !valid_agent_observation(packet.observation))
      )
        throw new Error('Invalid agent observation')
      return { type: 'packet/agent_observe', id: packet.id as number, observation: packet.observation }
    },
  ],
  ['packet/inspection_request', parse_inspection_request],
  ['packet/market_observe', parse_market_observe_packet],
  [
    'packet/market_prices_observe',
    (packet) => ({
      type: 'packet/market_prices_observe',
      observation: parse_market_price_observation(packet.observation),
    }),
  ],
  [
    'packet/leaderboard_observe',
    (packet) => ({
      type: 'packet/leaderboard_observe' as const,
      observation: parse_leaderboard_observation(packet.observation),
    }),
  ],
])

const REQUEST_PARSERS = new Map<string, (packet: Record<string, unknown>) => ClientPacket>([
  [
    'packet/agent_status',
    (packet) => {
      if (!valid_agent_status(packet.status)) throw new Error('Invalid agent status')
      return { type: 'packet/agent_status', status: packet.status }
    },
  ],
  ['packet/character_owner_request', parse_character_owner_request],
  ['packet/admin_request', parse_admin_request_packet],
  [
    'packet/ping',
    (packet) => {
      if (!Number.isSafeInteger(packet.id) || Number(packet.id) < 0) throw new Error('packet/ping needs a safe id')
      return packet as ClientPacket
    },
  ],
])

/** Parse one raw client message into a declared packet, or throw — never coerce. The server
 *  calls this at its door; an undeclared or malformed packet is refused before any module. */
export function parse_client_packet(raw: string | Buffer): ClientPacket {
  const packet = JSON.parse(String(raw)) as Record<string, unknown>
  const { type } = packet
  if (type === 'packet/signature_response') {
    if (typeof packet.bytes !== 'string' || typeof packet.signature !== 'string')
      throw new Error('packet/signature_response needs bytes and signature')
    return packet as ClientPacket
  }
  if (type === 'packet/position') {
    const { character_id, checkpoint, x, y, z, riding, gliding } = packet
    if (
      !is_id(character_id) ||
      typeof checkpoint !== 'string' ||
      !/^.{1,256}$/.test(checkpoint) ||
      ![x, y, z].every(is_finite_number) ||
      ![riding, gliding].every((value) => typeof value === 'boolean')
    )
      throw new Error('packet/position needs { character_id, checkpoint, x, y, z, riding, gliding }')
    return packet as ClientPacket
  }
  if (type === 'packet/chat' || type === 'packet/chat_party') {
    if (!is_id(packet.character_id)) throw new Error(`${type} needs a character_id`)
    return { type, character_id: packet.character_id, parts: assert_chat_parts(packet.parts) }
  }
  if (type === 'packet/chat_whisper') {
    if (!is_id(packet.character_id)) throw new Error('packet/chat_whisper needs a character_id')
    if (!is_id(packet.to)) throw new Error('packet/chat_whisper needs a target address')
    return { type, character_id: packet.character_id, to: packet.to, parts: assert_chat_parts(packet.parts) }
  }
  if (type === 'packet/fight_action') return parse_fight_action_packet(packet)
  if (type === 'packet/fight_resync') {
    if (!is_id(packet.fight)) throw new Error('packet/fight_resync needs a fight id')
    return { type, fight: packet.fight }
  }
  const observation_parser = OBSERVATION_PARSERS.get(type as string)
  if (observation_parser) return observation_parser(packet)
  if (['packet/spectate', 'packet/fight_preview', 'packet/fight_nearby'].includes(String(type))) {
    if (!is_id(packet.character_id)) throw new Error('packet/spectate needs a character_id')
    if (packet.fight !== null && !is_id(packet.fight)) throw new Error('packet/spectate needs a fight id or null')
    return packet as ClientPacket
  }
  const parse = REQUEST_PARSERS.get(String(type))
  if (parse) return parse(packet)
  throw new Error(`unknown packet type "${String(type)}"`)
}

export type MarketVolume = Readonly<{ day_mist: string; month_mist: string; history_days: number }>

/** Maximum checkpoint indexing lag for playable state, shared by web and hosted actors. */
export const PLAYABLE_INDEXING_LAG = 300

/** Public fight board and marker visibility, in world blocks. */
export const FIGHT_VIEW_RADIUS_BLOCKS = 50

export type {
  HostedBotDescriptor,
  HostedConnectRequest,
  HostedOwnerStatus,
  HostedReturnResponse,
  HostedChallengeInput,
  HostedChallengeResponse,
  HostedVerifyResponse,
  HostedAuthorizeResponse,
  HostedProvisionResponse,
} from './hosted_connect.ts'
export { hosted_challenge_message, validate_hosted_challenge, same_hosted_bot } from './hosted_connect.ts'
export type { HostedChallengeEnvelope } from './hosted_connect.ts'
