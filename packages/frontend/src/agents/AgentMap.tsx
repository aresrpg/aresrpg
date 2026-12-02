// SPDX-License-Identifier: LicenseRef-AresRPG-Source-Available
// © 2026 Sceat — All rights reserved. See LICENSE.
// The AI page's map: where the shown hero stands and where its run fought. It is the game's own map, composed
// from the same terrain sampler and layer painters as the minimap and the world map; this file adds no painter
// of its own. It reads the bot account's heroes and the run's totals, and it only shows. It is loaded on
// demand, because the terrain needs the engine and the site's pages load no game code.
import { useEffect, useMemo, useRef, useState } from 'react'
import { IconButton } from '@aresrpg/ui'
import { Minus, Plus } from 'lucide-react'
import { chain_to_client_coordinate } from '@aresrpg/immutable'
import { zone_of, type AgentStatus, type CharacterRow } from '@aresrpg/protocol'
import { city_map_overlays, compile_runtime_world_recipe, sample_world_column } from '@aresrpg/engine'

import { character_icon } from '../content/assets.ts'
import { titleize } from '../content/titles.ts'
import { city_at_position, world_terrain } from '../content/worlds.ts'
import type { AppCopy } from '../i18n/copy.ts'
import { dungeon_portal_markers } from '../modules/world_spawns.ts'
import {
  draw_city_layer,
  draw_dungeon_portal_markers,
  draw_portraits,
  draw_zone_counts,
  draw_zone_layer,
} from '../game/hud/map_layers.ts'
import { paint_map_relief, useMapRelief } from '../game/hud/useMapRelief.ts'
import { step_world_map_lod, world_map_lod, world_map_zone_lod } from '../game/hud/world_map_lod.ts'

import { agent_text } from './activity_text.ts'
import { fought_zones } from './totals.ts'

const MAP_SIZE = 768
/** The lens opens on about a dozen zones around the hero: its own zone and where it lately fought. */
const OPENING_LOD = 2

/** Each hero's portrait as an image the canvas can draw; a portrait that is not loaded yet draws as a ring. */
const usePortraits = (heroes: readonly CharacterRow[]): ReadonlyMap<string, HTMLImageElement> => {
  const [loaded, set_loaded] = useState<ReadonlyMap<string, HTMLImageElement>>(new Map())
  const sources = heroes
    .map(
      ({ id, classe, sex, color_1, color_2, color_3 }) =>
        `${id}|${character_icon(classe, sex, { color_1, color_2, color_3 }) ?? ''}`
    )
    .join(',')
  useEffect(() => {
    let live = true
    for (const entry of sources.split(',')) {
      const [id, source] = entry.split('|')
      if (!id || !source) continue
      const image = new Image()
      // eslint-disable-next-line functional/immutable-data -- an Image element loads only through its own onload and src
      image.onload = () => {
        if (live) set_loaded((current) => new Map([...current, [id, image]]))
      }
      // eslint-disable-next-line functional/immutable-data -- an Image element loads only through its own onload and src
      image.src = source
    }
    return () => {
      live = false
    }
  }, [sources])
  return loaded
}

const AgentMap = ({
  copy,
  hero,
  heroes,
  run,
}: Readonly<{
  copy: AppCopy
  hero: CharacterRow
  heroes: readonly CharacterRow[]
  run: AgentStatus['runs'][number] | undefined
}>) => {
  const canvas_ref = useRef<HTMLCanvasElement | null>(null)
  const [level, set_level] = useState(OPENING_LOD)
  const portraits = usePortraits(heroes)
  const world = hero.world ?? hero.checkpoint_world ?? null
  const compiled = useMemo(() => {
    const terrain = world_terrain(world)
    if (!terrain) return null
    try {
      return compile_runtime_world_recipe(terrain)
    } catch (error) {
      console.error('The agent map could not compile the world recipe.', error)
      return null
    }
  }, [world])
  const cities = useMemo(() => (compiled ? city_map_overlays(compiled) : Object.freeze([])), [compiled])
  const here = { x: chain_to_client_coordinate(hero.x ?? 0), z: chain_to_client_coordinate(hero.z ?? 0) }
  const lod = world_map_lod(here.x, here.z, level)
  const relief = useMapRelief(compiled, lod)
  const fights = useMemo(() => fought_zones(run, world ?? ''), [run, world])
  const { center_x, center_z, radius } = lod

  useEffect(() => {
    const context = canvas_ref.current?.getContext('2d')
    if (!context || !compiled) return
    const view = { center_x, center_z, size: MAP_SIZE, radius }
    paint_map_relief(context, relief, view, MAP_SIZE)
    const zone_lod = world_map_zone_lod(radius, MAP_SIZE)
    // A zone the run fought in is lit; the rest keeps the map's veil.
    if (zone_lod.layer) draw_zone_layer(context, view, (zx, zz) => fights.has(`${zx}:${zz}`))
    draw_city_layer(context, view, cities)
    draw_dungeon_portal_markers(context, view, dungeon_portal_markers(world))
    draw_zone_counts(context, view, fights)
    draw_portraits(
      context,
      view,
      heroes
        .filter((other) => (other.world ?? other.checkpoint_world) === world && other.x != null && other.z != null)
        .map((other) => ({
          x: other.x!,
          z: other.z!,
          image: portraits.get(other.id) ?? null,
          chosen: other.id === hero.id,
        }))
    )
  }, [compiled, relief, center_x, center_z, radius, cities, fights, heroes, hero.id, portraits, world])

  if (!compiled) return null
  const city = city_at_position(world, Math.round(here.x), Math.round(here.z))
  const place = city
    ? titleize(city.id)
    : titleize(sample_world_column(compiled, Math.round(here.x), Math.round(here.z)).biome.name)
  const zone = zone_of(hero.x ?? 0, hero.z ?? 0)
  const here_fights = fights.get(`${zone.zx}:${zone.zz}`)
  return (
    <div className="agent-map" data-agent-map="">
      <canvas ref={canvas_ref} width={MAP_SIZE} height={MAP_SIZE} role="img" aria-label={`${hero.name} · ${place}`} />
      <div className="agent-map-controls aui-segments">
        <IconButton
          className="aui-icon-button--small"
          label={agent_text(copy, 'map_zoom_in')}
          icon={<Plus size={16} />}
          disabled={step_world_map_lod(level, -1) === level}
          onClick={() => set_level((current) => step_world_map_lod(current, -1))}
        />
        <IconButton
          className="aui-icon-button--small"
          label={agent_text(copy, 'map_zoom_out')}
          icon={<Minus size={16} />}
          disabled={step_world_map_lod(level, 1) === level}
          onClick={() => set_level((current) => step_world_map_lod(current, 1))}
        />
      </div>
      <p className="agent-map-place agent-glass m-0">
        {place}
        {here_fights ? ` · ${agent_text(copy, 'map_fights', { fights: String(here_fights) })}` : ''}
      </p>
    </div>
  )
}
export default AgentMap
