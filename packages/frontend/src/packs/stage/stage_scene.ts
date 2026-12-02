// SPDX-License-Identifier: LicenseRef-AresRPG-Source-Available
// © 2026 Sceat — All rights reserved. See LICENSE.
// The rest of the stage picture as pure functions of time: summoned things, light, the card and the camera.

import {
  CLONE_BEAT,
  GROUND,
  HANG_Y,
  PACK_H,
  PX,
  YAJIN_SCALE,
  clamp,
  clone_beats,
  eo,
  is_spell,
  lerp,
  seg,
  sm,
  type Anchor,
  type PackGeometry,
  type Pose,
  type Run,
  type Times,
} from './stage_times.ts'

const beat = (t: number, d: number): boolean => Math.floor(t / d) % 2 === 1

// ── the summoned things: the trap's sigil and claws, the impulse's shadow clones ──
/** A flat plate laid on the ground (the sigil), drawn by its own transform. */
export type Plate = Readonly<{ kind: 'plate'; back: boolean; img: string; op: number; w: number; transform: string }>
/** A standing sprite: sized by a scale of its image (k) or by a height in world units. */
export type Figure = Readonly<{
  kind: 'figure'
  back: boolean
  img: string
  clone: boolean
  size: Readonly<{ k: number } | { h: number }>
  x: number
  y: number
  anchor: Anchor
  flip: boolean
  sy: number
  rot: number
}>
export type Extra = Plate | Figure

const sigil = (t: number, T: Times): readonly Extra[] => {
  const fade = 1 - seg(t, T.atk, T.atk + 0.25)
  if (t < 0.5 || fade <= 0) return []
  const g = clamp((t - 0.5) / 0.25)
  return [
    {
      kind: 'plate',
      back: true,
      img: 'f_sigil',
      w: 470 * g,
      op: fade * (0.8 + 0.2 * (beat(t, 0.1) ? 1 : 0)),
      transform: `translate(${PX}px,${GROUND + 6}px) translate(-50%,-50%) scale(1,.27) rotate(${Math.floor(t * 8) * 15}deg)`,
    },
  ]
}

const claws = (t: number, T: Times): readonly Extra[] => {
  if (t < 1.45 || t >= T.atk) return []
  const up = clamp((t - 1.45) / 0.2)
  const sq = seg(t, T.crack - 0.12, T.crack)
  const jolt = beat(t, 0.08) ? 3 : -3
  const j = t > T.crack ? jolt : 0
  return [-1, 1].map((s): Extra => ({
    kind: 'figure',
    back: s < 0,
    img: 'f_claw',
    clone: false,
    size: { h: 270 },
    x: PX + s * lerp(235, 160, sq) + j,
    y: GROUND + 14,
    anchor: 'c',
    flip: s < 0,
    sy: 0.15 + 0.85 * up,
    rot: -s * 12 * sq,
  }))
}

type CloneState = Readonly<{ pose: Pose; y: number; back: boolean }>
const striking = (T: Times, who: number, t: number): boolean =>
  clone_beats(T).some(([tt, striker]) => striker === who && t >= tt && t < tt + CLONE_BEAT)

const clone_on_top = (t: number, T: Times): CloneState => {
  if (t >= T.crack) return { pose: 'hop', y: beat(t, 0.1) ? 0 : -14, back: false }
  if (t >= T.crack - 0.3) return { pose: 'hop', y: -70, back: false }
  return { pose: 'hop', y: striking(T, 1, t) ? 0 : -30, back: false }
}
const clone_at_side = (i: number, t: number, T: Times): CloneState => {
  if (t >= T.crack) return { pose: beat(t + i * 0.05, 0.16) ? 'strain_b' : 'strain_a', y: 0, back: false }
  if (t >= T.crack - 0.3) return { pose: 'cross', y: 0, back: false }
  const mine = striking(T, i, t)
  return { pose: mine ? 'jab' : 'guard', y: 0, back: !mine }
}

const clones = (t: number, T: Times, geo: PackGeometry): readonly Extra[] => {
  if (t < 0.6 || t >= T.atk) return []
  const sy = 0.2 + 0.8 * clamp((t - 0.6) / 0.2)
  const figure = (c: CloneState, x: number, y: number, anchor: Anchor, flip: boolean): Extra => ({
    kind: 'figure',
    back: false,
    img: `y_${c.pose}`,
    clone: true,
    size: { k: YAJIN_SCALE },
    x,
    y,
    anchor,
    flip,
    sy,
    rot: 0,
  })
  const left = clone_at_side(0, t, T)
  const top = clone_on_top(t, T)
  const right = clone_at_side(2, t, T)
  return [
    figure(left, geo.left_edge - (left.back ? 26 : 0), GROUND + left.y, 'r', true),
    figure(top, PX, GROUND - PACK_H * 0.82 + top.y, 'c', beat(t, 0.26)),
    figure(right, geo.contact + (right.back ? 26 : 0), GROUND + right.y, 'l', false),
  ]
}

export const extras_at = (run: Run, t: number, geo: PackGeometry): readonly Extra[] => {
  if (run.move === 'trap') return [...sigil(t, run.T), ...claws(t, run.T)]
  if (run.move === 'clones') return clones(t, run.T, geo)
  return []
}

// ── light ──
export const glow_at = (run: Run, t: number): number => {
  const { T } = run
  if (t < T.crack) return 0
  if (t < T.atk) return 0.3 + 0.55 * seg(t, T.crack, T.atk)
  if (run.big && t < T.wake) return 0.1
  if (run.big && t < T.burst) return 0.5 + 0.5 * seg(t, T.wake, T.burst)
  return Math.max(0, 1 - seg(t, T.burst, T.burst + 1.1))
}

export const dark_at = (run: Run, t: number): number => {
  const { T } = run
  const spell = is_spell(run)
  if (t < T.atk) return spell ? 0.66 * seg(t, 0, 0.3) : 0.2 * seg(t, T.crack, T.atk)
  if (run.big && t < T.wake) return lerp(spell ? 0.66 : 0.2, 0.12, seg(t, T.slip, T.slip + 0.5))
  if (run.big && t < T.burst) return 0.12 + 0.56 * seg(t, T.wake, T.burst)
  if (t < T.reveal) return 0.42 * seg(t, T.burst + 0.15, T.hang)
  return lerp(0.42, 0, seg(t, T.reveal, T.settle + 0.4))
}

const rays_at = (run: Run, t: number): number => {
  const { T } = run
  if (run.big && t >= T.wake && t < T.burst) return 0.55 * seg(t, T.wake, T.burst)
  if (t < T.burst) return 0
  return 0.95 * (1 - seg(t, T.burst + 0.25, T.reveal + 0.2))
}

const sunburst_at = (run: Run, t: number): number => {
  const { T } = run
  if (t < T.rise) return 0
  if (t < T.reveal) return 0.55 * seg(t, T.rise, T.hang)
  return lerp(0.55, 0.22, seg(t, T.reveal, T.settle + 0.4))
}

export type Light = Readonly<{
  glow: number
  dark: number
  pool: number
  pool_violet: boolean
  rays: number
  motes: number
  cones: number
  sunburst: number
}>
export const IDLE_LIGHT: Light = {
  glow: 0,
  dark: 0,
  pool: 0,
  pool_violet: false,
  rays: 0,
  motes: 0.16,
  cones: 0,
  sunburst: 0,
}

export const light_at = (run: Run, t: number): Light => {
  const glow = glow_at(run, t)
  const dark = dark_at(run, t)
  const casting = is_spell(run) && t < run.T.atk
  return {
    glow,
    dark,
    pool: Math.max(glow, casting ? 0.35 * seg(t, 0.3, 0.6) : 0),
    pool_violet: is_spell(run) && t < run.T.crack,
    rays: rays_at(run, t),
    motes: 0.16 + 0.7 * Math.max(glow, dark * 0.6),
    cones: glow * 0.55,
    sunburst: sunburst_at(run, t),
  }
}

// ── the card: a body of light until the reveal, then the light blooms off it ──
export type CardPose = Readonly<{
  x: number
  y: number
  s: number
  fl: number
  sil: boolean
  shine: number
  rot: number
}>
const FLIPS = [1, 0.62, 0.14, 0.62]
const final_card = (narrow: boolean): Readonly<{ x: number; y: number }> =>
  narrow ? { x: 500, y: 250 } : { x: 400, y: 262 }

const card_rising = (t: number, T: Times): CardPose => {
  const top = GROUND - PACK_H * 0.8
  const u = eo(seg(t, T.rise, T.hang))
  const fl = T.hang - t < 0.14 ? 1 : (FLIPS[Math.floor((t - T.rise) * 15) % FLIPS.length] ?? 1)
  return { x: PX - 8, y: lerp(top, HANG_Y, u), s: lerp(0.28, 1, u), fl, sil: true, shine: 1, rot: lerp(-22, 0, u) }
}

export const card_at = (run: Run, t: number, narrow: boolean): CardPose | null => {
  const { T } = run
  if (t < T.rise) return null
  if (t < T.hang) return card_rising(t, T)
  if (t < T.reveal) {
    const s = 1 + (run.big ? 0.03 * Math.sin((t - T.hang) * 24) : 0)
    return { x: PX - 8, y: HANG_Y + Math.sin((t - T.hang) * 5) * 5, s, fl: 1, sil: true, shine: 1, rot: 0 }
  }
  const F = final_card(narrow)
  const punch = 1.26 - 0.26 * eo(seg(t, T.reveal, T.reveal + 0.24))
  const m = sm(seg(t, T.reveal + 0.18, T.settle + 0.2))
  const shine = 1 - seg(t, T.reveal + 0.08, T.reveal + 0.75)
  return { x: lerp(PX - 8, F.x, m), y: lerp(HANG_Y, F.y, m), s: punch, fl: 1, sil: false, shine, rot: 0 }
}

// ── the camera: [centre x, centre y, width, height] of the world it frames ──
export type Cam = readonly [number, number, number, number]
type CamKey = Readonly<{ t: number; cam: Cam; cut: boolean }>

export const wide_cam = (narrow: boolean): Cam => (narrow ? [615, 330, 600, 620] : [620, 322, 1200, 640])
const medium_cam = (run: Run, n: boolean): Cam => {
  if (run.move === 'clones') return n ? [560, 300, 780, 700] : [570, 285, 1100, 700]
  if (is_spell(run)) return n ? [560, 335, 780, 640] : [570, 335, 1100, 600]
  return n ? [600, 345, 500, 540] : [640, 348, 880, 500]
}
const push_cam = (run: Run, n: boolean): Cam => {
  if (is_spell(run)) return n ? [540, 350, 560, 560] : [570, 352, 860, 480]
  return n ? [560, 360, 400, 460] : [600, 362, 700, 420]
}

const cam_keys = (run: Run, n: boolean): readonly CamKey[] => {
  const { T } = run
  const key = (t: number, cam: Cam, cut = false): CamKey => ({ t, cam, cut })
  const med = medium_cam(run, n)
  const push = push_cam(run, n)
  const hang: Cam = n ? [500, 280, 400, 580] : [520, 275, 800, 560]
  const final: Cam = n ? [final_card(n).x, 430, 380, 760] : [600, 318, 1200, 640]
  const fakeout = run.big ? [key(T.knees, med), key(T.wake, med), key(T.burst - 0.02, push)] : []
  return [
    key(0, wide_cam(n)),
    key(0.55, med),
    key(T.crack, med),
    key(T.atk, push),
    ...fakeout,
    key(T.burst, n ? [600, 300, 620, 640] : [620, 300, 1160, 640], true),
    key(T.hang, hang),
    key(T.reveal, hang),
    key(T.settle + 0.25, final),
  ]
}

export const cam_at = (run: Run, t: number, narrow: boolean): Cam => {
  const keys = cam_keys(run, narrow)
  const [first] = keys
  if (!first || t <= first.t) return first?.cam ?? wide_cam(narrow)
  const index = keys.findIndex((key) => t < key.t)
  const a = keys[index - 1]
  const b = keys[index]
  if (index < 0 || !a || !b) return keys[keys.length - 1]?.cam ?? wide_cam(narrow)
  if (b.cut) return a.cam
  const u = sm(seg(t, a.t, b.t))
  return [
    lerp(a.cam[0], b.cam[0], u),
    lerp(a.cam[1], b.cam[1], u),
    lerp(a.cam[2], b.cam[2], u),
    lerp(a.cam[3], b.cam[3], u),
  ]
}
