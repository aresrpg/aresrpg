// SPDX-License-Identifier: LicenseRef-AresRPG-Source-Available
// © 2026 Sceat — All rights reserved. See LICENSE.
// The card pack stage as pure functions of time: every pose, light and camera key in world units.
// Time in, numbers out; the DOM writer in stage_render.ts only copies these values to styles.

import type { PackGrade, PackRank } from '../model.ts'

export type { PackGrade }
export type PackTier = PackRank
export type PackStageCard = Readonly<{
  grade: PackGrade
  /** already localized, shown on the nameplate */
  name: string
  /** already formatted, e.g. "VIT +20" */
  stats: string
  /** url of the mob portrait drawn between the scene and the near plane */
  mob_src: string
  /** already formatted floor text, e.g. "80k KARES" */
  floor: string
  /** 0.8, 1, 2, 5 or 20 */
  pay_multiple: number
}>
export type PackStageLabels = Readonly<{ grade: string; spell_caption: (level: number) => string }>
/** What the stage reads from its props at the moment it needs them. */
export type PackStageInput = Readonly<{ card: PackStageCard | null; labels: PackStageLabels; done: () => void }>

export const GROUND = 530
export const PX = 470
export const PACK_H = 400
export const CARD_W = 250
export const CARD_H = 349
export const HANG_Y = 262
export const YAJIN_SCALE = 0.6
/** The track's beat (104 bpm): after the burst everything lands on it. */
export const BEAT = 0.5769
/** Where the bass arrives inside pack_music.ogg; the cue starts that much before the burst. */
export const MUSIC_DROP = 3.3
export const VIOLET = '#a56bff'
export const NEUTRAL_GLOW = '#a8a59d'
export const NARROW_WIDTH = 620

export const PACK_GLOW: Readonly<Record<PackTier, string>> = { 1: '#f1e2b6', 2: '#ff9a3d', 3: '#ffd84a', 4: '#ff4b4b' }
export const GRADE_COLOR: Readonly<Record<PackGrade, string>> = {
  common: '#a8a59d',
  rare: '#68baf5',
  epic: '#c3b4f0',
  legendary: '#f5cf6e',
  secret: '#f4b987',
}

export const POSES = [
  'strain_a',
  'strain_b',
  'kneel',
  'knees',
  'wipe',
  'slam',
  'guard',
  'jab',
  'cross',
  'hop',
  'neutral',
  'brace',
  'cast',
  'palm',
  'dash',
  'summon',
] as const
export type Pose = (typeof POSES)[number]

export type MoveKey = 'brawl' | 'step' | 'trap' | 'clones'
/** The four ways he opens a pack. The spell names and levels are his real ones in the game data. */
export const MOVES: Readonly<
  Record<MoveKey, Readonly<{ name: string | null; level: number; crack: number; atk: number }>>
> = {
  brawl: { name: null, level: 0, crack: 1.6, atk: 3.5 },
  step: { name: 'SHADOWSTEP', level: 13, crack: 1.72, atk: 3.3 },
  trap: { name: 'LETHAL TRAP', level: 100, crack: 1.9, atk: 3.5 },
  clones: { name: 'CHAKRA IMPULSE', level: 80, crack: 2.3, atk: 3.7 },
}
export const MOVE_KEYS: readonly MoveKey[] = ['brawl', 'step', 'trap', 'clones']

/** Named times of one opening. The fake-out times exist only for a big card; otherwise NaN. */
export type Times = Readonly<{
  h1: number
  g1: number
  h2: number
  g2: number
  h3: number
  heave: number
  crack: number
  atk: number
  slip: number
  knees: number
  wipe: number
  wake: number
  burst: number
  rise: number
  hang: number
  reveal: number
  settle: number
  slam: number
  end: number
}>

export type Run = Readonly<{ move: MoveKey; big: boolean; common: boolean; T: Times }>
/** The pack's drawn size decides where his fists land. */
export type PackGeometry = Readonly<{ k: number; w: number; contact: number; left_edge: number }>

export const clamp = (v: number, a = 0, b = 1): number => Math.min(b, Math.max(a, v))
export const seg = (t: number, a: number, b: number): number => clamp((t - a) / (b - a))
export const sm = (u: number): number => u * u * (3 - 2 * u)
export const eo = (u: number): number => 1 - (1 - u) ** 3
export const ei = (u: number): number => u * u
export const lerp = (a: number, b: number, u: number): number => a + (b - a) * u
const beat = (t: number, d: number): boolean => Math.floor(t / d) % 2 === 1
/** The times of a loop `for (t = from; t < to; t += step)`. */
export const steps = (from: number, to: number, step: number): readonly number[] =>
  // the same float accumulation as the loop, so a time on the boundary falls on the same side
  from < to ? [from, ...steps(from + step, to, step)] : []

export const is_spell = (run: Run): boolean => run.move !== 'brawl'

export const pack_geometry = (natural_w: number, natural_h: number): PackGeometry => {
  const k = PACK_H / natural_h
  const w = natural_w * k
  return { k, w, contact: PX + w / 2 - 22, left_edge: PX - w / 2 + 22 }
}

export const build_times = (big: boolean, move: MoveKey): Times => {
  const { crack, atk } = MOVES[move]
  const fake = (offset: number): number => (big ? atk + offset : Number.NaN)
  const burst = big ? atk + 2.9 : atk
  const reveal = burst + (big ? 4 : 3) * BEAT
  const slam = reveal + BEAT
  return {
    h1: 0.55,
    g1: 0.8,
    h2: 1.05,
    g2: 1.3,
    h3: 1.6,
    heave: 2.05,
    crack,
    atk,
    slip: fake(0),
    knees: fake(0.55),
    wipe: fake(1.3),
    wake: fake(2.1),
    burst,
    rise: burst + 0.1,
    hang: burst + (big ? 1.2 : 1.0),
    reveal,
    settle: reveal + 0.4,
    slam,
    end: slam + 2 * BEAT + 1.2,
  }
}

// ── the shadow clones of Chakra Impulse strike on a fixed beat ──
export const CLONE_BEAT = 0.13
const CLONE_FROM = 0.95
/** [time, who]: who 0 strikes from the left, 1 jumps on top, 2 strikes from the right. */
export const clone_beats = (T: Times): readonly (readonly [number, number])[] =>
  steps(CLONE_FROM, T.crack - 0.3, CLONE_BEAT).map((tt, index) => [tt, index % 3] as const)

// ── what he does ──
export type Anchor = 'c' | 'l' | 'r'
export type Actor = Readonly<{ pose: Pose; x: number; anchor: Anchor; y: number; flip: boolean }>
const actor = (pose: Pose, x: number, anchor: Anchor = 'c', y = 0, flip = false): Actor => ({
  pose,
  x,
  anchor,
  y,
  flip,
})

export const yajin_idle = (now: number): Actor => {
  const k = Math.floor(now / 460) % 2 === 1
  return actor(k ? 'hop' : 'guard', 770, 'c', k ? -8 : 0)
}

const brawl_actor = (t: number, T: Times, c: number): Actor => {
  if (t < T.h1) {
    const k = beat(t, 0.14)
    return actor(k ? 'guard' : 'hop', 770 + 34 * eo(seg(t, 0, 0.4)), 'c', k ? 0 : -10)
  }
  if (t < T.g1) return actor('jab', c, 'l')
  if (t < T.h2) return actor('guard', 752)
  if (t < T.g2) return actor('jab', c - 6, 'l')
  if (t < T.h3) return actor('guard', 756)
  if (t < T.heave) return actor('cross', c - 12, 'l')
  const k = beat(t - T.heave, 0.16)
  return actor(k ? 'strain_b' : 'strain_a', c - 20 - 16 * seg(t, T.heave, T.atk) + (k ? 3 : 0), 'l')
}

/** Shadowstep: he is gone (null) between the cuts. */
const step_actor = (t: number, T: Times): Actor | null => {
  const timeline: readonly (readonly [number, Actor | null])[] = [
    [0.5, actor('cast', 770)],
    [0.72, null],
    [1.0, actor('dash', 262)],
    [1.2, null],
    [1.5, actor('dash', 690, 'c', 0, true)],
    [1.72, null],
    [2.05, actor('dash', 250)],
    [2.3, null],
    [T.atk - 0.4, actor('neutral', 830, 'c', 0, true)],
    [Number.POSITIVE_INFINITY, actor('cast', 830, 'c', 0, true)],
  ]
  return timeline.find(([until]) => t < until)?.[1] ?? null
}

const YAJIN_MOVE: Readonly<Record<MoveKey, (t: number, T: Times, c: number) => Actor | null>> = {
  brawl: brawl_actor,
  step: step_actor,
  trap: (t) => {
    if (t < 0.45) return actor('cast', 770)
    if (t < 1.45) return actor('palm', 760)
    return actor('summon', 800, 'c', beat(t, 0.12) ? -3 : 0)
  },
  clones: (t, T) => {
    if (t < 0.6) return actor('summon', 930)
    if (t < T.crack) return actor('cast', 930, 'c', beat(t, 0.26) ? -4 : 0)
    return actor('summon', 930, 'c', beat(t, 0.1) ? -3 : 0)
  },
}

/** The pack does not give: he drops, wipes his brow, and it wakes up behind him. */
const yajin_fakeout = (run: Run, t: number, c: number): Actor => {
  const { T } = run
  if (t < T.knees) return run.move === 'brawl' ? actor('kneel', c - 26, 'l') : actor('neutral', 810)
  if (t < T.wipe) return actor('knees', 800)
  if (t < T.wake) return actor('wipe', 800)
  return actor('brace', 862 + (Math.floor(t / 0.08) % 2) * 3, 'c', 0, true)
}

const VICTORY: readonly Pose[] = ['guard', 'jab', 'guard', 'jab', 'guard', 'cross', 'guard', 'hop']
const yajin_after = (run: Run, t: number): Actor => {
  const { T } = run
  if (t < T.hang + 0.2) {
    const u = eo(seg(t, T.burst, T.burst + 0.32))
    return actor('slam', lerp(800, 1122, u), 'c', -46 * Math.sin(Math.PI * u), true)
  }
  if (t < T.settle) return actor('neutral', 1010)
  const rt = t - T.settle
  if (run.common) return actor(rt < 1.1 ? 'knees' : 'wipe', 668)
  if (!run.big) {
    const k = Math.floor(rt / 0.42) % 2 === 1
    return actor(k ? 'hop' : 'guard', 668, 'c', k ? -8 : 0)
  }
  const pose = VICTORY[Math.floor(rt / 0.26) % VICTORY.length] ?? 'guard'
  return actor(pose, 668, 'c', pose === 'hop' ? -10 : 0)
}

export const yajin_at = (run: Run, t: number, geo: PackGeometry): Actor | null => {
  if (t < run.T.atk) return YAJIN_MOVE[run.move](t, run.T, geo.contact)
  if (run.big && t < run.T.burst) return yajin_fakeout(run, t, geo.contact)
  return yajin_after(run, t)
}

// ── what the pack suffers ──
export type PackSprite = 'intact' | 'cracked' | 'open'
export type PackPose = Readonly<{
  sprite: PackSprite
  sx: number
  sy: number
  rot: number
  x: number
  y: number
  op: number
}>
/** [time, amount, direction]: direction 0 is a blow from above. */
type Hit = readonly [number, number, number]

const add_hit = (m: PackPose, t: number, [t0, amt, dir]: Hit): PackPose => {
  const u = (t - t0) / 0.24
  if (u < 0 || u >= 1) return m
  const d = 1 - u
  if (dir === 0) return { ...m, sy: m.sy - 0.1 * amt * d, sx: m.sx + 0.07 * amt * d }
  return {
    ...m,
    sx: m.sx - 0.1 * amt * d,
    sy: m.sy + 0.07 * amt * d,
    rot: m.rot - 3.5 * amt * d * dir,
    x: m.x - 10 * amt * d * dir,
  }
}
const with_hits = (m: PackPose, t: number, hits: readonly Hit[]): PackPose =>
  hits.reduce((pose, hit) => add_hit(pose, t, hit), m)

const CLONE_DIRECTION = [-1, 0, 1] as const
const PACK_MOVE: Readonly<Record<MoveKey, (t: number, T: Times, m: PackPose) => PackPose>> = {
  brawl: (t, T, m0) => {
    const m = with_hits(m0, t, [
      [T.h1, 1, 1],
      [T.h2, 0.9, 1],
      [T.h3, 1.6, 1],
    ])
    if (t < T.heave) return m
    const p = seg(t, T.heave, T.atk)
    return { ...m, rot: -1.5 - 5.5 * p + Math.sin(t * 38) * 0.8, x: PX - 16 * p, sy: 1 + Math.sin(t * 31) * 0.014 }
  },
  step: (t, T, m0) => {
    const m = with_hits(m0, t, [
      [0.72, 1.2, 1],
      [1.2, 1.2, -1],
      [1.72, 1.8, 1],
    ])
    if (t < 2.3) return m
    const p = seg(t, 2.3, T.atk)
    return { ...m, rot: m.rot + Math.sin(t * 44) * 2 * p, sy: 1 + Math.sin(t * 36) * 0.025 * p }
  },
  trap: (t, T, m) => {
    const u = (t - 0.45) / 0.2
    const lifted = u >= 0 && u < 1 ? { ...m, y: -20 * Math.sin(Math.PI * u) } : m
    if (t < T.crack) return lifted
    const p = seg(t, T.crack, T.atk)
    return {
      ...lifted,
      sx: 0.86 - 0.06 * p + Math.sin(t * 40) * 0.012,
      sy: 1.08 + 0.06 * p,
      rot: Math.sin(t * 33) * 1.3,
    }
  },
  clones: (t, T, m0) => {
    const beats = clone_beats(T).map(([tt, who]): Hit => [tt, 0.5, CLONE_DIRECTION[who] ?? 0])
    const m = with_hits(m0, t, [...beats, [T.crack, 1.4, 0]])
    if (t < T.crack) return m
    return {
      ...m,
      sx: 0.9 + Math.sin(t * 40) * 0.014,
      sy: 1.06 + Math.sin(t * 31) * 0.014,
      rot: Math.sin(t * 35) * 1.6,
    }
  },
}

export const pack_idle = (now: number): PackPose => ({
  sprite: 'intact',
  sx: 1,
  sy: 1 + (Math.floor(now / 520) % 2) * 0.012,
  rot: 0,
  x: PX,
  y: 0,
  op: 1,
})

const pack_sprite = (t: number, T: Times): PackSprite => {
  if (t < T.crack) return 'intact'
  return t < T.burst ? 'cracked' : 'open'
}

/** jitter: two numbers in [0, 1) drawn once per frame for the waking pack's shudder. */
const pack_fakeout = (m: PackPose, t: number, T: Times, jitter: readonly [number, number]): PackPose => {
  if (t >= T.slip && t < T.wake) return { ...m, rot: -3, x: PX - 10 }
  if (t < T.wake || t >= T.burst) return m
  const p = seg(t, T.wake, T.burst)
  return {
    ...m,
    x: PX - 10 + (jitter[0] - 0.5) * 14 * p,
    rot: -3 + (jitter[1] - 0.5) * 7 * p,
    sy: 1 + 0.06 * p * Math.abs(Math.sin(t * 40)),
  }
}

const pack_burst = (m: PackPose, t: number, T: Times): PackPose => {
  const u = seg(t, T.burst, T.burst + 0.2)
  const landed = { ...m, sy: 1.18 - 0.18 * u, sx: 0.9 + 0.1 * u, rot: -2, x: PX - 8 }
  if (t <= T.hang + 0.1) return landed
  const f = ei(seg(t, T.hang + 0.1, T.hang + 0.7))
  return { ...landed, y: 460 * f, rot: -2 - 30 * f, op: 1 - f }
}

export const pack_at = (run: Run, t: number, jitter: readonly [number, number]): PackPose => {
  const { T } = run
  const base: PackPose = { sprite: pack_sprite(t, T), sx: 1, sy: 1, rot: 0, x: PX, y: 0, op: 1 }
  const attacked = t < T.atk ? PACK_MOVE[run.move](t, T, base) : base
  const faked = run.big ? pack_fakeout(attacked, t, T, jitter) : attacked
  return t >= T.burst ? pack_burst(faked, t, T) : faked
}
