// SPDX-License-Identifier: LicenseRef-AresRPG-Source-Available
// © 2026 Sceat — All rights reserved. See LICENSE.
// The shown hero's totals since its plan started: experience, items, fights and fees. Four columns, each one
// number and the rows it is made of. It only shows. It is loaded on demand: it names monsters from the
// monster table, which the site's pages do not load.
import type { ReactNode } from 'react'
import type { AgentStatus, CharacterRow } from '@aresrpg/protocol'

import mobs from '../../../../seed/content/mobs.json'
import { item_icon, mob_icon } from '../content/assets.ts'
import { titleize } from '../content/titles.ts'
import { copy_text, type AppCopy } from '../i18n/copy.ts'
import { useNumbers } from '../i18n/useNumbers.ts'

import { agent_text, item_name } from './activity_text.ts'
import { run_totals } from './totals.ts'

const MOB_NAMES: Readonly<Record<string, string>> = Object.fromEntries(
  mobs.map(({ mob_type, name }) => [mob_type, name])
)
/** The bot's key for a fight won against players only (`PLAYERS`, `packages/bot/src/behavior_tally.ts`). */
const PLAYERS = 'players'

type Row = Readonly<{ key: string; name: string; value: string; icon?: string | null; tone?: string }>
const Rows = ({ rows, none }: Readonly<{ rows: readonly Row[]; none: string }>) => (
  <ul className="m-0 grid list-none gap-2.5 p-0">
    {rows.length === 0 && <li className="text-muted">{none}</li>}
    {rows.map(({ key, name, value, icon, tone = 'text-text' }) => (
      <li key={key} className="flex min-w-0 items-center gap-2.5">
        {icon && <img src={icon} alt="" className="size-5 shrink-0 object-contain [image-rendering:pixelated]" />}
        <span className="min-w-0 truncate text-soft">{name}</span>
        <span className="agent-leader" aria-hidden="true" />
        <span className={`shrink-0 font-semibold tabular-nums ${tone}`}>{value}</span>
      </li>
    ))}
  </ul>
)
const Total = ({
  title,
  lead,
  tone = 'text-text',
  children,
}: Readonly<{ title: string; lead: ReactNode; tone?: string; children: ReactNode }>) => (
  <div className="agent-total">
    <h3 className="m-0 text-[11px] leading-tight font-medium tracking-[0.1em] text-muted uppercase">{title}</h3>
    <p className={`m-0 text-[28px] leading-none font-bold tracking-tight tabular-nums ${tone}`}>{lead}</p>
    {children}
  </div>
)

const AgentTotals = ({
  copy,
  hero,
  run,
}: Readonly<{ copy: AppCopy; hero: CharacterRow; run: AgentStatus['runs'][number] }>) => {
  const numbers = useNumbers()
  const totals = run_totals(hero, run)
  const none = agent_text(copy, 'totals_none')
  const job_name = copy_text(copy.leaderboard_page)
  const won = totals.won.reduce((sum, [, fights]) => sum + fights, 0)
  const items = totals.items.reduce((sum, [, amount]) => sum + amount, 0)
  const levels_gained = totals.levels.to - totals.levels.from
  return (
    <section className="agent-totals" aria-label={agent_text(copy, 'totals_since')}>
      <Total
        title={agent_text(copy, 'totals_experience')}
        lead={`+${numbers.number(totals.experience)}`}
        tone="text-hue-gold"
      >
        <Rows
          none={none}
          rows={[
            {
              key: 'level',
              name: agent_text(copy, 'hero_level', { level: String(totals.levels.to) }),
              value: `+${numbers.number(levels_gained)}`,
              tone: 'text-hue-gold',
            },
            ...totals.jobs.map(({ job, gained, level }) => ({
              key: job,
              name: `${job_name(`job_${job}`) || titleize(job.toLowerCase())} · ${level}`,
              value: `+${numbers.number(gained)}`,
              tone: 'text-hue-gold',
            })),
          ]}
        />
      </Total>
      <Total title={agent_text(copy, 'totals_items')} lead={numbers.number(items)}>
        <Rows
          none={none}
          rows={totals.items.map(([item_type, amount]) => ({
            key: item_type,
            name: item_name(item_type),
            value: `+${numbers.number(amount)}`,
            icon: item_icon(item_type),
          }))}
        />
      </Total>
      <Total title={agent_text(copy, 'totals_fights')} lead={numbers.number(won)}>
        <Rows
          none={none}
          rows={[
            ...totals.won.map(([mob_type, fights]) => ({
              key: mob_type,
              name:
                mob_type === PLAYERS ? agent_text(copy, 'totals_players') : (MOB_NAMES[mob_type] ?? titleize(mob_type)),
              value: numbers.number(fights),
              icon: mob_type === PLAYERS ? null : mob_icon(mob_type),
            })),
            ...(totals.lost > 0
              ? [
                  {
                    key: 'lost',
                    name: agent_text(copy, 'totals_lost'),
                    value: numbers.number(totals.lost),
                    tone: 'text-danger',
                  },
                ]
              : []),
          ]}
        />
      </Total>
      <Total
        title={agent_text(copy, 'totals_fees')}
        lead={`${numbers.sui(totals.fees_mist ?? 0n, 4)} SUI`}
        tone="text-sui"
      >
        <p className="m-0 text-muted">{agent_text(copy, 'totals_since')}</p>
      </Total>
    </section>
  )
}
export default AgentTotals
