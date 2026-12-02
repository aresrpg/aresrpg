// SPDX-License-Identifier: LicenseRef-AresRPG-Source-Available
// © 2026 Sceat — All rights reserved. See LICENSE.
/* eslint-disable fp-law/no-mutating-methods, functional/immutable-data, functional/prefer-immutable-types, no-param-reassign -- canvas rendering is an explicit effect boundary over its mutable drawing context. */
// MAP LAYERS — the canvas painters the minimap lens and the full world map share: zone
// delimitation (unsearched veil + gold boundary + optional signed zone labels), spawn markers,
// live players, and the player arrow. One home for every overlay mark, whatever the map size.

import { chain_to_client_coordinate, client_to_chain_coordinate, world_center } from '@aresrpg/immutable'
import { ZONE_SIZE, zone_of } from '@aresrpg/protocol'
import type { CityMapOverlay } from '@aresrpg/engine'

import type { spawn_markers } from '../../modules/world.ts'
import type { DungeonPortalMarker } from '../../modules/world_spawns.ts'

import { to_canvas } from './minimap_render.ts'

const ORIGIN_ZONE = zone_of(world_center, world_center)

export type MapView = Readonly<{ center_x: number; center_z: number; size: number; radius: number }>

const CITY_STRUCTURE_COLORS = Object.freeze([
  ['_road', 'rgba(185, 139, 85, 0.88)'],
  ['_field', 'rgba(137, 139, 63, 0.58)'],
  ['_garden', 'rgba(60, 125, 79, 0.68)'],
  ['_river', 'rgba(45, 122, 176, 0.82)'],
  ['_bridge', 'rgba(112, 76, 48, 0.9)'],
  ['_plaza', 'rgba(216, 200, 155, 0.92)'],
  ['_ruin', 'rgba(112, 119, 119, 0.86)'],
  ['_temple', 'rgba(47, 127, 134, 0.9)'],
  ['_gate', 'rgba(168, 95, 63, 0.9)'],
] as const)
const city_structure_color = (type: string): string =>
  CITY_STRUCTURE_COLORS.find(([suffix]) => type.endsWith(suffix))?.[1] ?? 'rgba(216, 200, 155, 0.78)'

const canvas_bounds = (
  view: MapView,
  bounds: Readonly<{ min_x: number; max_x: number; min_z: number; max_z: number }>
) => {
  const a = to_canvas(bounds.min_x, bounds.min_z, view.center_x, view.center_z, view.size, view.radius)
  const b = to_canvas(bounds.max_x + 1, bounds.max_z + 1, view.center_x, view.center_z, view.size, view.radius)
  return Object.freeze({ x: a.px, y: a.pz, width: b.px - a.px, height: b.pz - a.pz })
}

const visible_in_view = (
  view: MapView,
  bounds: Readonly<{ min_x: number; max_x: number; min_z: number; max_z: number }>
): boolean =>
  bounds.max_x >= view.center_x - view.radius &&
  bounds.min_x <= view.center_x + view.radius &&
  bounds.max_z >= view.center_z - view.radius &&
  bounds.min_z <= view.center_z + view.radius

export const draw_city_layer = (
  context: CanvasRenderingContext2D,
  view: MapView,
  cities: readonly CityMapOverlay[]
): void => {
  const pixels_per_block = view.size / (view.radius * 2)
  for (const city of cities) {
    const territory = canvas_bounds(view, city.bounds)
    context.save()
    context.fillStyle = 'rgba(200, 150, 60, 0.055)'
    context.fillRect(territory.x, territory.y, territory.width, territory.height)
    context.strokeStyle = 'rgba(245, 196, 92, 0.95)'
    context.lineWidth = 2
    context.shadowColor = 'rgba(245, 196, 92, 0.85)'
    context.shadowBlur = 8
    context.strokeRect(territory.x + 1, territory.y + 1, territory.width - 2, territory.height - 2)
    const core = canvas_bounds(view, city.core)
    context.shadowBlur = 0
    context.setLineDash([6, 4])
    context.strokeStyle = 'rgba(88, 255, 148, 0.72)'
    context.lineWidth = 1.5
    context.strokeRect(core.x + 0.5, core.y + 0.5, core.width - 1, core.height - 1)
    context.setLineDash([])
    if (pixels_per_block >= 0.12)
      for (const structure of city.structures) {
        if (!visible_in_view(view, structure.bounds)) continue
        const footprint = canvas_bounds(view, structure.bounds)
        context.fillStyle = city_structure_color(structure.type)
        context.fillRect(footprint.x, footprint.y, Math.max(1, footprint.width), Math.max(1, footprint.height))
      }
    context.restore()
  }
}

export const draw_zone_layer = (
  context: CanvasRenderingContext2D,
  view: MapView,
  discovered: (zx: number, zz: number) => boolean,
  labels = false
): void => {
  const { center_x, center_z, size, radius } = view
  const min_chain_x = client_to_chain_coordinate(center_x - radius)
  const min_chain_z = client_to_chain_coordinate(center_z - radius)
  const max_chain_x = client_to_chain_coordinate(center_x + radius)
  const max_chain_z = client_to_chain_coordinate(center_z + radius)
  const first = zone_of(Math.max(0, min_chain_x), Math.max(0, min_chain_z))
  const last = zone_of(Math.max(0, max_chain_x), Math.max(0, max_chain_z))
  for (let zx = first.zx; zx <= last.zx; zx += 1) {
    for (let zz = first.zz; zz <= last.zz; zz += 1) {
      const x0 = chain_to_client_coordinate(zx * ZONE_SIZE)
      const z0 = chain_to_client_coordinate(zz * ZONE_SIZE)
      const a = to_canvas(x0, z0, center_x, center_z, size, radius)
      const b = to_canvas(x0 + ZONE_SIZE, z0 + ZONE_SIZE, center_x, center_z, size, radius)
      if (!discovered(zx, zz)) {
        // the unsearched veil — the delimitation reads as territory, not just lines
        context.fillStyle = 'rgba(5, 5, 8, 0.42)'
        context.fillRect(a.px, a.pz, b.px - a.px, b.pz - a.pz)
      }
      context.strokeStyle = 'rgba(200, 150, 60, 0.38)'
      context.lineWidth = 1
      context.strokeRect(a.px + 0.5, a.pz + 0.5, b.px - a.px, b.pz - a.pz)
      if (labels) {
        // signed zone id, re-centred on the world origin — same convention as the compass line
        context.fillStyle = 'rgba(245, 208, 169, 0.55)'
        context.font = '500 11px var(--font-mono, monospace)'
        context.textAlign = 'left'
        context.textBaseline = 'top'
        context.fillText(`${zx - ORIGIN_ZONE.zx}·${zz - ORIGIN_ZONE.zz}`, a.px + 6, a.pz + 5)
      }
    }
  }
}

/** The active run is an exact client-space destination, never an entire zone. */
export const draw_position_target = (
  context: CanvasRenderingContext2D,
  view: MapView,
  target: Readonly<{ x: number; z: number }> | null
): void => {
  if (!target) return
  const { px, pz } = to_canvas(target.x, target.z, view.center_x, view.center_z, view.size, view.radius)
  context.save()
  context.beginPath()
  context.arc(px, pz, 7, 0, Math.PI * 2)
  context.strokeStyle = '#ffe2a0'
  context.lineWidth = 3
  context.shadowColor = '#071018'
  context.shadowBlur = 4
  context.stroke()
  context.restore()
}

export const draw_spawn_markers = (
  context: CanvasRenderingContext2D,
  view: MapView,
  markers: ReturnType<typeof spawn_markers>,
  resource_icon: (marker: ReturnType<typeof spawn_markers>[number]) => CanvasImageSource | null = () => null
): void => {
  for (const marker of markers) {
    if (!visible_in_view(view, { min_x: marker.x, max_x: marker.x, min_z: marker.z, max_z: marker.z })) continue
    const { px, pz } = to_canvas(marker.x, marker.z, view.center_x, view.center_z, view.size, view.radius)
    if (marker.kind === 'mob') {
      context.fillStyle = '#ff6b6b'
      context.beginPath()
      context.arc(px, pz, 4.5, 0, Math.PI * 2)
      context.fill()
    } else {
      const icon = resource_icon(marker)
      if (icon) {
        context.save()
        context.shadowColor = 'rgba(0, 0, 0, 0.9)'
        context.shadowBlur = 3
        context.drawImage(icon, px - 10, pz - 10, 20, 20)
        context.restore()
        continue
      }
      context.fillStyle = '#c8963c'
      context.beginPath()
      context.arc(px, pz, 3, 0, Math.PI * 2)
      context.fill()
    }
  }
}

/** Dungeon entrances: dark-green core with a bright breathing ring, shared by both map lenses. */
export const draw_dungeon_portal_markers = (
  context: CanvasRenderingContext2D,
  view: MapView,
  markers: readonly DungeonPortalMarker[],
  now = Date.now(),
  city_label?: (city: string) => string
): void => {
  const pulse = 4.5 + (Math.sin(now * 0.006) + 1) * 1.25
  for (const marker of markers) {
    const { px, pz } = to_canvas(marker.x, marker.z, view.center_x, view.center_z, view.size, view.radius)
    if (px < 0 || pz < 0 || px > view.size || pz > view.size) continue
    context.save()
    context.shadowColor = '#45ff88'
    context.shadowBlur = 10
    context.strokeStyle = '#58ff94'
    context.lineWidth = 1.5
    context.beginPath()
    context.arc(px, pz, pulse, 0, Math.PI * 2)
    context.stroke()
    context.shadowBlur = 0
    context.fillStyle = '#063d24'
    context.beginPath()
    context.arc(px, pz, 3.5, 0, Math.PI * 2)
    context.fill()
    if (city_label) {
      const name = marker.city.replaceAll('_', ' ').replace(/\b\w/g, (letter) => letter.toUpperCase())
      context.fillStyle = '#d8f9e4'
      context.font = '9px "JetBrains Mono", monospace'
      context.textAlign = 'center'
      context.fillText(city_label(name), px, pz - 10)
    }
    context.restore()
  }
}

const PLAYER_MARKS = {
  player: { color: '#4a9eff', radius: 3.5 },
  party: { color: '#4ee6cf', radius: 3.5 },
  leader: { color: '#f5cf73', radius: 5 },
} as const

export const draw_players = (
  context: CanvasRenderingContext2D,
  view: MapView,
  players: readonly Readonly<{ x: number; z: number; role?: 'player' | 'party' | 'leader' }>[]
): void => {
  for (const player of players) {
    const { px, pz } = to_canvas(
      chain_to_client_coordinate(player.x),
      chain_to_client_coordinate(player.z),
      view.center_x,
      view.center_z,
      view.size,
      view.radius
    )
    if (px < 0 || pz < 0 || px > view.size || pz > view.size) continue
    const mark = PLAYER_MARKS[player.role ?? 'player']
    context.fillStyle = mark.color
    context.beginPath()
    context.arc(px, pz, mark.radius, 0, Math.PI * 2)
    context.fill()
    context.strokeStyle = 'rgba(10, 10, 15, 0.8)'
    context.lineWidth = 1
    context.stroke()
  }
}

/** The player — a gold arrow rotated to the camera heading. */
export const draw_self_arrow = (
  context: CanvasRenderingContext2D,
  view: MapView,
  x: number,
  z: number,
  heading: number
): void => {
  const self = to_canvas(x, z, view.center_x, view.center_z, view.size, view.radius)
  context.save()
  context.translate(self.px, self.pz)
  context.rotate(heading)
  context.fillStyle = '#f5d0a9'
  context.strokeStyle = 'rgba(10, 10, 15, 0.9)'
  context.lineWidth = 1.5
  context.beginPath()
  context.moveTo(0, -7)
  context.lineTo(5, 6)
  context.lineTo(0, 3)
  context.lineTo(-5, 6)
  context.closePath()
  context.fill()
  context.stroke()
  context.restore()
}

/** A count at the centre of each zone that has one: how many times something happened there. */
export const draw_zone_counts = (
  context: CanvasRenderingContext2D,
  view: MapView,
  counts: ReadonlyMap<string, number>
): void => {
  for (const [key, count] of counts) {
    const [zx, zz] = key.split(':').map(Number)
    const { px, pz } = to_canvas(
      chain_to_client_coordinate((zx! + 0.5) * ZONE_SIZE),
      chain_to_client_coordinate((zz! + 0.5) * ZONE_SIZE),
      view.center_x,
      view.center_z,
      view.size,
      view.radius
    )
    if (px < 0 || pz < 0 || px > view.size || pz > view.size) continue
    const label = String(count)
    context.font = '700 13px var(--font-mono, monospace)'
    const radius = Math.max(11, context.measureText(label).width / 2 + 7)
    context.fillStyle = 'rgba(244, 185, 135, 0.95)'
    context.beginPath()
    context.arc(px, pz, radius, 0, Math.PI * 2)
    context.fill()
    context.strokeStyle = 'rgba(10, 10, 15, 0.85)'
    context.lineWidth = 2
    context.stroke()
    context.fillStyle = '#1c1509'
    context.textAlign = 'center'
    context.textBaseline = 'middle'
    context.fillText(label, px, pz + 0.5)
  }
}

/** A round portrait above each position, ringed; the chosen one is ringed in the accent. Chain space. */
export const draw_portraits = (
  context: CanvasRenderingContext2D,
  view: MapView,
  portraits: readonly Readonly<{ x: number; z: number; image: CanvasImageSource | null; chosen: boolean }>[]
): void => {
  const size = 36
  for (const { x, z, image, chosen } of portraits.toSorted(
    (left, right) => Number(left.chosen) - Number(right.chosen)
  )) {
    const { px, pz } = to_canvas(
      chain_to_client_coordinate(x),
      chain_to_client_coordinate(z),
      view.center_x,
      view.center_z,
      view.size,
      view.radius
    )
    if (px < 0 || pz < 0 || px > view.size || pz > view.size) continue
    const cy = pz - size * 0.7
    context.save()
    context.beginPath()
    context.arc(px, cy, size / 2, 0, Math.PI * 2)
    context.fillStyle = 'rgb(4, 4, 4)'
    context.fill()
    context.clip()
    if (image) context.drawImage(image, px - size / 2, cy - size / 2, size, size)
    context.restore()
    context.beginPath()
    context.arc(px, cy, size / 2, 0, Math.PI * 2)
    context.strokeStyle = chosen ? 'rgb(244, 185, 135)' : 'rgb(240, 238, 232)'
    context.lineWidth = chosen ? 3 : 2
    context.stroke()
  }
}
