// SPDX-License-Identifier: LicenseRef-AresRPG-Source-Available
// © 2026 Sceat — All rights reserved. See LICENSE.
// What a hero's run gained and paid since its plan started. The bot counts what only its receipts know
// (items, fights, fees) and keeps where the hero's experience started; the gain itself is derived here from
// the hero's row, so it cannot drift from the game.
import { job_level_from_xp, level_from_xp } from '@aresrpg/immutable'
import type { AgentStatus, CharacterRow } from '@aresrpg/protocol'

type Run = AgentStatus['runs'][number]
type Count = readonly [key: string, amount: number]
export type RunTotals = Readonly<{
  experience: bigint
  levels: Readonly<{ from: number; to: number }>
  jobs: readonly Readonly<{ job: string; gained: bigint; level: number }>[]
  items: readonly Count[]
  won: readonly Count[]
  lost: number
  /** Null while the bot has told no fee for this run. */
  fees_mist: bigint | null
}>

const gained = (now: string | undefined, start: string | undefined): bigint => {
  const gain = BigInt(now ?? 0) - BigInt(start ?? now ?? 0)
  return gain > 0n ? gain : 0n
}
const largest_first = (counts: Readonly<Record<string, number>> = {}): readonly Count[] =>
  Object.entries(counts).toSorted(([, left], [, right]) => right - left)

export const run_totals = (hero: Pick<CharacterRow, 'experience' | 'jobs'>, run: Run): RunTotals => {
  const { start } = run
  return {
    experience: gained(hero.experience, start?.experience),
    levels: {
      from: level_from_xp(Number(start?.experience ?? hero.experience)),
      to: level_from_xp(Number(hero.experience)),
    },
    jobs: Object.entries(hero.jobs)
      .map(([job, xp]) => ({
        job,
        gained: gained(xp, start ? (start.jobs[job] ?? '0') : xp),
        level: job_level_from_xp(Number(xp)),
      }))
      .filter((job) => job.gained > 0n)
      .toSorted((left, right) => Number(right.gained - left.gained)),
    items: largest_first(run.items),
    won: largest_first(run.won),
    lost: run.lost ?? 0,
    fees_mist: run.fees_mist === undefined ? null : BigInt(run.fees_mist),
  }
}
/** The zones a run fought in, each with its number of fights: `world:zx:zz` keys of one world. */
export const fought_zones = (run: Run | undefined, world: string): ReadonlyMap<string, number> =>
  new Map(
    Object.entries(run?.zones ?? {}).flatMap(([key, fights]) => {
      const [name, zx, zz] = key.split(':')
      return name === world ? [[`${zx}:${zz}`, fights] as const] : []
    })
  )
