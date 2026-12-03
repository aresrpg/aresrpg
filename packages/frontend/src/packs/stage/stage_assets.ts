// SPDX-License-Identifier: LicenseRef-AresRPG-Source-Available
// © 2026 Sceat — All rights reserved. See LICENSE.
// The card pack stage's drawn sprites, resolved by Vite, and their loading as decoded images.

import { report_error } from '../../reporting.ts'

import { POSES, type PackTier } from './stage_times.ts'

const SPRITES: Readonly<Record<string, string>> =
  typeof Bun === 'undefined'
    ? import.meta.glob('../../assets/packs/*/*.webp', { eager: true, import: 'default', query: '?url' })
    : Object.freeze({})

/** path: `<folder>/<name>` under assets/packs, without the extension. */
export const sprite_url = (path: string): string => SPRITES[`../../assets/packs/${path}.webp`] ?? ''

export type StageImages = ReadonlyMap<string, HTMLImageElement>

const PACK_STATES = ['intact', 'cracked', 'open', 's1', 's2', 's3'] as const
export type PackState = (typeof PACK_STATES)[number]
export const pack_image_key = (tier: PackTier, state: PackState): string => `p${tier}_${state}`

const IMAGE_PATHS: readonly (readonly [string, string])[] = [
  ...POSES.map((pose) => [`y_${pose}`, `yajin/${pose}`] as const),
  ...['slash', 'claw', 'smoke', 'sigil'].map((name) => [`f_${name}`, `fx/${name}`] as const),
  ...([1, 2, 3, 4] as const).flatMap((tier) =>
    PACK_STATES.map((state) => [pack_image_key(tier, state), `packs/t${tier}_${state}`] as const)
  ),
  ['burst', 'fx/burst_strip'],
]

const load_image = async (key: string, path: string): Promise<readonly [string, HTMLImageElement] | null> => {
  try {
    const image = new Image()
    // The load event is the wait: `decode()` of an image outside the document can stay pending on a phone,
    // and one pending sprite would keep the whole stage from starting.
    const loaded = new Promise<void>((resolve, reject) => {
      image.addEventListener('load', () => resolve(), { once: true })
      image.addEventListener('error', () => reject(new Error(`pack sprite ${path} did not load`)), { once: true })
    })
    // eslint-disable-next-line functional/immutable-data -- This loader owns the newly created browser image.
    image.src = sprite_url(path)
    await loaded
    return [key, image]
  } catch (error: unknown) {
    // The stage draws without a missing sprite; the cause stays in diagnostics.
    report_error(error, { area: 'pack-stage-images' })
    return null
  }
}

export const load_stage_images = async (): Promise<StageImages> => {
  const loaded = await Promise.all(IMAGE_PATHS.map(([key, path]) => load_image(key, path)))
  return new Map(loaded.filter((entry): entry is readonly [string, HTMLImageElement] => entry !== null))
}

/** A tier's pack sprite, falling back to the first tier's drawing. */
export const pack_image = (images: StageImages, tier: PackTier, state: PackState): HTMLImageElement | null =>
  images.get(pack_image_key(tier, state)) ?? images.get(pack_image_key(1, state)) ?? null
