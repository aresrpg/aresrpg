// SPDX-License-Identifier: LicenseRef-AresRPG-Source-Available
// © 2026 Sceat — All rights reserved. See LICENSE.
export const LEADERBOARD_METRICS = ['xp', 'jobs', 'marketplace'] as const
/** A board counts one metric over the current UTC calendar month or since the start. */
export const LEADERBOARD_PERIODS = ['month', 'all'] as const
