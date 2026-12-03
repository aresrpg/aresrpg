// SPDX-License-Identifier: LicenseRef-AresRPG-Source-Available
// © 2026 Sceat — All rights reserved. See LICENSE.
// The admin's card packs tab: the house as it stands, and the pot's two moves. The treasury deposits and
// withdraws here; the house and its prices are set by the operator, never from this page.
import type { AdminPacksOverview, AdminPackTotals } from '@aresrpg/protocol'
import type { PackHouse } from '@aresrpg/sdk/kares'
import { useState } from 'react'

import { item_detail_icon } from '../content/item_detail_assets.ts'
import { env } from '../env.ts'
import { useNumbers } from '../i18n/useNumbers.ts'
import { parse_amount } from '../kares/model.ts'
import { useFinance } from '../kares/useFinance.ts'
import { house_pinned, PACK_GRADES, PACK_TIERS, price_of } from '../packs/model.ts'
import { useAppStore } from '../store.ts'
import { sui_session } from '../wallet/external_session.ts'

import { PANEL, Stat, text } from './admin_parts.tsx'

type Copy = Readonly<Record<string, string>>
type Price = (value: bigint) => string
const KEY = 'h-10 shrink-0 border border-gold/40 bg-gold/8 px-4 text-[12px] font-semibold text-gold disabled:opacity-30'
const HEAD = 'flex flex-wrap items-baseline gap-x-3 gap-y-1 border-b border-border px-4 py-3'
const TITLE = 'text-[15px] font-semibold text-soft'
const HINT = 'text-[12px] text-faint'
const FIGURE = 'font-mono text-[13px] text-text tabular-nums'
const share = (bps: number): string => `${(bps / 100).toString()}%`

const Note = ({ children }: Readonly<{ children: string }>) => (
  <section className={`${PANEL} max-w-[640px] p-4`}>
    <p className="text-[13px] text-muted">{children}</p>
  </section>
)

/** What a player pays for one pack of each tier. */
const PackPrices = ({ copy, price, house }: Readonly<{ copy: Copy; price: Price; house: PackHouse }>) => (
  <section className={PANEL}>
    <header className={HEAD}>
      <h2 className={TITLE}>{text(copy, 'packs_packs', 'Pack prices')}</h2>
      <p className={HINT}>{text(copy, 'packs_packs_hint', 'What a player pays for one pack.')}</p>
    </header>
    {PACK_TIERS.map(({ item_type, label }) => {
      const cost = price_of(house.packs, item_type)
      return (
        <div
          key={item_type}
          className="grid h-13 grid-cols-[28px_minmax(0,1fr)_auto] items-center gap-3 border-t border-hair px-4 first-of-type:border-t-0"
        >
          <img alt="" className="h-8.5 w-5 object-cover" src={item_detail_icon(item_type) ?? undefined} />
          <b className="font-bold text-soft">{label}</b>
          <span className={FIGURE}>{cost === null ? text(copy, 'packs_unset', 'not set') : price(cost)}</span>
        </div>
      )
    })}
  </section>
)

/** What the house pays to buy each card back, with that price in packs. */
const CardPrices = ({ copy, price, house }: Readonly<{ copy: Copy; price: Price; house: PackHouse }>) => (
  <section className={`${PANEL} min-w-0 overflow-x-auto`}>
    <header className={HEAD}>
      <h2 className={TITLE}>{text(copy, 'packs_cards', 'Card prices')}</h2>
      <p className={HINT}>
        {text(
          copy,
          'packs_cards_hint',
          'What the house pays to buy a card back. The small figure is the price in packs.'
        )}
      </p>
    </header>
    <table className="w-full border-collapse">
      <thead>
        <tr>
          <th className="px-4 pt-2.5 pb-2 text-left font-mono text-[11px] tracking-[0.08em] text-faint uppercase">
            {text(copy, 'packs_tier', 'Pack')}
          </th>
          {PACK_GRADES.map((grade) => (
            <th
              key={grade}
              className="px-3 pt-2.5 pb-2 text-right font-mono text-[11px] tracking-[0.08em] text-faint uppercase"
            >
              {grade}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {PACK_TIERS.map((tier) => {
          const cost = price_of(house.packs, tier.item_type)
          return (
            <tr key={tier.item_type} className="border-t border-hair">
              <td className="px-4 py-2.5 font-bold whitespace-nowrap text-soft">{tier.label}</td>
              {tier.cards.map((card) => {
                const back = price_of(house.cards, card.item_type)
                const multiple = back !== null && cost ? Number((back * 100n) / cost) / 100 : null
                return (
                  <td key={card.item_type} className={`px-3 py-2.5 text-right whitespace-nowrap ${FIGURE}`}>
                    {back === null ? '—' : price(back)}
                    {multiple !== null && <small className="ml-1.5 text-[10.5px] text-faint">{multiple}×</small>}
                  </td>
                )
              })}
            </tr>
          )
        })}
      </tbody>
    </table>
  </section>
)

const WINDOWS = [
  ['last_24h', 'packs_24h', '24 hours'],
  ['last_30d', 'packs_30d', '30 days'],
  ['all_time', 'packs_all_time', 'All time'],
] as const
const CELL = `px-3 py-2.5 text-right whitespace-nowrap ${FIGURE}`
/** What the pot kept: its share of the purchases, less what it paid for the cards sold back. */
const pot_result = ({ pot_in_kares, payout_kares }: AdminPackTotals): bigint =>
  BigInt(pot_in_kares) - BigInt(payout_kares)

/** The indexer's count of card pack activity: who pulled, how much, and what each side kept. */
const PackStatistics = ({ copy, price, packs }: Readonly<{ copy: Copy; price: Price; packs: AdminPacksOverview }>) => {
  const amount = (pick: (totals: AdminPackTotals) => string) => (totals: AdminPackTotals) => price(BigInt(pick(totals)))
  const rows: readonly (readonly [string, string, (totals: AdminPackTotals) => string])[] = [
    ['packs_stat_cards', 'Cards pulled', ({ cards }) => cards.toLocaleString()],
    ['packs_stat_volume', 'Volume', amount(({ volume_kares }) => volume_kares)],
    ['packs_stat_fees', 'Fees to the treasury', amount(({ fee_kares }) => fee_kares)],
    ['packs_stat_burned', 'Burned', amount(({ burned_kares }) => burned_kares)],
    ['packs_stat_paid', 'Paid for cards sold back', amount(({ payout_kares }) => payout_kares)],
  ]
  return (
    <section className={`${PANEL} min-w-0 overflow-x-auto`}>
      <header className={HEAD}>
        <h2 className={TITLE}>{text(copy, 'packs_stats', 'Activity')}</h2>
        <p className={HINT}>{text(copy, 'packs_stats_hint', 'Counted by the indexer, in KARES.')}</p>
      </header>
      <table className="w-full border-collapse">
        <thead>
          <tr>
            <th />
            {WINDOWS.map(([window, key, fallback]) => (
              <th
                key={window}
                className="px-3 pt-2.5 pb-2 text-right font-mono text-[11px] tracking-[0.08em] text-faint uppercase"
              >
                {text(copy, key, fallback)}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          <tr className="border-t border-hair">
            <td className="px-4 py-2.5 text-soft">{text(copy, 'packs_stat_openers', 'Addresses that pulled')}</td>
            <td className={CELL}>{packs.last_24h.openers.toLocaleString()}</td>
            <td className={CELL}>{packs.last_30d.openers.toLocaleString()}</td>
            <td className={CELL}>—</td>
          </tr>
          {rows.map(([key, fallback, figure]) => (
            <tr key={key} className="border-t border-hair">
              <td className="px-4 py-2.5 text-soft">{text(copy, key, fallback)}</td>
              {WINDOWS.map(([window]) => (
                <td key={window} className={CELL}>
                  {figure(packs[window])}
                </td>
              ))}
            </tr>
          ))}
          <tr className="border-t border-border">
            <td className="px-4 py-2.5 font-bold text-soft">{text(copy, 'packs_stat_pot', 'Pot gain or loss')}</td>
            {WINDOWS.map(([window]) => {
              const result = pot_result(packs[window])
              return (
                <td key={window} className={`${CELL} font-semibold ${result < 0n ? 'text-danger' : 'text-hue-gold'}`}>
                  {result < 0n ? '−' : '+'}
                  {price(result < 0n ? -result : result)}
                </td>
              )
            })}
          </tr>
        </tbody>
      </table>
    </section>
  )
}

export const PacksPanel = ({ copy }: Readonly<{ copy: Copy }>) => {
  const numbers = useNumbers()
  const price: Price = (value) => numbers.amount(value, 0)
  const session = sui_session(useAppStore((state) => state.external_wallet).session)
  const { state, dispatch } = useFinance(
    { network: env.network, rpc_url: env.sui_rpc_url },
    session,
    text(copy, 'packs_done', 'House pot updated')
  )
  const [typed, type] = useState('')
  const amount = parse_amount(typed)
  const blocked = !session || state.request !== null || !amount || amount <= 0n
  const move = (kind: 'deposit' | 'withdraw'): void => {
    if (!amount) return
    dispatch({ type: 'request', request: { kind: 'execute', action: { kind: 'packs', intent: { kind, amount } } } })
    type('')
  }
  const house = state.snapshot?.pack_house
  // The statistics ride the admin overview the page already loads; a server that predates them sends none.
  const statistics = useAppStore((app) => app.admin.overview.result?.packs)
  if (!state.snapshot)
    return (
      <section
        className={`${PANEL} aui-skeleton h-40`}
        aria-busy="true"
        aria-label={text(copy, 'loading', 'Loading')}
      />
    )
  if (!house)
    return (
      <Note>
        {house_pinned()
          ? text(
              copy,
              'packs_unreadable',
              'The pinned house could not be read. Check its pin and the network, then reload.'
            )
          : text(
              copy,
              'packs_absent',
              'No house is pinned for this deployment. The operator creates it and records its pin.'
            )}
      </Note>
    )
  return (
    <div className="grid max-w-[1100px] gap-4">
      <section
        className={`${PANEL} flex flex-wrap items-center gap-x-5 gap-y-2.5 bg-[radial-gradient(circle_at_8%_0%,color-mix(in_srgb,var(--aui-hue-gold)_10%,transparent),transparent_42%)] px-4 py-3.5`}
      >
        <div className="mr-auto flex min-w-0 items-baseline gap-3.5">
          <span className={HINT}>{text(copy, 'packs_pot', 'House pot')}</span>
          <b className="font-mono text-[30px]/none font-semibold tracking-[-0.02em] text-hue-gold tabular-nums">
            {price(house.pot)}
          </b>
          <small className="font-mono text-[13px] text-faint">KARES</small>
        </div>
        <Stat label={text(copy, 'packs_treasury_share', 'Treasury share')} value={share(house.treasury_bps)} />
        <Stat label={text(copy, 'packs_burn_share', 'Burn share')} value={share(house.burn_bps)} />
        <div className="flex items-center gap-2">
          <input
            aria-label={text(copy, 'packs_amount', 'Amount in KARES')}
            className="aui-input h-10 w-[200px] text-right font-mono tabular-nums"
            inputMode="decimal"
            placeholder="KARES"
            value={typed}
            onChange={(event) => type(event.target.value)}
          />
          <button className={KEY} disabled={blocked} onClick={() => move('deposit')} type="button">
            {text(copy, 'packs_deposit', 'Deposit')}
          </button>
          <button className={KEY} disabled={blocked} onClick={() => move('withdraw')} type="button">
            {text(copy, 'packs_withdraw', 'Withdraw')}
          </button>
        </div>
      </section>
      <div className="grid grid-cols-[minmax(260px,1fr)_minmax(0,2.3fr)] items-start gap-4 max-[900px]:grid-cols-1">
        <PackPrices copy={copy} price={price} house={house} />
        <CardPrices copy={copy} price={price} house={house} />
      </div>
      {statistics && <PackStatistics copy={copy} price={price} packs={statistics} />}
    </div>
  )
}
