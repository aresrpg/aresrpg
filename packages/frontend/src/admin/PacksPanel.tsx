// SPDX-License-Identifier: LicenseRef-AresRPG-Source-Available
// © 2026 Sceat — All rights reserved. See LICENSE.
// The admin's Card packs tab: the treasury creates the house once, then funds the pot and sets every price.
import type { PackAdminIntent } from '@aresrpg/sdk/kares'
import { useState } from 'react'

import { env } from '../env.ts'
import { format_amount, parse_amount } from '../kares/model.ts'
import { useFinance } from '../kares/useFinance.ts'
import { house_pinned } from '../packs/model.ts'
import { useAppStore } from '../store.ts'
import { sui_session } from '../wallet/external_session.ts'

import { PANEL, Stat, text } from './admin_parts.tsx'

type Copy = Readonly<Record<string, string>>
const KEY = 'h-10 shrink-0 border border-gold/40 bg-gold/8 px-4 text-[12px] text-gold disabled:opacity-30'
const FIELD = 'aui-input h-10 min-w-0 flex-1'
const ROW = 'flex flex-wrap items-center gap-2'
const kares = (value: bigint): string => `${format_amount(value, 2)} KARES`
const share = (bps: number): string => `${(bps / 100).toString()}%`

/** One labelled form row: its fields, then one action that is disabled until every field parses. */
const Form = ({
  label,
  fields,
  action,
  disabled,
  build,
  run,
}: Readonly<{
  label: string
  fields: readonly string[]
  action: string
  disabled: boolean
  build: (values: readonly string[]) => PackAdminIntent | null
  run: (intent: PackAdminIntent) => void
}>) => {
  const [values, set_values] = useState<readonly string[]>(fields.map(() => ''))
  const intent = build(values)
  return (
    <div className={ROW}>
      <span className="w-28 shrink-0 text-[12px] text-faint">{label}</span>
      {fields.map((placeholder, index) => (
        <input
          key={placeholder}
          aria-label={`${label} · ${placeholder}`}
          className={FIELD}
          placeholder={placeholder}
          value={values[index]}
          onChange={(event) => set_values(values.map((value, at) => (at === index ? event.target.value : value)))}
        />
      ))}
      <button className={KEY} disabled={disabled || !intent} onClick={() => intent && run(intent)} type="button">
        {action}
      </button>
    </div>
  )
}

const Prices = ({
  title,
  rows,
  empty,
}: Readonly<{ title: string; rows: ReadonlyMap<string, bigint>; empty: string }>) => (
  <div className="min-w-0">
    <h3 className="mb-2 text-[12px] text-faint">{title}</h3>
    {rows.size === 0 && <p className="text-[13px] text-muted">{empty}</p>}
    {[...rows].map(([template, price]) => (
      <p key={template} className="flex justify-between gap-4 border-t border-border py-1.5 text-[13px] tabular-nums">
        <code className="truncate text-muted">{template}</code>
        <strong className="shrink-0 font-medium">{kares(price)}</strong>
      </p>
    ))}
  </div>
)

const amount_of =
  (kind: 'deposit' | 'withdraw') =>
  ([value = '']: readonly string[]): PackAdminIntent | null => {
    const amount = parse_amount(value)
    return amount && amount > 0n ? { kind, amount } : null
  }
const price_of =
  (kind: 'pack_price' | 'card_price') =>
  ([template = '', value = '']: readonly string[]): PackAdminIntent | null => {
    const price = parse_amount(value)
    return /^0x[0-9a-fA-F]{1,64}$/.test(template) && price !== null ? { kind, template, price } : null
  }
const shares_of = ([treasury = '', burn = '']: readonly string[]): PackAdminIntent | null => {
  const [treasury_bps, burn_bps] = [Number(treasury), Number(burn)]
  const valid = [treasury, burn].every((value) => /^\d{1,5}$/.test(value)) && treasury_bps + burn_bps <= 10_000
  return valid ? { kind: 'create', treasury_bps, burn_bps } : null
}

export const PacksPanel = ({ copy }: Readonly<{ copy: Copy }>) => {
  const session = sui_session(useAppStore((state) => state.external_wallet).session)
  const { state, dispatch } = useFinance(
    { network: env.network, rpc_url: env.sui_rpc_url },
    session,
    text(copy, 'packs_done', 'Card packs updated')
  )
  const run = (intent: PackAdminIntent): void =>
    dispatch({ type: 'request', request: { kind: 'execute', action: { kind: 'packs', intent } } })
  const busy = !session || state.request !== null
  const house = state.snapshot?.pack_house
  if (!state.snapshot)
    return (
      <section
        className={`${PANEL} aui-skeleton h-40`}
        aria-busy="true"
        aria-label={text(copy, 'loading', 'Loading')}
      />
    )
  // A pinned house that did not read is not an absent one: creating a second house would split the pot.
  if (!house && house_pinned())
    return (
      <section className={`${PANEL} p-4`}>
        <p className="text-[13px] text-muted">
          {text(
            copy,
            'packs_unreadable',
            'The pinned house could not be read. Check its pin and the network, then reload.'
          )}
        </p>
      </section>
    )
  if (!house)
    return (
      <section className={`${PANEL} grid gap-3 p-4`}>
        <p className="text-[13px] text-muted">
          {text(
            copy,
            'packs_absent',
            'No house yet. Create it with the treasury wallet, then record its id in the deployment pins so the site can read it.'
          )}
        </p>
        <Form
          label={text(copy, 'packs_create', 'Create the house')}
          fields={[
            text(copy, 'packs_treasury_bps', 'Treasury share, basis points'),
            text(copy, 'packs_burn_bps', 'Burn share, basis points'),
          ]}
          action={text(copy, 'packs_create', 'Create the house')}
          disabled={busy}
          build={shares_of}
          run={run}
        />
      </section>
    )
  return (
    <section className={`${PANEL} grid gap-4 p-4`}>
      <div className="flex flex-wrap items-center gap-y-2">
        <div className="mr-auto min-w-0">
          <span className="text-[12px] text-faint">{text(copy, 'packs_pot', 'House pot')}</span>
          <strong className="ml-3 text-[15px] font-medium text-gold tabular-nums">{kares(house.pot)}</strong>
        </div>
        <Stat label={text(copy, 'packs_treasury_share', 'Treasury share')} value={share(house.treasury_bps)} />
        <Stat label={text(copy, 'packs_burn_share', 'Burn share')} value={share(house.burn_bps)} />
      </div>
      <Form
        label={text(copy, 'packs_deposit', 'Deposit')}
        fields={['KARES']}
        action={text(copy, 'packs_deposit', 'Deposit')}
        disabled={busy}
        build={amount_of('deposit')}
        run={run}
      />
      <Form
        label={text(copy, 'packs_withdraw', 'Withdraw')}
        fields={['KARES']}
        action={text(copy, 'packs_withdraw', 'Withdraw')}
        disabled={busy}
        build={amount_of('withdraw')}
        run={run}
      />
      <Form
        label={text(copy, 'packs_pack_price', 'Pack price')}
        fields={[text(copy, 'packs_tier_id', 'Tier template id'), 'KARES']}
        action={text(copy, 'packs_set', 'Set')}
        disabled={busy}
        build={price_of('pack_price')}
        run={run}
      />
      <Form
        label={text(copy, 'packs_card_price', 'Card price')}
        fields={[text(copy, 'packs_card_id', 'Card template id'), 'KARES']}
        action={text(copy, 'packs_set', 'Set')}
        disabled={busy}
        build={price_of('card_price')}
        run={run}
      />
      <div className="grid grid-cols-2 gap-6 max-[900px]:grid-cols-1">
        <Prices
          title={text(copy, 'packs_packs', 'Pack prices')}
          rows={house.packs}
          empty={text(copy, 'packs_none', 'None set.')}
        />
        <Prices
          title={text(copy, 'packs_cards', 'Card prices')}
          rows={house.cards}
          empty={text(copy, 'packs_none', 'None set.')}
        />
      </div>
    </section>
  )
}
