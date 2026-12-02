// SPDX-License-Identifier: LicenseRef-AresRPG-Source-Available
// © 2026 Sceat — All rights reserved. See LICENSE.
// The newest openings of some loot boxes, from the indexer's retained zset of each box template.

import { BOX_OPENINGS_ROWS, type BoxOpeningRow } from '@aresrpg/protocol'

import type { GraphBus } from '../pubsub_bus.ts'

const parse_opening = (member: string): BoxOpeningRow => {
  const separator = member.indexOf('|')
  const row = JSON.parse(member.slice(separator + 1)) as Record<string, unknown>
  if (
    separator < 0 ||
    typeof row.box_template !== 'string' ||
    typeof row.rolled_template !== 'string' ||
    typeof row.opener !== 'string' ||
    typeof row.amount !== 'number' ||
    typeof row.ts_ms !== 'number'
  )
    throw new Error('box opening member has an invalid shape')
  return {
    id: member.slice(0, separator),
    box_template: row.box_template,
    rolled_template: row.rolled_template,
    amount: row.amount,
    opener: row.opener,
    ts_ms: row.ts_ms,
  }
}

/** A checkpoint, a transaction and an event number: the order the chain gave the openings. */
const coordinate = ({ id }: BoxOpeningRow): readonly number[] => id.split(':').map(Number)
const newest_first = (left: BoxOpeningRow, right: BoxOpeningRow): number => {
  const [a, b] = [coordinate(left), coordinate(right)]
  const at = a.findIndex((part, index) => part !== b[index])
  return at < 0 ? 0 : b[at]! - a[at]!
}

export const get_box_openings = async (
  bus: Pick<GraphBus, 'box_openings'>,
  boxes: readonly string[]
): Promise<readonly BoxOpeningRow[]> =>
  (await Promise.all(boxes.map(bus.box_openings)))
    .flat()
    .map(parse_opening)
    .toSorted(newest_first)
    .slice(0, BOX_OPENINGS_ROWS)
