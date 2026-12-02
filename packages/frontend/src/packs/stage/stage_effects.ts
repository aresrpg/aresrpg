// SPDX-License-Identifier: LicenseRef-AresRPG-Source-Available
// © 2026 Sceat — All rights reserved. See LICENSE.
// What a cue does to the mounted stage: sounds through the audio registry, one-shot drawings, classes.
// Every node, timer and sound started here belongs to one mounted stage and ends with its dispose.

import { play_audio, stop_audio } from '../../game/audio/audio_registry.ts'

import { pack_image, type StageImages } from './stage_assets.ts'
import { SOUND_SETS, set_sound_key, type Cue, type SoundSet, type StageFx } from './stage_cues.ts'
import {
  GROUND,
  MOVES,
  PACK_H,
  PX,
  type PackGeometry,
  type PackStageInput,
  type PackTier,
  type Run,
} from './stage_times.ts'

export type StageNodes = Readonly<{
  root: HTMLElement
  far: HTMLElement
  mid: HTMLElement
  near: HTMLElement
  world: HTMLElement
  dim: HTMLElement
  packglow: HTMLElement
  lpool: HTMLElement
  rays: HTMLElement
  motes: HTMLElement
  sunburst: HTMLElement
  cones: readonly HTMLElement[]
  blob_pack: HTMLElement
  blob_yajin: HTMLElement
  actors_back: HTMLElement
  actors_front: HTMLElement
  pack: HTMLImageElement
  yajin: HTMLImageElement
  cardwrap: HTMLElement
  sil: HTMLElement
  cardhost: HTMLElement
  fxlayer: HTMLElement
  spell: HTMLElement
  spell_caption: HTMLElement
  spell_name: HTMLElement
  speed: HTMLElement
  coins: HTMLElement
  bigmult: HTMLElement
  slam_grade: HTMLElement
  slam_money: HTMLElement
}>

const node = <T extends HTMLElement = HTMLElement>(root: Readonly<HTMLElement>, name: string): T => {
  const found = root.querySelector<T>(`[data-node="${name}"]`)
  if (!found) throw new Error(`Pack stage node ${name} is missing.`)
  return found
}

export const collect_nodes = (root: Readonly<HTMLElement>): StageNodes => ({
  root,
  far: node(root, 'far'),
  mid: node(root, 'mid'),
  near: node(root, 'near'),
  world: node(root, 'world'),
  dim: node(root, 'dim'),
  packglow: node(root, 'packglow'),
  lpool: node(root, 'lpool'),
  rays: node(root, 'rays'),
  motes: node(root, 'motes'),
  sunburst: node(root, 'sunburst'),
  cones: [...root.querySelectorAll<HTMLElement>('[data-node="cone"]')],
  blob_pack: node(root, 'blob_pack'),
  blob_yajin: node(root, 'blob_yajin'),
  actors_back: node(root, 'actors_back'),
  actors_front: node(root, 'actors_front'),
  pack: node<HTMLImageElement>(root, 'pack'),
  yajin: node<HTMLImageElement>(root, 'yajin'),
  cardwrap: node(root, 'cardwrap'),
  sil: node(root, 'sil'),
  cardhost: node(root, 'cardhost'),
  fxlayer: node(root, 'fxlayer'),
  spell: node(root, 'spell'),
  spell_caption: node(root, 'spell_caption'),
  spell_name: node(root, 'spell_name'),
  speed: node(root, 'speed'),
  coins: node(root, 'coins'),
  bigmult: node(root, 'bigmult'),
  slam_grade: node(root, 'slam_grade'),
  slam_money: node(root, 'slam_money'),
})

/** The mutable machinery of one mounted stage: its clock, its cue cursor and its frame state. */
export type StageRuntime = {
  alive: boolean
  wanted: boolean
  frame: number
  images: StageImages | null
  geo: PackGeometry
  run: Run | null
  t0: number
  cues: readonly Cue[]
  next: number
  shake: number
  scars: readonly HTMLElement[]
  pose_was: string | null
  rattle_at: number
  width: number
  height: number
  finished: boolean
}

export type StageContext = Readonly<{
  nodes: StageNodes
  runtime: StageRuntime
  tier: PackTier
  reduced: boolean
  read: () => PackStageInput
}>

export type MountedFx = StageFx & Readonly<{ dispose: () => void }>

/** A take of a set, never the previous one. */
const pick_take = (count: number, previous: number | undefined): number => {
  if (previous === undefined) return Math.floor(Math.random() * count)
  const take = Math.floor(Math.random() * (count - 1))
  return take >= previous ? take + 1 : take
}

/* eslint-disable functional/immutable-data, functional/prefer-immutable-types, no-param-reassign -- one-shot drawings, timers and frame state are this mounted stage's own DOM effects at its lifecycle edge */

/** Restarts a CSS animation carried by a class. */
const replay = (el: HTMLElement, cls: string): void => {
  el.classList.remove(cls)
  void el.offsetWidth
  el.classList.add(cls)
}

const create_sounds = (
  reduced: boolean,
  later: (ms: number, run: () => void) => void
): Pick<StageFx, 'sound' | 'one_of'> & Readonly<{ stop_all: () => void }> => {
  const played = new Set<string>()
  const last_take = new Map<SoundSet, number>()
  const play = (key: string, gain: number, when = 0, dur = 0): void => {
    if (reduced) return
    const start = (): void => {
      played.add(key)
      play_audio(key, gain)
    }
    if (when > 0) later(when * 1000, start)
    else start()
    if (dur > 0) later((when + dur) * 1000, () => stop_audio(key))
  }
  return {
    sound: play,
    one_of: (set, gain, when, dur) => {
      const take = pick_take(SOUND_SETS[set], last_take.get(set))
      last_take.set(set, take)
      play(set_sound_key(set, take), gain, when, dur)
    },
    stop_all: () => played.forEach(stop_audio),
  }
}

const create_drawings = (
  context: StageContext,
  later: (ms: number, run: () => void) => void
): Pick<StageFx, 'flipbook' | 'puff' | 'arc' | 'scar' | 'scars' | 'shards' | 'coin_rain'> => {
  const { nodes, runtime, reduced } = context
  const stamp = (key: string, x: number, y: number, w: number, cls: string, vars: Readonly<Record<string, string>>) => {
    const img = runtime.images?.get(`f_${key}`)
    if (!img || reduced) return
    const d = document.createElement('img')
    d.src = img.src
    d.alt = ''
    d.className = `ps-tfx ${cls}`
    d.style.cssText = `left:${x}px;top:${y}px;width:${w}px`
    Object.entries(vars).forEach(([name, value]) => d.style.setProperty(name, value))
    nodes.fxlayer.appendChild(d)
    d.addEventListener('animationend', () => d.remove())
  }
  return {
    flipbook: (x, y, size, from, to, fps, violet = false) => {
      if (reduced) return
      const d = document.createElement('div')
      d.className = violet ? 'ps-fxs ps-violet' : 'ps-fxs'
      d.style.cssText = `left:${x - size / 2}px;top:${y - size / 2}px;width:${size}px;height:${size}px`
      nodes.fxlayer.appendChild(d)
      const frame = (f: number): void => {
        if (f > to) return d.remove()
        d.style.backgroundPositionX = `${(f / 7) * 100}%`
        later(1000 / fps, () => frame(f + 1))
      }
      frame(from)
    },
    puff: (x, y = GROUND - 120, w = 250) =>
      stamp('smoke', x, y, w, 'ps-puff', { '--r': `${Math.round(Math.random() * 40 - 20)}deg` }),
    arc: (x, y, w, rot, flip) => stamp('slash', x, y, w, 'ps-arc', { '--r': `${rot}deg`, '--f': flip ? '-1' : '1' }),
    scar: (y, rot) => {
      if (reduced) return
      const d = document.createElement('div')
      d.className = 'ps-scar'
      d.style.transform = `translate(${PX}px,${y}px) rotate(${rot}deg)`
      nodes.fxlayer.appendChild(d)
      runtime.scars = [...runtime.scars, d]
    },
    scars: (state) => {
      runtime.scars.forEach((d) => {
        d.className = `ps-scar ps-${state}`
      })
      if (state === 'out') runtime.scars = []
    },
    shards: () => {
      const { images, geo } = runtime
      if (reduced || !images) return
      ;([1, 2, 3] as const).forEach((i) => {
        const img = pack_image(images, context.tier, `s${i}`)
        if (!img) return
        const d = document.createElement('img')
        d.className = 'ps-shard'
        d.src = img.src
        d.alt = ''
        d.style.width = `${img.naturalWidth * geo.k}px`
        d.style.setProperty('--x0', `${PX - geo.w / 2 + (i - 1) * geo.w * 0.32}px`)
        d.style.setProperty('--y0', `${GROUND - PACK_H}px`)
        d.style.setProperty('--dx', `${(i - 2) * 230 + (Math.random() - 0.5) * 80}px`)
        d.style.setProperty('--up', `${170 + Math.random() * 90}px`)
        d.style.setProperty('--r', `${(i - 2) * 240 + 90}deg`)
        nodes.fxlayer.appendChild(d)
        later(1100, () => d.remove())
      })
    },
    coin_rain: (count) => {
      if (reduced) return
      Array.from({ length: count }).forEach(() => {
        const d = document.createElement('i')
        d.style.cssText = `left:${Math.random() * 100}%;animation-delay:${(Math.random() * 1.3).toFixed(2)}s;animation-duration:${(1 + Math.random() * 0.8).toFixed(2)}s;--s:${(0.7 + Math.random() * 0.7).toFixed(2)}`
        nodes.coins.appendChild(d)
        d.addEventListener('animationend', () => d.remove())
      })
    },
  }
}

export const create_stage_fx = (context: StageContext): MountedFx => {
  const { nodes, runtime, reduced } = context
  const timers = new Set<ReturnType<typeof setTimeout>>()
  const later = (ms: number, run: () => void): void => {
    const id = setTimeout(() => {
      timers.delete(id)
      run()
    }, ms)
    timers.add(id)
  }
  const sounds = create_sounds(reduced, later)
  return {
    ...sounds,
    ...create_drawings(context, later),
    shake: (amount) => {
      runtime.shake = amount
    },
    shake_up: (amount) => {
      runtime.shake = Math.max(runtime.shake, amount)
    },
    flash: () => replay(nodes.root, 'ps-flashing'),
    impact: () => {
      if (reduced) return
      nodes.root.classList.add('ps-impact')
      later(170, () => nodes.root.classList.remove('ps-impact'))
    },
    glow: (color) => nodes.root.style.setProperty('--gc', color),
    speed: (ms) => {
      nodes.speed.style.opacity = '1'
      later(ms, () => {
        nodes.speed.style.opacity = '0'
      })
    },
    callout: (shown) => {
      nodes.spell.classList.remove('ps-on')
      const move = runtime.run ? MOVES[runtime.run.move] : null
      if (!shown || !move?.name) return
      nodes.spell_caption.textContent = context.read().labels.spell_caption(move.level)
      nodes.spell_name.textContent = move.name
      replay(nodes.spell, 'ps-on')
    },
    slam: (which) => (which === 'grade' ? nodes.slam_grade : nodes.slam_money).classList.add('ps-on'),
    stamp_multiple: () => replay(nodes.bigmult, 'ps-on'),
    stage_class: (name, on) => nodes.root.classList.toggle(`ps-${name}`, on),
    later,
    finish: () => {
      if (runtime.finished) return
      runtime.finished = true
      context.read().done()
    },
    dispose: () => {
      timers.forEach(clearTimeout)
      timers.clear()
      sounds.stop_all()
    },
  }
}

/* eslint-enable functional/immutable-data, functional/prefer-immutable-types, no-param-reassign */
