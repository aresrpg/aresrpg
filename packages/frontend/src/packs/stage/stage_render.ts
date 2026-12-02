// SPDX-License-Identifier: LicenseRef-AresRPG-Source-Available
// © 2026 Sceat — All rights reserved. See LICENSE.
// The card pack stage's frame loop: it fires due cues and copies the pure picture of time t to styles.
// Drawn at 24 frames a second; poses hold and change on hard cuts.

import { preload_audio } from '../../game/audio/audio_registry.ts'
import { report_error } from '../../reporting.ts'

import { load_stage_images, pack_image, type StageImages } from './stage_assets.ts'
import { STAGE_SOUNDS, build_cues } from './stage_cues.ts'
import {
  collect_nodes,
  create_stage_fx,
  type MountedFx,
  type StageContext,
  type StageNodes,
  type StageRuntime,
} from './stage_effects.ts'
import {
  IDLE_LIGHT,
  card_at,
  cam_at,
  extras_at,
  light_at,
  wide_cam,
  type Cam,
  type CardPose,
  type Extra,
  type Figure,
  type Light,
  type Plate,
} from './stage_scene.ts'
import {
  CARD_H,
  CARD_W,
  GRADE_COLOR,
  GROUND,
  MOVE_KEYS,
  NARROW_WIDTH,
  NEUTRAL_GLOW,
  PACK_GLOW,
  VIOLET,
  YAJIN_SCALE,
  build_times,
  is_spell,
  pack_at,
  pack_geometry,
  pack_idle,
  yajin_at,
  yajin_idle,
  type PackGeometry,
  type PackStageInput,
  type PackTier,
  type Run,
} from './stage_times.ts'

type Slot = { readonly el: HTMLImageElement; img: HTMLImageElement | null; w: number; h: number }
type Frame = Readonly<{ run: Run | null; t: number; now: number; narrow: boolean }>
type Renderer = StageContext &
  Readonly<{
    fx: MountedFx
    pack: Slot
    yajin: Slot
    pools: Readonly<{ back: Map<number, Slot>; front: Map<number, Slot> }>
  }>
type Placement = Readonly<{ rot: number; sx: number; sy: number; flip: boolean }>

const UPRIGHT: Placement = { rot: 0, sx: 1, sy: 1, flip: false }
const geometry_of = (images: StageImages, tier: PackTier): PackGeometry => {
  const intact = pack_image(images, tier, 'intact')
  return pack_geometry(intact?.naturalWidth || 329, intact?.naturalHeight || 640)
}

/* eslint-disable functional/immutable-data, functional/prefer-immutable-types, no-param-reassign -- the frame loop owns the inline styles of this mounted stage's nodes and its own frame state */

const set_sprite = (slot: Slot, img: HTMLImageElement | null, k: number): void => {
  if (!img || slot.img === img) return
  slot.img = img
  slot.el.src = img.src
  slot.w = img.naturalWidth * k
  slot.h = img.naturalHeight * k
  slot.el.style.width = `${slot.w}px`
  slot.el.style.height = `${slot.h}px`
}

const place = (el: HTMLElement, x: number, y: number, w: number, h: number, o: Placement): void => {
  el.style.transform = `translate(${x - w / 2}px,${y - h}px) rotate(${o.rot}deg) scale(${o.sx * (o.flip ? -1 : 1)},${o.sy})`
}

const draw_pack = (r: Renderer, frame: Frame): void => {
  const { nodes, runtime } = r
  const p = frame.run ? pack_at(frame.run, frame.t, [Math.random(), Math.random()]) : pack_idle(frame.now)
  const images = runtime.images ?? new Map()
  set_sprite(r.pack, pack_image(images, r.tier, p.sprite), runtime.geo.k)
  if (r.pack.img) {
    place(nodes.pack, p.x, GROUND + p.y, r.pack.w, r.pack.h, { rot: p.rot, sx: p.sx, sy: p.sy, flip: false })
    nodes.pack.style.opacity = String(p.op)
  }
  nodes.blob_pack.style.transform = `translate(${p.x - 100}px,${GROUND - 13}px) scale(${1.15 * p.sx},1)`
  nodes.blob_pack.style.opacity = String(0.5 * p.op)
}

/** Every change of pose rattles his bones, as in the ticker film. */
const rattle = (r: Renderer, frame: Frame, pose: string): void => {
  const { runtime } = r
  if (!frame.run || pose === runtime.pose_was || frame.now - runtime.rattle_at <= 120) return
  r.fx.one_of('bone', 0.3)
  runtime.rattle_at = frame.now
}

const draw_yajin = (r: Renderer, frame: Frame, glow: number): void => {
  const { nodes, runtime } = r
  const { run, t } = frame
  const y = run ? yajin_at(run, t, runtime.geo) : yajin_idle(frame.now)
  nodes.yajin.style.opacity = y ? '1' : '0'
  nodes.blob_yajin.style.opacity = y ? '0.5' : '0'
  runtime.pose_was = draw_yajin_body(r, frame, y, glow)
}

const draw_yajin_body = (r: Renderer, frame: Frame, y: ReturnType<typeof yajin_at>, glow: number): string | null => {
  if (!y) return null
  const { nodes, runtime } = r
  set_sprite(r.yajin, runtime.images?.get(`y_${y.pose}`) ?? null, YAJIN_SCALE)
  rattle(r, frame, y.pose)
  if (r.yajin.img) {
    const cx = y.anchor === 'l' ? y.x + r.yajin.w / 2 : y.x
    place(nodes.yajin, cx, GROUND + y.y, r.yajin.w, r.yajin.h, { ...UPRIGHT, flip: y.flip })
    // the pack's light throws his shadow away from it
    nodes.blob_yajin.style.transform = `translate(${cx - 100 + 46 * glow}px,${GROUND - 13}px) scale(${Math.min(1.5, r.yajin.w / 190) * (1 + 0.5 * glow)},1)`
  }
  const lit = frame.run !== null && !y.flip
  const casting = frame.run !== null && is_spell(frame.run) && frame.t < frame.run.T.atk
  nodes.yajin.classList.toggle('ps-rim', lit && glow > 0.35)
  nodes.yajin.classList.toggle('ps-rimv', lit && glow <= 0.35 && casting)
  return y.pose
}

const pool_slot = (r: Renderer, side: 'back' | 'front', index: number): Slot => {
  const pool = r.pools[side]
  const existing = pool.get(index)
  if (existing) return existing
  const el = document.createElement('img')
  el.alt = ''
  r.nodes[side === 'back' ? 'actors_back' : 'actors_front'].appendChild(el)
  const slot: Slot = { el, img: null, w: 0, h: 0 }
  pool.set(index, slot)
  return slot
}

const draw_plate = (el: HTMLElement, e: Plate): void => {
  el.style.width = `${e.w}px`
  el.style.height = 'auto'
  el.style.transformOrigin = '50% 50%'
  el.style.transform = e.transform
}

const draw_figure = (el: HTMLElement, img: HTMLImageElement, e: Figure): void => {
  const k = 'k' in e.size ? e.size.k : e.size.h / img.naturalHeight
  const w = img.naturalWidth * k
  const h = img.naturalHeight * k
  el.style.width = `${w}px`
  el.style.height = `${h}px`
  el.style.transformOrigin = ''
  const offset = { l: w / 2, r: -w / 2, c: 0 }[e.anchor]
  place(el, e.x + offset, e.y, w, h, { rot: e.rot, sx: 1, sy: e.sy, flip: e.flip })
}

const draw_extras = (r: Renderer, list: readonly Extra[]): void => {
  const used = { back: 0, front: 0 }
  list.forEach((e) => {
    const img = r.runtime.images?.get(e.img)
    if (!img) return
    const side = e.back ? 'back' : 'front'
    const slot = pool_slot(r, side, used[side])
    used[side] += 1
    if (slot.img !== img) {
      slot.img = img
      slot.el.src = img.src
    }
    slot.el.className = e.kind === 'figure' && e.clone ? 'ps-spr ps-clone' : 'ps-spr'
    slot.el.style.opacity = String(e.kind === 'plate' ? e.op : 1)
    slot.el.style.visibility = 'visible'
    if (e.kind === 'plate') draw_plate(slot.el, e)
    else draw_figure(slot.el, img, e)
  })
  ;(['back', 'front'] as const).forEach((side) =>
    r.pools[side].forEach((slot, index) => {
      if (index >= used[side]) slot.el.style.visibility = 'hidden'
    })
  )
}

const draw_light = (nodes: StageNodes, light: Light): void => {
  nodes.dim.style.opacity = String(light.dark)
  nodes.packglow.style.opacity = String(light.glow)
  nodes.lpool.style.opacity = String(light.pool)
  nodes.lpool.style.setProperty('--pc', light.pool_violet ? VIOLET : 'var(--gc)')
  nodes.rays.style.opacity = String(light.rays)
  nodes.motes.style.opacity = String(light.motes)
  nodes.cones.forEach((cone) => {
    cone.style.opacity = String(light.cones)
  })
  nodes.sunburst.style.opacity = String(light.sunburst)
}

const draw_card = (nodes: StageNodes, c: CardPose | null): void => {
  if (!c) {
    nodes.cardwrap.style.visibility = 'hidden'
    nodes.sil.style.visibility = 'hidden'
    nodes.cardhost.style.visibility = 'hidden'
    return
  }
  nodes.cardwrap.style.visibility = 'visible'
  // the card is never shown blank: it is a body of light until the reveal, then the light blooms off it
  const shine = c.sil ? 1 : c.shine
  nodes.sil.style.visibility = shine > 0 ? 'visible' : 'hidden'
  nodes.sil.style.opacity = String(shine * shine)
  nodes.sil.style.transform = `scale(${1 + (1 - shine) * 0.55})`
  nodes.cardhost.style.visibility = c.sil ? 'hidden' : 'visible'
  nodes.cardwrap.style.transform = `translate(${c.x - CARD_W / 2}px,${c.y - CARD_H / 2}px) rotate(${c.rot}deg) scale(${c.s * c.fl},${c.s})`
}

/** A plane further from the lens moves and grows less than the world; a nearer one more. */
const plane = (
  el: HTMLElement,
  size: Readonly<{ w: number; h: number }>,
  cx: number,
  cy: number,
  s: number,
  pan: number,
  zoom: number
): void => {
  const s0 = Math.min(size.w / 1200, size.h / 640)
  const fs = s0 * (1 + (s / s0 - 1) * zoom)
  const fxc = 600 + (cx - 600) * pan
  const fyc = 320 + (cy - 320) * pan
  el.style.transform = `translate(${size.w / 2 - fxc * fs}px,${size.h / 2 - fyc * fs}px) scale(${fs})`
}

const draw_camera = (r: Renderer, [cx0, cy0, cw, ch]: Cam): void => {
  const { nodes, runtime } = r
  const kx = (Math.random() - 0.5) * 26 * runtime.shake
  const ky = (Math.random() - 0.5) * 22 * runtime.shake
  runtime.shake = Math.max(0, runtime.shake - 0.06)
  const size = { w: runtime.width, h: runtime.height }
  const s = Math.min(size.w / cw, size.h / ch)
  nodes.world.style.transform = `translate(${size.w / 2 - (cx0 + kx) * s}px,${size.h / 2 - (cy0 + ky) * s}px) scale(${s})`
  plane(nodes.far, size, cx0, cy0, s, 0.4, 0.42)
  plane(nodes.mid, size, cx0 + kx * 0.5, cy0 + ky * 0.5, s, 0.7, 0.72)
  plane(nodes.near, size, cx0 + kx * 1.4, cy0 + ky * 1.4, s, 1.45, 1.3)
}

const fire_cues = (r: Renderer, raw: number): void => {
  const { runtime } = r
  for (let cue = runtime.cues[runtime.next]; cue && cue.t <= raw; cue = runtime.cues[runtime.next]) {
    runtime.next += 1
    cue.run(r.fx)
  }
}

const draw_frame = (r: Renderer, now: number): void => {
  const { run, t0, geo } = r.runtime
  const raw = run ? (now - t0) / 1000 : 0
  if (run) fire_cues(r, raw)
  const frame: Frame = { run, t: Math.floor(raw * 24) / 24, now, narrow: r.runtime.width < NARROW_WIDTH }
  const light = run ? light_at(run, frame.t) : IDLE_LIGHT
  draw_pack(r, frame)
  draw_yajin(r, frame, light.glow)
  draw_extras(r, run ? extras_at(run, frame.t, geo) : [])
  draw_light(r.nodes, light)
  draw_card(r.nodes, run ? card_at(run, frame.t, frame.narrow) : null)
  draw_camera(r, run ? cam_at(run, frame.t, frame.narrow) : wide_cam(frame.narrow))
}

/** Starts the opening for the confirmed card: a random move, its times and its cue sheet. */
const begin = (r: Renderer): void => {
  const { runtime } = r
  const { card } = r.read()
  if (runtime.run || !runtime.images || !card) return
  const big = card.grade === 'legendary' || card.grade === 'secret'
  const move = MOVE_KEYS[Math.floor(Math.random() * MOVE_KEYS.length)] ?? 'brawl'
  const run: Run = { move, big, common: card.grade === 'common', T: build_times(big, move) }
  runtime.cues = build_cues(run, runtime.geo, {
    grade: card.grade,
    color: GRADE_COLOR[card.grade],
    pay_multiple: card.pay_multiple,
  })
  runtime.next = 0
  r.fx.glow(big ? NEUTRAL_GLOW : PACK_GLOW[r.tier])
  runtime.t0 = r.reduced ? performance.now() - run.T.end * 1000 : performance.now()
  runtime.run = run
}

export type StageController = Readonly<{ start: () => void; dispose: () => void }>

export const mount_stage = (root: HTMLElement, tier: PackTier, read: () => PackStageInput): StageController => {
  const nodes = collect_nodes(root)
  const runtime: StageRuntime = {
    alive: true,
    wanted: false,
    frame: 0,
    images: null,
    geo: pack_geometry(329, 640),
    run: null,
    t0: 0,
    cues: [],
    next: 0,
    shake: 0,
    scars: [],
    pose_was: null,
    rattle_at: 0,
    width: root.clientWidth,
    height: root.clientHeight,
    finished: false,
  }
  const context: StageContext = {
    nodes,
    runtime,
    tier,
    reduced: matchMedia('(prefers-reduced-motion: reduce)').matches,
    read,
  }
  const slot = (el: HTMLImageElement): Slot => ({ el, img: null, w: 0, h: 0 })
  const r: Renderer = {
    ...context,
    fx: create_stage_fx(context),
    pack: slot(nodes.pack),
    yajin: slot(nodes.yajin),
    pools: { back: new Map(), front: new Map() },
  }
  preload_audio(STAGE_SOUNDS)
  r.fx.glow(PACK_GLOW[tier])
  const observer = new ResizeObserver(() => {
    runtime.width = root.clientWidth
    runtime.height = root.clientHeight
  })
  observer.observe(root)
  const tick = (): void => {
    if (!runtime.alive) return
    draw_frame(r, performance.now())
    runtime.frame = requestAnimationFrame(tick)
  }
  void load_stage_images()
    .then((images) => {
      if (!runtime.alive) return
      runtime.images = images
      runtime.geo = geometry_of(images, tier)
      if (runtime.wanted) begin(r)
      runtime.frame = requestAnimationFrame(tick)
    })
    .catch((error: unknown) => report_error(error, { area: 'pack-stage' }))
  return {
    start: () => {
      runtime.wanted = true
      begin(r)
    },
    dispose: () => {
      runtime.alive = false
      cancelAnimationFrame(runtime.frame)
      observer.disconnect()
      r.fx.dispose()
    },
  }
}

/** The card leans toward the pointer and shows the inner wall of its rim on that side. */
export const tilt_card = (el: HTMLElement, client_x: number, client_y: number): void => {
  const box = el.getBoundingClientRect()
  const axis = (value: number, start: number, size: number): string =>
    Math.min(1, Math.max(-1, ((value - start) / size - 0.5) * 2)).toFixed(3)
  el.classList.add('ps-live')
  el.style.setProperty('--ps-nx', axis(client_x, box.left, box.width))
  el.style.setProperty('--ps-ny', axis(client_y, box.top, box.height))
}

export const untilt_card = (el: HTMLElement): void => {
  el.classList.remove('ps-live')
  el.style.removeProperty('--ps-nx')
  el.style.removeProperty('--ps-ny')
}

/* eslint-enable functional/immutable-data, functional/prefer-immutable-types, no-param-reassign */
