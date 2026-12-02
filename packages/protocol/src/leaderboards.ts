// SPDX-License-Identifier: LicenseRef-AresRPG-Source-Available
// © 2026 Sceat — All rights reserved. See LICENSE.

import { LEADERBOARD_METRICS, LEADERBOARD_PERIODS } from '@aresrpg/immutable/leaderboards'
export { LEADERBOARD_METRICS, LEADERBOARD_PERIODS } from '@aresrpg/immutable/leaderboards'
export const LEADERBOARD_LIMIT = 100
export type LeaderboardMetric = (typeof LEADERBOARD_METRICS)[number]
export type LeaderboardPeriod = (typeof LEADERBOARD_PERIODS)[number]
export type Leaderboard = Readonly<{ metric: LeaderboardMetric; period: LeaderboardPeriod }>
export type LeaderboardObservation = Readonly<Leaderboard & { id: number }>
export type LeaderboardEntry = Readonly<{
  address: string
  name: string | null
  rank: number
  score: string
  characters: readonly Readonly<{ name: string; classe: string; level: number }>[]
  character_count: number
  jobs: readonly Readonly<{ job: string; level: number }>[]
}>
export type LeaderboardSnapshot = Readonly<{
  observation: LeaderboardObservation
  reset_at_ms: number
  timestamp_ms: number
  checkpoint: number
  entries: readonly LeaderboardEntry[]
  self: LeaderboardEntry | null
}>

const nonnegative_integer = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 0

export const parse_leaderboard_observation = (value: unknown): LeaderboardObservation | null => {
  if (value === null) return null
  if (!value || typeof value !== 'object') throw new Error('invalid leaderboard observation')
  if (Object.keys(value).some((key) => !['metric', 'period', 'id'].includes(key)))
    throw new Error('invalid leaderboard observation')
  const { metric, period, id } = value as Record<string, unknown>
  if (!LEADERBOARD_METRICS.includes(metric as LeaderboardMetric)) throw new Error('invalid leaderboard metric')
  if (!LEADERBOARD_PERIODS.includes(period as LeaderboardPeriod)) throw new Error('invalid leaderboard period')
  if (!nonnegative_integer(id)) throw new Error('invalid leaderboard request id')
  return { metric: metric as LeaderboardMetric, period: period as LeaderboardPeriod, id: id as number }
}
