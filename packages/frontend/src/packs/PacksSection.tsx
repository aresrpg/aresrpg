// SPDX-License-Identifier: LicenseRef-AresRPG-Source-Available
// © 2026 Sceat — All rights reserved. See LICENSE.
// The Earn page's card packs: pick a tier, buy packs that open at once, and keep, list or sell back the cards.
// The house and its prices ride the finance snapshot; a purchase is a box reveal with the pack's own act.
import type { ItemRow } from '@aresrpg/protocol'
import type { AuthSession } from '@aresrpg/sdk/auth'
import { PACK_POT_SHORT, type PackHouse } from '@aresrpg/sdk/kares'
import { Button } from '@aresrpg/ui'
import { lazy, Suspense, useEffect, useMemo, useState } from 'react'

import { ItemDetailContext } from '../components/ItemDetailContext.ts'
import { LootOdds } from '../components/LootOdds.tsx'
import { item_detail_icon } from '../content/item_detail_assets.ts'
import { rolled_item_types } from '../content/item_templates.ts'
import { env } from '../env.ts'
import { copy_text, type AppCopy, type CopyText } from '../i18n/copy.ts'
import { useNumbers } from '../i18n/useNumbers.ts'
import { useFinance } from '../kares/useFinance.ts'
import { short_address } from '../marketplace/marketplace_model.tsx'
import { SaleDialog } from '../marketplace/SaleDialog.tsx'
import { useMarketSell } from '../marketplace/useMarketSell.ts'
import { SignIn } from '../site/SignIn.tsx'
import { dispatch_app, read_app_state, useSiteStore } from '../store.ts'

import {
  card_stats,
  PACK_COUNTS,
  PACK_TIERS,
  pack_card,
  price_of,
  PULLS_SHOWN,
  template_of,
  type PackCard,
  type PackTier,
} from './model.ts'

// The reveal and its stage are game-side code and art: they load when a purchase starts, not with the page.
const PackOpening = lazy(() => import('./PackOpening.tsx'))

type Finance = ReturnType<typeof useFinance>
type Price = (value: bigint) => string

const card_line = (copy: AppCopy, text: CopyText, { grade, stats }: PackCard): string =>
  [text(`grade_${grade}`), card_stats(copy, stats)].filter(Boolean).join(' · ')

/** The last snapshot's house: a transaction clears the snapshot while it is read again, the section stays. */
const useHouse = ({ state }: Readonly<Finance>): Readonly<{ loaded: boolean; house: PackHouse | null }> => {
  const [held, hold] = useState(state.snapshot)
  useEffect(() => {
    if (state.snapshot) hold(state.snapshot)
  }, [state.snapshot])
  const snapshot = state.snapshot ?? held
  return { loaded: snapshot !== null, house: snapshot?.pack_house ?? null }
}

const TierPicker = ({
  text,
  price,
  house,
  tier,
  pick,
}: Readonly<{ text: CopyText; price: Price; house: PackHouse; tier: PackTier; pick: (item_type: string) => void }>) => (
  <div
    className="grid grid-cols-[repeat(auto-fit,minmax(150px,1fr))] gap-2.5"
    role="group"
    aria-label={text('pick_tier')}
  >
    {PACK_TIERS.map(({ item_type, name }) => {
      const cost = price_of(house.packs, item_type)
      return (
        <button
          key={item_type}
          aria-pressed={item_type === tier.item_type}
          className="aui-panel flex cursor-pointer flex-col items-center gap-1.5 p-3 text-center transition-[border-color,background-color] duration-160 ease-ui hover:border-line-strong focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-gold-light aria-pressed:border-hue-gold aria-pressed:[&_b]:text-gold"
          onClick={() => pick(item_type)}
          type="button"
        >
          <img alt="" className="size-24 object-contain" src={item_detail_icon(item_type) ?? undefined} />
          <b className="font-ui text-sm font-semibold text-text">{name}</b>
          <span className="font-mono text-xs text-muted tabular-nums">
            {cost === null ? text('not_sold') : text('kares', { amount: price(cost) })}
          </span>
        </button>
      )
    })}
  </div>
)

const BuyRow = ({
  copy,
  text,
  price,
  cost,
  balance,
  signed_in,
  buy,
}: Readonly<{
  copy: AppCopy
  text: CopyText
  price: Price
  cost: bigint | null
  balance: bigint | null
  signed_in: boolean
  buy: (count: number) => void
}>) => {
  if (!signed_in)
    return (
      <div className="flex flex-wrap items-center gap-x-4">
        <p className="text-[13px] text-muted">{text('sign_in')}</p>
        <SignIn copy={copy} stage />
      </div>
    )
  if (cost === null) return <p className="text-[13px] text-muted">{text('tier_not_sold')}</p>
  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-2">
      <div className="flex flex-wrap gap-2">
        {PACK_COUNTS.map((count) => {
          const total = cost * BigInt(count)
          return (
            <Button
              key={count}
              className="min-h-12 min-w-24 flex-col gap-0.5 px-4"
              tone={count === 1 ? 'primary' : undefined}
              disabled={balance === null || balance < total}
              onClick={() => buy(count)}
              type="button"
            >
              <b className="text-sm">{text('open_count', { count })}</b>
              <span className="font-mono text-[11px] tabular-nums opacity-80">
                {text('kares', { amount: price(total) })}
              </span>
            </Button>
          )
        })}
      </div>
      {balance !== null && (
        <p className="text-xs text-muted">
          {text(balance < cost ? 'low_balance' : 'balance', { amount: price(balance) })}
        </p>
      )}
    </div>
  )
}

const Ladder = ({
  copy,
  text,
  price,
  house,
  tier,
}: Readonly<{ copy: AppCopy; text: CopyText; price: Price; house: PackHouse; tier: PackTier }>) => (
  <section className="grid grid-cols-[minmax(0,1fr)] gap-2">
    <h3 className="text-xs font-semibold tracking-[0.16em] text-muted uppercase">{text('holds')}</h3>
    <LootOdds
      random
      rewards={tier.cards.map((card) => {
        const back = price_of(house.cards, card.item_type)
        const sells = back === null ? '' : `\n${text('sells_for', { amount: price(back) })}`
        return { ...card, amount: 1, note: `${card_line(copy, text, card)}${sells}` }
      })}
      wrap={(reward, tile_class, tile) => (
        <div className={tile_class} data-pack-card={reward.item_type}>
          {tile}
        </div>
      )}
    />
  </section>
)

/** One owned card: sell it back to the house in two presses, or list it on the market. */
const OwnedCard = ({
  copy,
  text,
  price,
  row,
  card,
  back,
  refused,
  busy,
  sell,
  list,
}: Readonly<{
  copy: AppCopy
  text: CopyText
  price: Price
  row: ItemRow
  card: PackCard
  back: bigint | null
  /** The house refused this card's last sell-back for a short pot. Pressing again asks again. */
  refused: boolean
  busy: boolean
  sell: () => void
  list: () => void
}>) => {
  const [armed, arm] = useState(false)
  const label = (amount: bigint): string =>
    refused && !armed ? text('out_of_funds') : text(armed ? 'confirm_sell' : 'sell_back', { amount: price(amount) })
  return (
    <li className="grid grid-cols-[56px_minmax(0,1fr)] items-center gap-x-3 gap-y-2 rounded-ui border border-line bg-surface-low px-3 py-2.5 min-[620px]:grid-cols-[56px_minmax(0,1fr)_auto]">
      <img alt="" className="size-14 object-contain" src={item_detail_icon(row.item_type) ?? undefined} />
      <span className="grid min-w-0 gap-0.5">
        <b className="text-sm leading-tight font-bold wrap-anywhere">{row.name}</b>
        <span className="font-mono text-xs text-muted">{card_line(copy, text, card)}</span>
      </span>
      <span className="col-span-full flex flex-wrap gap-2 min-[620px]:col-span-1 min-[620px]:justify-end">
        {back !== null && (
          <Button
            className="min-h-10 px-4 text-xs"
            tone={armed ? 'primary' : undefined}
            disabled={busy}
            onBlur={() => arm(false)}
            onClick={() => {
              arm(!armed)
              if (armed) sell()
            }}
            type="button"
          >
            {label(back)}
          </Button>
        )}
        <Button className="min-h-10 px-4 text-xs" disabled={busy} onClick={list} type="button">
          {text('list')}
        </Button>
      </span>
    </li>
  )
}

const MyCards = ({
  copy,
  text,
  price,
  house,
  finance,
}: Readonly<{ copy: AppCopy; text: CopyText; price: Price; house: PackHouse; finance: Finance }>) => {
  const sale = useMarketSell()
  // The cards the account can still dispose of: one that is listed or in a trade is not shown here.
  const owned = sale.items.flatMap((selection) => {
    const card = pack_card(selection.row.item_type)
    return card ? [{ selection, card }] : []
  })
  // The pot is never checked here: the house alone says whether it can pay, by refusing the transaction.
  const [asked, ask] = useState<string | null>(null)
  const refused = finance.state.request === null && finance.state.error === PACK_POT_SHORT
  const sell = (row: Readonly<ItemRow>): void => {
    ask(row.id)
    finance.dispatch({
      type: 'request',
      request: { kind: 'execute', action: { kind: 'card_sell', item_id: row.id, kiosk: row.kiosk } },
    })
  }
  return (
    <section className="grid grid-cols-[minmax(0,1fr)] gap-2">
      <h3 className="text-xs font-semibold tracking-[0.16em] text-muted uppercase">{text('my_cards')}</h3>
      {owned.length === 0 ? (
        <p className="text-[13px] text-muted">{text('my_cards_empty')}</p>
      ) : (
        <ul className="grid gap-2">
          {owned.map(({ selection, card }) => (
            <OwnedCard
              key={selection.row.id}
              copy={copy}
              text={text}
              price={price}
              row={selection.row}
              card={card}
              back={price_of(house.cards, card.item_type)}
              refused={refused && asked === selection.row.id}
              busy={finance.state.request !== null}
              sell={() => sell(selection.row)}
              list={() => sale.choose(selection)}
            />
          ))}
        </ul>
      )}
      {sale.selected && (
        <ItemDetailContext.Provider value="summary">
          <SaleDialog
            sale={sale}
            selected={sale.selected}
            text={copy_text(copy.marketplace_page)}
            close={() => sale.set_selected_key(null)}
          />
        </ItemDetailContext.Provider>
      )}
    </section>
  )
}

/** The latest pulls of every tier, pushed by the server: who pulled which card. It asks again whenever no
 *  other market view holds the socket's one observation (the sale dialog takes it while it is open). */
const RecentPulls = ({ copy, text }: Readonly<{ copy: AppCopy; text: CopyText }>) => {
  const observation = useSiteStore(({ marketplace }) => marketplace.observation)
  const openings = useSiteStore(({ marketplace }) => marketplace.openings)
  useEffect(() => {
    const boxes = PACK_TIERS.flatMap(({ item_type }) => template_of(item_type) ?? [])
    if (observation === null && boxes.length > 0)
      dispatch_app({ type: 'market/observed', query: { kind: 'openings', boxes } })
  }, [observation])
  useEffect(
    () => () => {
      if (read_app_state().marketplace.observation?.kind === 'openings')
        dispatch_app({ type: 'market/observed', query: null })
    },
    []
  )
  const pulls = (openings ?? []).flatMap((row) => {
    const card = pack_card(rolled_item_types().get(row.rolled_template) ?? '')
    return card ? [{ row, card }] : []
  })
  return (
    <section className="grid grid-cols-[minmax(0,1fr)] gap-2" aria-busy={openings === null}>
      <h3 className="text-xs font-semibold tracking-[0.16em] text-muted uppercase">{text('pulls')}</h3>
      {openings !== null && pulls.length === 0 && <p className="text-[13px] text-muted">{text('pulls_empty')}</p>}
      {openings === null && <div className="aui-skeleton h-10" />}
      <ul className="grid gap-1">
        {pulls.slice(0, PULLS_SHOWN).map(({ row, card }) => (
          <li
            key={row.id}
            className="grid grid-cols-[32px_minmax(0,1fr)_auto] items-center gap-3 border-t border-hair py-1.5 text-[13px] first:border-t-0"
          >
            <img alt="" className="size-8 object-contain" src={item_detail_icon(card.item_type) ?? undefined} />
            <span className="min-w-0 truncate">
              <b className="font-semibold">{card.name}</b>
              <span className="text-muted"> · {card_line(copy, text, card)}</span>
            </span>
            <code className="text-xs text-faint">{short_address(row.opener)}</code>
          </li>
        ))}
      </ul>
    </section>
  )
}

export const PacksSection = ({ copy, wallet }: Readonly<{ copy: AppCopy; wallet: AuthSession | null }>) => {
  const text = copy_text(copy.packs_page)
  const numbers = useNumbers()
  const price: Price = (value) => numbers.amount(value, 0)
  const out_of_funds = text('out_of_funds')
  const refusals = useMemo(() => ({ [PACK_POT_SHORT]: out_of_funds }), [out_of_funds])
  const finance = useFinance({ network: env.network, rpc_url: env.sui_rpc_url }, wallet, text('sold'), refusals)
  const { loaded, house } = useHouse(finance)
  const [picked, pick] = useState<string | null>(null)
  const [buying, set_buying] = useState<number | null>(null)
  const tier = PACK_TIERS.find(({ item_type }) => item_type === picked) ?? PACK_TIERS[0]
  if (!loaded) return <div className="aui-skeleton h-64" aria-busy="true" aria-label={text('loading')} />
  if (!house || !tier) return <p className="text-muted">{text('closed')}</p>
  const cost = price_of(house.packs, tier.item_type)
  const done = (): void => {
    set_buying(null)
    finance.dispatch({ type: 'request', request: { kind: 'refresh' } })
  }
  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-6" data-packs="">
      <p className="flex items-baseline gap-3">
        <span className="text-xs font-semibold tracking-[0.16em] text-muted uppercase">{text('pot')}</span>
        <strong className="font-mono text-lg text-gold tabular-nums">
          {text('kares', { amount: price(house.pot) })}
        </strong>
      </p>
      <TierPicker text={text} price={price} house={house} tier={tier} pick={pick} />
      <BuyRow
        copy={copy}
        text={text}
        price={price}
        cost={cost}
        balance={finance.state.balances?.kares_balance ?? null}
        signed_in={wallet !== null}
        buy={set_buying}
      />
      <Ladder copy={copy} text={text} price={price} house={house} tier={tier} />
      <RecentPulls copy={copy} text={text} />
      {wallet && <MyCards copy={copy} text={text} price={price} house={house} finance={finance} />}
      {buying !== null && cost !== null && (
        <Suspense fallback={null}>
          <PackOpening copy={copy} tier={tier} count={buying} cost={cost} house={house} close={done} />
        </Suspense>
      )}
    </div>
  )
}
