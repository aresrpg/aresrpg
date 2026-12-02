// SPDX-License-Identifier: LicenseRef-AresRPG-Source-Available
// © 2026 Sceat — All rights reserved. See LICENSE.
// Card packs: packs bought with the currency and opened at once, cards sold back to one house pot.
// The house is a rewards object, so it is read and funded like the other reward reserves.
import type { SuiGrpcClient } from '@mysten/sui/grpc'
import { Transaction } from '@mysten/sui/transactions'
import { normalizeStructTag, normalizeSuiAddress, normalizeSuiObjectId, parseStructTag } from '@mysten/sui/utils'

import type { Pins, SDK } from './client.ts'
import { receipt_digest, spending_receipt, type Receipt } from './cache.ts'
import { move_abort } from './transaction_error.ts'
import { kares_payment, kares_pins, kares_shared, positive_kares_amount, rewards_shared_pin } from './kares_ptb.ts'
import { create_kiosk_runner, type KioskCapLoader, type KioskCustody } from './kiosk_runner.ts'
import { box_rolls, LOOT_BOX_BATCH_LIMIT, type BoxRoll } from './loot_boxes.ts'
import { item_template_id } from './seed_ids.ts'
import { living_content } from './pins.ts'

/** What `sell_card` throws when the house refuses for a short pot: the one failure a sell-back may have. */
export const PACK_POT_SHORT = 'pack_pot_short'
const POT_SHORT_ABORT = '5'

type GameSdk = ReturnType<typeof SDK>
type Json = Readonly<Record<string, unknown>>
type PackageClient = Pick<SuiGrpcClient, 'movePackageService'>

export type PackHouse = Readonly<{
  id: string
  treasury: string
  treasury_bps: number
  burn_bps: number
  pot: bigint
  /** Pack tier template → the price of one pack. */
  packs: ReadonlyMap<string, bigint>
  /** Card template → what the house pays for that card. */
  cards: ReadonlyMap<string, bigint>
}>

export type PackAdminIntent =
  | Readonly<{ kind: 'create'; treasury_bps: number; burn_bps: number }>
  | Readonly<{ kind: 'deposit'; amount: bigint }>
  | Readonly<{ kind: 'withdraw'; amount: bigint }>
  | Readonly<{ kind: 'pack_price' | 'card_price'; template: string; price: bigint }>

const u64 = (value: unknown, name: string): bigint => {
  const raw = typeof value === 'object' && value !== null ? (value as Json).value : value
  if (typeof raw !== 'string' || !/^(0|[1-9]\d*)$/.test(raw)) throw new Error(`Invalid pack house ${name}`)
  return BigInt(raw)
}

const prices = (value: unknown, name: string): ReadonlyMap<string, bigint> => {
  const rows = (value as Json | undefined)?.contents
  if (!Array.isArray(rows)) throw new Error(`Invalid pack house ${name}`)
  return new Map(
    rows.map((row: Json) => {
      if (typeof row.key !== 'string') throw new Error(`Invalid pack house ${name}`)
      return [normalizeSuiObjectId(row.key), u64(row.value, name)] as const
    })
  )
}

/** The fullnode owns the Move layout; this checks the shape and names every field. */
export const decode_pack_house = (json: Json): PackHouse => {
  if (typeof json.id !== 'string' || typeof json.treasury !== 'string') throw new Error('Invalid pack house identity')
  return Object.freeze({
    id: normalizeSuiObjectId(json.id),
    treasury: normalizeSuiAddress(json.treasury),
    treasury_bps: Number(u64(json.treasury_bps, 'treasury share')),
    burn_bps: Number(u64(json.burn_bps, 'burn share')),
    pot: u64(json.pot, 'pot'),
    packs: prices(json.packs, 'pack prices'),
    cards: prices(json.cards, 'card prices'),
  })
}

const house_pin = (sdk: Pick<GameSdk, 'pins'>) => rewards_shared_pin(sdk.pins.kares_pack_house, 'pack house')

/** Null until the treasury has created the house and its pin is recorded. */
export const read_pack_house = async (
  client: Pick<SuiGrpcClient, 'core'> | GameSdk['sui_client'],
  raw_pins: Pins
): Promise<PackHouse | null> => {
  if (!raw_pins.kares_pack_house) return null
  const pin = house_pin({ pins: raw_pins })
  const pins = kares_pins(raw_pins)
  const { objects } = await client.core.getObjects({ objectIds: [pin.id], include: { json: true } })
  const [object] = objects
  if (!object || object instanceof Error || !object.json) throw new Error('Unexpected pack house')
  // The house module arrives in an upgrade, so its type carries that upgrade's package id, not the original
  // one. The pin names the object; the type is checked by module, name and currency.
  const { module, name, typeParams } = parseStructTag(object.type!)
  const [token] = typeParams
  const currency = token && normalizeStructTag(token) === normalizeStructTag(pins.coin_type)
  if (module !== 'packs' || name !== 'House' || !currency) throw new Error('Unexpected pack house')
  return decode_pack_house(object.json)
}

/** Treasury transactions. `create` names the game's burn proof by the package that first defined it. */
export const create_pack_admin_transaction = async (
  sdk: Pick<GameSdk, 'pins'>,
  client: PackageClient,
  recipient: string,
  intent: PackAdminIntent
): Promise<Transaction> => {
  const pins = kares_pins(sdk.pins)
  const tx = new Transaction()
  const call = (name: string, args: Parameters<Transaction['moveCall']>[0]['arguments'], types: string[] = []) =>
    tx.moveCall({
      target: `${pins.package}::packs::${name}`,
      typeArguments: [pins.coin_type, ...types],
      arguments: args,
    })
  if (intent.kind === 'create') {
    const { datatype } = await client.movePackageService.getDatatype({
      packageId: String(sdk.pins.package),
      moduleName: 'api',
      name: 'CardBurned',
    }).response
    if (!datatype?.definingId) throw new Error('The deployed game has no pack burn proof')
    call(
      'create',
      [kares_shared(tx, pins.community, false), tx.pure.u64(intent.treasury_bps), tx.pure.u64(intent.burn_bps)],
      [`${datatype.definingId}::api::CardBurned`]
    )
    return tx
  }
  const house = kares_shared(tx, house_pin(sdk))
  if (intent.kind === 'deposit') call('deposit', [house, kares_payment(sdk, tx, intent.amount)])
  else if (intent.kind === 'withdraw')
    tx.transferObjects([call('withdraw', [house, tx.pure.u64(positive_kares_amount(intent.amount))])], recipient)
  else
    call(intent.kind === 'pack_price' ? 'set_pack_price' : 'set_card_price', [
      house,
      tx.pure.id(intent.template),
      tx.pure.u64(intent.price),
    ])
  return tx
}

/** Buying and selling, for any signer. A hosted actor signs these as the site does. */
export const pack_actions = (
  sdk: GameSdk,
  { kiosk_cap, address }: Readonly<{ kiosk_cap: KioskCapLoader; address: string }>
) => {
  const { with_kiosk } = create_kiosk_runner(sdk, kiosk_cap)
  const template_of = (item_type: string): string => {
    const { content_root, seed_package_original } = living_content(sdk, 'pack transaction')
    return item_template_id(content_root, seed_package_original, item_type)
  }
  return Object.freeze({
    /** Pay for `count` packs of one tier and roll them in the same transaction. The house names the price
     *  when the transaction is built; `max_total` is what the buyer agreed to pay for all of them. */
    buy_packs: async ({
      tier_item_type,
      count,
      max_total,
    }: {
      tier_item_type: string
      count: number
      max_total: bigint
    }): Promise<Readonly<ReturnType<typeof spending_receipt> & { rolls: readonly BoxRoll[] }>> => {
      if (!Number.isInteger(count) || count < 1 || count > LOOT_BOX_BATCH_LIMIT) throw new Error('Invalid pack amount')
      const tier = template_of(tier_item_type)
      const house = house_pin(sdk)
      const price = (await read_pack_house(sdk.sui_client, sdk.pins))?.packs.get(tier)
      if (!price) throw new Error('This pack is not on sale')
      const total = price * BigInt(count)
      if (total > max_total) throw new Error('The pack price is above the agreed total')
      await sdk.hydrate_unknown([tier])
      const tx = sdk.tx()
      sdk.doors.buy_packs(tx, {
        house: { objectId: house.id, initialSharedVersion: house.shared_version },
        payment: kares_payment(sdk, tx, total),
        tier,
        count,
      })
      const receipt = await sdk.execute(tx, { include: { objectTypes: true } })
      return Object.freeze({ ...spending_receipt(receipt), rolls: box_rolls(receipt, tier, count) })
    },

    /** Burn one card and receive its price. The chain refuses while the pot is short. */
    sell_card: async ({
      item_id,
      custody,
    }: {
      item_id: string
      custody?: KioskCustody
    }): Promise<Readonly<{ digest: string }>> => {
      const house = house_pin(sdk)
      const receipt = await with_kiosk(
        (tx, kiosk, cap) => {
          const [paid] = sdk.doors.sell_card(tx, {
            house: { objectId: house.id, initialSharedVersion: house.shared_version },
            kiosk,
            cap,
            item_id,
          })
          tx.transferObjects([paid!], address)
        },
        { custody }
      ).catch((error: unknown) => {
        const abort = move_abort(error)
        throw abort?.module === 'packs' && abort.code === POT_SHORT_ABORT
          ? new Error(PACK_POT_SHORT, { cause: error })
          : error
      })
      return Object.freeze({ digest: receipt_digest(receipt) })
    },
  })
}

/** The treasury's own action: create the house, fund or drain its pot, set a price. */
export const pack_admin =
  (sdk: GameSdk, { address, client }: Readonly<{ address: string; client: PackageClient }>) =>
  async (intent: PackAdminIntent): Promise<Readonly<{ digest: string; receipt: Receipt }>> => {
    const receipt = await sdk.execute(await create_pack_admin_transaction(sdk, client, address, intent), {
      include: { objectTypes: true },
      budget: 'estimate',
    })
    return Object.freeze({ digest: receipt_digest(receipt), receipt })
  }

export type PackActions = ReturnType<typeof pack_actions> & Readonly<{ admin: ReturnType<typeof pack_admin> }>
