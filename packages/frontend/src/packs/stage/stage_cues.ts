// SPDX-License-Identifier: LicenseRef-AresRPG-Source-Available
// © 2026 Sceat — All rights reserved. See LICENSE.
// The cue sheet of one opening: at each named time, its sounds, shake and one-shot drawings.
// Sounds are keys of the one audio registry; gains are the volumes of the approved mix.

import {
  BEAT,
  GROUND,
  HANG_Y,
  MUSIC_DROP,
  PACK_H,
  PX,
  clone_beats,
  is_spell,
  steps,
  type MoveKey,
  type PackGeometry,
  type PackGrade,
  type Run,
  type Times,
} from './stage_times.ts'

const SINGLE_SOUNDS = [
  'pack_shove',
  'pack_punch1',
  'pack_punch2',
  'pack_crack',
  'pack_thud',
  'pack_charge',
  'pack_slam',
  'pack_boom',
  'pack_bell',
  'pack_sparkle',
  'pack_flip',
  'pack_bones2',
  'pack_boulder_move',
  'pack_boulder_drop',
  'pack_skel0',
  'pack_skel1',
  'pack_music',
  'button_confirm',
  'glide_wind',
  'cast_charge_air',
  'cast_resolve',
  'crit',
  'knockback',
  'loot_open',
  'gather',
  'sale',
  'level_up',
  'job_level_up',
  'quest_completed',
  'power_up',
  'craft_completed',
  'debuff_sound',
  'spell_fx_pages',
  'spell_fx_explosion',
  'spell_fx_impact_lourd',
  'spell_fx_tchak',
  'spell_fx_coup_critique',
  'spell_fx_mage_incantations',
  'spell_fx_gonfle',
  'spell_fx_clang',
  'yajin_arise',
  'yajin_deathattack',
  'yajin_mutilation',
  'yajin_shadow_attack',
  'yajin_shadow_trap',
  'yajin_vanish',
] as const
export type SoundKey = (typeof SINGLE_SOUNDS)[number]

/** Sets of takes of one sound: a cue picks one at random, never the same take twice in a row. */
export const SOUND_SETS = {
  bone: 10,
  swish: 8,
  hit: 8,
  rock_break: 3,
  rock_fall: 4,
  wood_break: 3,
  fall: 3,
  misc: 3,
  scrape: 3,
  foot: 6,
} as const
export type SoundSet = keyof typeof SOUND_SETS
export const set_sound_key = (set: SoundSet, take: number): string => `pack_${set}${take}`

export const STAGE_SOUNDS: readonly string[] = [
  ...SINGLE_SOUNDS,
  ...Object.entries(SOUND_SETS).flatMap(([set, count]) =>
    Array.from({ length: count }, (_, take) => set_sound_key(set as SoundSet, take))
  ),
]

/** What a cue may do to the stage. `when` delays a sound; `dur` cuts it short. */
export type StageFx = Readonly<{
  sound: (key: SoundKey, gain: number, when?: number, dur?: number) => void
  one_of: (set: SoundSet, gain: number, when?: number, dur?: number) => void
  shake: (amount: number) => void
  shake_up: (amount: number) => void
  flipbook: (x: number, y: number, size: number, from: number, to: number, fps: number, violet?: boolean) => void
  puff: (x: number, y?: number, w?: number) => void
  arc: (x: number, y: number, w: number, rot: number, flip: boolean) => void
  scar: (y: number, rot: number) => void
  scars: (state: 'hot' | 'out') => void
  shards: () => void
  flash: () => void
  impact: () => void
  glow: (color: string) => void
  speed: (ms: number) => void
  callout: (shown: boolean) => void
  slam: (which: 'grade' | 'money') => void
  stamp_multiple: () => void
  coin_rain: (count: number) => void
  stage_class: (name: 'cine' | 'jackpot', on: boolean) => void
  later: (ms: number, run: () => void) => void
  finish: () => void
}>
export type Cue = Readonly<{ t: number; run: (fx: StageFx) => void }>
const at = (t: number, run: (fx: StageFx) => void): Cue => ({ t, run })

// ── phrases shared by the moves ──
const hum = (fx: StageFx, dur: number, gain: number): void => fx.sound('pack_charge', gain, 0, dur + 0.1)
const riser = (fx: StageFx, gain: number): void => fx.sound('cast_charge_air', gain)
const punch = (fx: StageFx, heavy = false): void => {
  fx.one_of('swish', 0.22)
  fx.sound(heavy ? 'pack_punch2' : 'pack_punch1', heavy ? 0.85 : 0.7, 0.03)
  fx.one_of('hit', heavy ? 0.9 : 0.6, 0.03)
  fx.one_of('misc', 0.35, 0.07)
}
const crack_open = (fx: StageFx): void => {
  fx.sound('pack_crack', 0.7, 0.04)
  fx.one_of('rock_break', 0.8, 0.05)
  fx.sound('spell_fx_impact_lourd', 0.45)
}
const cast_cue = (fx: StageFx, x: number): void => {
  fx.flipbook(x, GROUND - 130, 340, 0, 4, 12, true)
  fx.sound('cast_charge_air', 0.3)
  fx.sound('spell_fx_mage_incantations', 0.4, 0.1)
}
const dust_steps = (from: number, to: number, x: number): readonly Cue[] =>
  steps(from + 0.1, to - 0.1, 0.32).map((t) =>
    at(t, (fx) => {
      fx.flipbook(x + Math.random() * 40, GROUND - 16, 120, 5, 7, 9)
      fx.one_of('foot', 0.5)
    })
  )
const scrapes = (from: number, to: number): readonly Cue[] =>
  steps(from, to - 0.5, 0.85).map((t) =>
    at(t, (fx) => {
      fx.one_of('scrape', 0.16, 0, 0.9)
      fx.sound('pack_boulder_move', 0.2, 0.3)
    })
  )

// ── the cue sheet of each move ──
const brawl_cues = (T: Times, geo: PackGeometry): readonly Cue[] => {
  const c = geo.contact
  return [
    at(0, (fx) => {
      fx.sound('pack_shove', 0.45)
      fx.one_of('foot', 0.5)
    }),
    at(0.28, (fx) => fx.one_of('foot', 0.45)),
    at(T.h1, (fx) => {
      fx.flipbook(c - 6, GROUND - 190, 190, 0, 3, 14)
      fx.shake(0.35)
      punch(fx)
      fx.speed(110)
    }),
    at(T.h2, (fx) => {
      fx.flipbook(c - 10, GROUND - 205, 200, 0, 3, 14)
      fx.shake(0.4)
      punch(fx)
      fx.speed(110)
    }),
    at(T.h3, (fx) => {
      fx.flipbook(c - 16, GROUND - 200, 300, 0, 5, 14)
      fx.shake(0.75)
      fx.flash()
      punch(fx, true)
      crack_open(fx)
      fx.speed(220)
    }),
    at(T.heave, (fx) => hum(fx, T.atk - T.heave, 0.22)),
    ...scrapes(T.heave, T.atk),
    ...dust_steps(T.heave, T.atk, c + 250),
  ]
}

const shadow_cut = (t: number, y: number, rot: number, flip: boolean, heavy: boolean): Cue =>
  at(t, (fx) => {
    fx.arc(PX, y, heavy ? 700 : 540, rot, flip)
    fx.scar(y, rot)
    fx.shake(heavy ? 0.85 : 0.5)
    fx.speed(heavy ? 240 : 130)
    fx.one_of('swish', 0.34)
    fx.one_of('swish', 0.26, 0.05)
    fx.sound('yajin_shadow_attack', 0.6)
    fx.sound('spell_fx_clang', heavy ? 0.5 : 0.3, 0.04)
    fx.sound('spell_fx_tchak', 0.6, 0.03)
    if (heavy) {
      fx.flash()
      crack_open(fx)
    }
  })
const vanish = (t: number, x: number): Cue =>
  at(t, (fx) => {
    fx.puff(x)
    fx.sound('yajin_vanish', 0.42)
    fx.one_of('swish', 0.2)
  })

const step_cues = (T: Times, _geo: PackGeometry, big: boolean): readonly Cue[] => [
  at(0.05, (fx) => cast_cue(fx, 770)),
  vanish(0.5, 770),
  shadow_cut(0.72, GROUND - 235, -16, false, false),
  vanish(1.0, 262),
  shadow_cut(1.2, GROUND - 170, 14, true, false),
  vanish(1.5, 690),
  shadow_cut(1.72, GROUND - 205, -58, false, true),
  vanish(2.05, 250),
  at(2.3, (fx) => {
    fx.puff(830)
    fx.one_of('foot', 0.7)
    fx.one_of('bone', 0.4)
    riser(fx, 0.26)
  }),
  ...steps(2.5, T.atk - 0.45, 0.2).map((t) => at(t, (fx) => fx.one_of('misc', 0.22))),
  at(T.atk - 0.4, (fx) => {
    fx.scars('hot')
    fx.sound('spell_fx_pages', 0.6)
    fx.sound('spell_fx_tchak', 0.5, 0.1)
  }),
  at(T.atk - 0.06, (fx) => {
    fx.impact()
    fx.sound('yajin_deathattack', 0.65)
    fx.sound('spell_fx_coup_critique', 0.6)
    fx.sound('spell_fx_clang', 0.55)
  }),
  ...(big ? [at(T.slip + 0.35, (fx) => fx.scars('out'))] : []),
]

const trap_cues = (T: Times, _geo: PackGeometry, big: boolean): readonly Cue[] => [
  at(0.05, (fx) => cast_cue(fx, 770)),
  at(0.45, (fx) => {
    fx.shake(0.6)
    fx.flipbook(700, GROUND - 14, 150, 5, 7, 9)
    fx.flipbook(PX, GROUND - 20, 420, 0, 4, 12, true)
    fx.sound('pack_thud', 0.7)
    fx.sound('pack_boulder_drop', 0.5)
    fx.one_of('bone', 0.45)
    fx.sound('yajin_shadow_trap', 0.65, 0.04)
    fx.sound('spell_fx_mage_incantations', 0.45, 0.2)
  }),
  ...steps(0.75, 1.4, 0.22).map((t) => at(t, (fx) => fx.sound('spell_fx_tchak', 0.3))),
  at(1.45, (fx) => {
    fx.shake(0.35)
    fx.puff(PX - 200, GROUND - 40, 200)
    fx.puff(PX + 200, GROUND - 40, 200)
    fx.sound('yajin_arise', 0.6)
    fx.sound('pack_skel0', 0.35, 0, 1.6)
    fx.one_of('rock_break', 0.6)
    fx.one_of('rock_break', 0.6, 0.08)
  }),
  at(T.crack, (fx) => {
    fx.shake(0.85)
    fx.flash()
    fx.speed(220)
    crack_open(fx)
    fx.sound('yajin_mutilation', 0.6, 0.03)
    fx.sound('spell_fx_gonfle', 0.3)
    hum(fx, T.atk - T.crack, 0.2)
  }),
  ...steps(T.crack + 0.3, T.atk - 0.1, 0.3).map((t) =>
    at(t, (fx) => {
      fx.shake_up(0.25)
      fx.one_of('wood_break', 0.5)
      fx.one_of('misc', 0.3, 0.1)
    })
  ),
  at(T.atk, (fx) => {
    fx.puff(PX - 150, GROUND - 160, 280)
    fx.puff(PX + 150, GROUND - 160, 280)
    if (big) fx.sound('yajin_vanish', 0.5)
  }),
]

const clone_strike = (fx: StageFx, geo: PackGeometry, who: number): void => {
  const x = [geo.left_edge, PX, geo.contact][who] ?? PX
  fx.flipbook(x, who === 1 ? GROUND - PACK_H + 10 : GROUND - 200, 150, 0, 3, 16)
  fx.shake_up(0.22)
  if (who === 1) {
    fx.sound('pack_thud', 0.5)
    fx.one_of('foot', 0.6)
  } else {
    fx.one_of('hit', 0.6)
    fx.one_of('swish', 0.16)
  }
  fx.one_of('misc', 0.22, 0.04)
}

const clone_cues = (T: Times, geo: PackGeometry, big: boolean): readonly Cue[] => {
  const xs = [geo.left_edge - 90, PX, geo.contact + 90]
  return [
    at(0.05, (fx) => {
      cast_cue(fx, 930)
      fx.sound('yajin_arise', 0.6)
    }),
    at(0.6, (fx) => {
      xs.forEach((x, i) => {
        fx.puff(x, i === 1 ? GROUND - PACK_H - 60 : GROUND - 110, 240)
        fx.one_of('bone', 0.5, i * 0.05)
      })
      fx.sound('yajin_vanish', 0.5)
      fx.sound('pack_skel1', 0.35)
      fx.shake(0.3)
    }),
    ...clone_beats(T).map(([tt, who]) => at(tt, (fx) => clone_strike(fx, geo, who))),
    at(T.crack - 0.3, (fx) => fx.one_of('swish', 0.4)),
    at(T.crack, (fx) => {
      fx.flipbook(PX, GROUND - 210, 420, 0, 5, 14)
      fx.shake(0.9)
      fx.flash()
      fx.speed(240)
      punch(fx, true)
      punch(fx, true)
      crack_open(fx)
      hum(fx, T.atk - T.crack, 0.22)
    }),
    ...scrapes(T.crack + 0.1, T.atk),
    ...dust_steps(T.crack, T.atk, geo.contact + 240),
    at(T.atk, (fx) => {
      xs.forEach((x, i) => fx.puff(x + (i - 1) * -40, i === 1 ? GROUND - PACK_H - 40 : GROUND - 120, 280))
      if (big) fx.sound('yajin_vanish', 0.5)
    }),
  ]
}

const MOVE_CUES: Readonly<Record<MoveKey, (T: Times, geo: PackGeometry, big: boolean) => readonly Cue[]>> = {
  brawl: brawl_cues,
  step: step_cues,
  trap: trap_cues,
  clones: clone_cues,
}

/** The pack does not give: the scene holds its breath with him, then the pack wakes up. */
const fakeout_cues = (T: Times, color: string): readonly Cue[] => [
  at(T.slip, (fx) => {
    fx.sound('pack_thud', 0.6)
    fx.sound('pack_bones2', 0.5, 0.1)
    fx.shake(0.25)
    fx.callout(false)
  }),
  at(T.knees, (fx) => {
    fx.one_of('foot', 0.5)
    fx.sound('pack_boulder_drop', 0.25)
  }),
  at(T.wipe, (fx) => {
    fx.one_of('scrape', 0.08, 0, 0.5)
    fx.sound('debuff_sound', 0.14)
  }),
  at(T.wake, (fx) => {
    fx.glow(color)
    fx.flash()
    fx.shake(0.6)
    fx.speed((T.burst - T.wake) * 1000)
    crack_open(fx)
    fx.sound('knockback', 0.4)
    hum(fx, T.burst - T.wake, 0.26)
    riser(fx, 0.36)
  }),
  ...steps(T.wake + 0.15, T.burst - 0.05, 0.14).map((t) =>
    at(t, (fx) => {
      fx.one_of('misc', 0.3)
      fx.one_of('rock_fall', 0.3)
    })
  ),
]

/** What each grade sounds like when it lands: the game's own reward cues. */
const STINGER: Readonly<Record<PackGrade, (fx: StageFx) => void>> = {
  common: (fx) => {
    fx.sound('pack_boulder_drop', 0.5)
    fx.sound('debuff_sound', 0.16)
  },
  rare: (fx) => fx.sound('craft_completed', 0.55),
  epic: (fx) => {
    fx.sound('job_level_up', 0.6)
    fx.sound('pack_sparkle', 0.35, 0.1)
  },
  legendary: (fx) => {
    fx.sound('level_up', 0.7)
    fx.sound('cast_resolve', 0.45, 0.05)
  },
  secret: (fx) => {
    fx.sound('level_up', 0.7)
    fx.sound('quest_completed', 0.6, 0.45)
    fx.sound('power_up', 0.3, 0.2, 5)
  },
}

const slam_in = (fx: StageFx, which: 'grade' | 'money'): void => {
  fx.slam(which)
  fx.sound('pack_slam', 0.6)
  fx.sound('pack_boulder_drop', 0.3)
  fx.shake_up(0.45)
}

const burst_cue = (T: Times, big: boolean, color: string): Cue =>
  at(T.burst, (fx) => {
    fx.glow(color)
    fx.flash()
    fx.shake(1)
    fx.shards()
    fx.scars('out')
    fx.callout(false)
    fx.flipbook(PX, GROUND - PACK_H + 20, 560, 0, 7, 11)
    if (big) fx.later(110, () => fx.flipbook(PX + 30, GROUND - PACK_H - 30, 700, 0, 7, 11))
    fx.sound('spell_fx_explosion', 0.7)
    fx.sound('pack_boom', 0.75)
    fx.sound('knockback', 0.5, 0.02)
    fx.one_of('rock_break', 0.8)
    fx.sound('pack_sparkle', 0.4, 0.06)
    fx.sound('loot_open', 0.5, 0.08)
    ;[0.18, 0.36, 0.58, 0.85].forEach((when, i) => fx.one_of('rock_fall', 0.42 - i * 0.07, when))
    fx.one_of('swish', 0.4, 0.02)
  })

const reveal_cue = (T: Times, big: boolean): Cue =>
  at(T.reveal, (fx) => {
    fx.flash()
    fx.shake(big ? 0.9 : 0.5)
    fx.flipbook(PX - 8, HANG_Y, big ? 760 : 560, 1, 7, 11)
    fx.sound('pack_flip', 0.55)
    fx.sound('crit', big ? 0.6 : 0.35)
    fx.sound('pack_bell', big ? 0.6 : 0.35, 0.08)
    if (!big) return
    fx.sound('pack_bell', 0.45, 0.4)
    fx.sound('spell_fx_coup_critique', 0.5)
    fx.stage_class('jackpot', true)
  })

export type CueCard = Readonly<{ grade: PackGrade; color: string; pay_multiple: number }>

const landing_cues = (run: Run, card: CueCard): readonly Cue[] => {
  const { T, big } = run
  const coins = big ? 54 : 16
  return [
    burst_cue(T, big, card.color),
    at(T.rise, (fx) => {
      fx.sound('pack_flip', 0.45)
      fx.sound('spell_fx_pages', 0.6)
    }),
    ...[0.2, 0.42, 0.64].map((w) => at(T.rise + w, (fx) => fx.one_of('swish', 0.18))),
    at(T.burst + 0.32, (fx) => {
      fx.flipbook(1150, GROUND - 170, 200, 0, 3, 14)
      fx.shake_up(0.4)
      fx.sound('pack_thud', 0.6)
      fx.one_of('fall', 0.6)
      fx.sound('pack_bones2', 0.6, 0.06)
    }),
    at(T.hang, (fx) => {
      riser(fx, big ? 0.4 : 0.26)
      if (big) fx.sound('spell_fx_mage_incantations', 0.35)
    }),
    reveal_cue(T, big),
    at(T.settle, (fx) => fx.stage_class('cine', false)),
    at(T.slam, (fx) => {
      slam_in(fx, 'grade')
      STINGER[card.grade](fx)
    }),
    at(T.slam + BEAT, (fx) => {
      slam_in(fx, 'money')
      fx.sound('gather', 0.5, 0.9)
      if (card.pay_multiple > 1) fx.stamp_multiple()
    }),
    at(T.slam + 2 * BEAT, (fx) => {
      if (card.pay_multiple <= 1) return
      fx.coin_rain(coins)
      Array.from({ length: Math.ceil(Math.min(9, coins / 4)) }, (_, i) => 0.15 + i * 0.16).forEach((when) =>
        fx.sound('gather', 0.3, when)
      )
      fx.sound('sale', 0.6)
    }),
    at(T.end, (fx) => fx.finish()),
  ]
}

/** Every cue of one opening, in time order. */
export const build_cues = (run: Run, geo: PackGeometry, card: CueCard): readonly Cue[] => {
  const { T } = run
  const cues = [
    at(0, (fx) => {
      fx.stage_class('cine', true)
      fx.sound('button_confirm', 0.4)
      fx.sound('glide_wind', 0.07)
    }),
    // the bed starts so that its bass arrives on the frame the pack bursts
    at(Math.max(0, T.burst - MUSIC_DROP), (fx) => fx.sound('pack_music', 0.4)),
    at(0.1, (fx) => {
      fx.callout(true)
      if (is_spell(run)) fx.sound('spell_fx_pages', 0.4)
    }),
    ...MOVE_CUES[run.move](T, geo, run.big),
    ...(run.big ? fakeout_cues(T, card.color) : []),
    ...landing_cues(run, card),
  ]
  return [...cues].sort((a, b) => a.t - b.t)
}
