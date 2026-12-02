// SPDX-License-Identifier: LicenseRef-AresRPG-Source-Available
// © 2026 Sceat — All rights reserved. See LICENSE.
// Game side only: the site reads neither the dungeon nor the world table.

import { dungeons } from '../content/dungeons.ts'
import { titleize } from '../content/titles.ts'
import { worlds_source } from '../content/worlds.ts'

import type { EncyclopediaText } from './copy.ts'

/** A dungeon key says where it is used: the dungeon it opens and the city that holds its portal. */
export const key_effect_text = (item_type: string, text: EncyclopediaText): string | null => {
  const opened = dungeons.find(({ key }) => key === item_type)?.dungeon
  const city = worlds_source.flatMap(({ cities }) => cities).find(({ dungeon }) => dungeon === opened)?.city
  return opened && city ? text('key_opens', { dungeon: titleize(opened), city: titleize(city) }) : null
}
