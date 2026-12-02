// SPDX-License-Identifier: LicenseRef-AresRPG-Source-Available
// © 2026 Sceat — All rights reserved. See LICENSE.
// The character builder — creation + progression through the app's ONE chain door. Creation
// projects only receipt facts; the server streams the full chain-authored row.

import type { KioskOwnerCap } from '@mysten/kiosk'
import { bcs } from '@mysten/sui/bcs'
import { deriveDynamicFieldID, deriveObjectID } from '@mysten/sui/utils'

import { SDK } from './client.ts'
import { living_content } from './pins.ts'
import { receipt_digest, receipt_event } from './cache.ts'
import { normalize_character_name } from './character_name.ts'
import { CHARACTER_PRICE_MIST } from './character_price.ts'
import { create_kiosk_runner, type KioskCapLoader, type KioskCustody } from './kiosk_runner.ts'
import { world_content_id } from './seed_ids.ts'

export type { KioskOwnerCap } from '@mysten/kiosk'
export {
  CHARACTER_NAME_MAX_LENGTH,
  CHARACTER_NAME_MIN_LENGTH,
  is_valid_character_name,
  normalize_character_name,
} from './character_name.ts'

type GameSdk = ReturnType<typeof SDK>

export { CHARACTER_PRICE_MIST } from './character_price.ts'

export const character_id = (name_registry_id: string, name: string): string =>
  deriveObjectID(
    name_registry_id,
    '0x1::string::String',
    bcs.String.serialize(normalize_character_name(name)).toBytes()
  )

/** The framework's permanent `Claimed(character_id)` dynamic-field marker. Querying this object
 * distinguishes an unused name from a deleted character without simulating a paid mint. */
export const character_claim_id = (name_registry_id: string, name: string): string =>
  deriveDynamicFieldID(
    name_registry_id,
    '0x2::derived_object::Claimed',
    bcs.Address.serialize(character_id(name_registry_id, name)).toBytes()
  )

export type CharacterCreateCtx = {
  name: string
  classe: string
  male: boolean
  color_1: number
  color_2: number
  color_3: number
  kiosk_cap: KioskOwnerCap | null
}

export type CharacterCreateInput = Readonly<Omit<CharacterCreateCtx, 'kiosk_cap'>>

/** Create returns exactly what the receipt CONTAINS — the digest and the created id from the
 *  `CharacterCreated` event. The full row is chain-initialized state the client must never
 *  invent: the server streams it (the indexer routes the event to the owner's channel). */
export const character_create = async (
  sdk: GameSdk,
  { name, classe, male, color_1, color_2, color_3, kiosk_cap }: CharacterCreateCtx,
  first_world: string
): Promise<{ digest: string; character_id: string; kiosk_cap: KioskOwnerCap }> => {
  const normalized_name = normalize_character_name(name)
  const { content_root, seed_package_original } = living_content(sdk, 'Character creation')
  const first_world_content = world_content_id(content_root, seed_package_original, first_world)
  await sdk.hydrate_unknown([first_world_content])
  const tx = sdk.tx()
  sdk.with_personal_kiosk(tx, kiosk_cap, (kiosk, cap) => {
    sdk.doors.create_character(tx, {
      payment: sdk.coin_of(tx, CHARACTER_PRICE_MIST),
      kiosk,
      cap,
      raw_name: normalized_name,
      classe,
      male,
      color_1,
      color_2,
      color_3,
      first_world: first_world_content,
    })
  })
  const { receipt, kiosk_cap: settled_kiosk_cap } = await sdk.execute_personal_kiosk(tx, kiosk_cap)
  const character_id = receipt_event(receipt, '::character::CharacterCreated')?.character
  if (typeof character_id !== 'string') throw new Error('The create receipt did not expose its CharacterCreated id.')
  return { digest: receipt_digest(receipt), character_id, kiosk_cap: settled_kiosk_cap }
}

export type CharacterDeleteInput = Readonly<{ character_id: string; custody: KioskCustody }>

/** The protected Move door refuses equipment, Party membership, dungeon runs and fired protectors. */
export const character_delete = async (
  sdk: GameSdk,
  kiosk_cap: KioskCapLoader,
  { character_id, custody }: CharacterDeleteInput
): Promise<{ digest: string }> => {
  const { with_kiosk } = create_kiosk_runner(sdk, kiosk_cap)
  const receipt = await with_kiosk((tx, kiosk, cap) => sdk.doors.delete_character(tx, { kiosk, cap, character_id }), {
    custody,
  })
  return { digest: receipt_digest(receipt) }
}

export { LOOT_BOX_BATCH_LIMIT, type BoxRoll } from './loot_boxes.ts'
