// SPDX-License-Identifier: LicenseRef-AresRPG-Source-Available
// © 2026 Sceat — All rights reserved. See LICENSE.
// The Earn page's card packs: pick a tier, buy packs that open at once, and keep, list or sell back the cards.
// The house and its prices ride the finance snapshot; a purchase is a box reveal with the pack's own act.
import type { ItemRow } from '@aresrpg/protocol'
import type { AuthSession } from '@aresrpg/sdk/auth'
import { PACK_POT_SHORT, type PackHouse } from '@aresrpg/sdk/kares'
import { KARES_SUPPLY } from '@aresrpg/sdk/kares-economics'
import { Button, ItemStatLine } from '@aresrpg/ui'
import { lazy, Suspense, useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'

import still from '../assets/packs/still.webp'
import { PendingClaims } from '../characters/PendingClaims.tsx'
import { ItemDetailContext } from '../components/ItemDetailContext.ts'
import { item_detail_icon } from '../content/item_detail_assets.ts'
import { rolled_item_types } from '../content/item_templates.ts'
import { env } from '../env.ts'
import { copy_text, stat_name, type AppCopy, type CopyText } from '../i18n/copy.ts'
import { useNumbers } from '../i18n/useNumbers.ts'
import { useFinance } from '../kares/useFinance.ts'
import { relative_time } from '../marketplace/HistoryPanel.tsx'
import { SaleDialog } from '../marketplace/SaleDialog.tsx'
import { useMarketSell } from '../marketplace/useMarketSell.ts'
import { SITE_ADDRESSES } from '../site/routes.ts'
import { SignIn } from '../site/SignIn.tsx'
import { SiteLink } from '../site/SiteShell.tsx'
import { dispatch_app, read_app_state, useSiteStore } from '../store.ts'

import {
  PACK_COUNTS,
  PACK_TIERS,
  pack_card,
  price_of,
  template_of,
  tier_of_card,
  type PackCard,
  type PackTier,
} from './model.ts'
import './packs.css'

// The reveal and its stage are game-side code and art: they load when a purchase starts, not with the page.
const PackOpening = lazy(() => import('./PackOpening.tsx'))

type Finance = ReturnType<typeof useFinance>
type Price = (value: bigint) => string
type Parts = Readonly<{ text: CopyText; price: Price }>

const Grade = ({ text, card }: Readonly<{ text: CopyText; card: PackCard }>) => (
  <b className="pk-grade" data-grade={card.grade}>
    {text(`grade_${card.grade}`)}
  </b>
)

/** The last snapshot's house: a transaction clears the snapshot while it is read again, the section stays. */
const useHouse = ({ state }: Readonly<Finance>): Readonly<{ loaded: boolean; house: PackHouse | null }> => {
  const [held, hold] = useState(state.snapshot)
  useEffect(() => {
    if (state.snapshot) hold(state.snapshot)
  }, [state.snapshot])
  const snapshot = state.snapshot ?? held
  return { loaded: snapshot !== null, house: snapshot?.pack_house ?? null }
}

const Tiers = ({
  text,
  price,
  house,
  tier,
  pick,
}: Parts & Readonly<{ house: PackHouse; tier: PackTier; pick: (item_type: string) => void }>) => (
  <div className="pk-tiers" role="group" aria-label={text('pick_tier')}>
    {PACK_TIERS.map(({ item_type, label }) => {
      const cost = price_of(house.packs, item_type)
      return (
        <button
          key={item_type}
          aria-pressed={item_type === tier.item_type}
          className="pk-tier"
          onClick={() => pick(item_type)}
          type="button"
        >
          <img alt="" src={item_detail_icon(item_type) ?? undefined} />
          <span>
            <b>{label}</b>
            <span>
              {cost === null ? text('not_sold') : price(cost)}
              {cost !== null && <em> KARES</em>}
            </span>
          </span>
        </button>
      )
    })}
  </div>
)

/** How many packs, what they cost together, and the one button that buys and opens them. */
const Buy = ({
  copy,
  text,
  price,
  cost,
  balance,
  signed_in,
  buy,
}: Parts &
  Readonly<{
    copy: AppCopy
    cost: bigint | null
    balance: bigint | null
    signed_in: boolean
    buy: (count: number) => void
  }>) => {
  const [count, set_count] = useState<number>(PACK_COUNTS[0])
  if (!signed_in)
    return (
      <div className="pk-panel pk-buy">
        <span className="pk-lab">{text('sign_in')}</span>
        <SignIn copy={copy} stage />
      </div>
    )
  if (cost === null)
    return (
      <div className="pk-panel pk-buy">
        <span className="pk-lab">{text('tier_not_sold')}</span>
      </div>
    )
  const total = cost * BigInt(count)
  const short = balance !== null && balance < total
  return (
    <div className="pk-panel pk-buy">
      <span className="pk-lab">{text('packs_label')}</span>
      <div className="pk-segs" role="group" aria-label={text('packs_label')}>
        {PACK_COUNTS.map((option) => (
          <button key={option} aria-pressed={option === count} onClick={() => set_count(option)} type="button">
            {option}
          </button>
        ))}
      </div>
      <div className="pk-total">
        <span>{text('total')}</span>
        <b>{text('kares', { amount: price(total) })}</b>
      </div>
      <Button
        className="min-h-11 px-5.5 text-[15px]"
        tone="primary"
        disabled={balance === null || short}
        onClick={() => buy(count)}
        type="button"
      >
        {text('open_count', { count })}
      </Button>
      {short && <p className="pk-note">{text('low_balance', { amount: price(balance) })}</p>}
    </div>
  )
}

/** The selected tier's prize ladder: each grade's odds and what the house pays for its card, rarest first. */
const Ladder = ({ text, price, house, tier }: Parts & Readonly<{ house: PackHouse; tier: PackTier }>) => {
  const cost = price_of(house.packs, tier.item_type)
  const rows = tier.cards.toReversed().map((card) => ({ card, back: price_of(house.cards, card.item_type) }))
  const top = rows[0]?.back ?? null
  return (
    <section className="pk-panel">
      <div className="pk-panel-h">
        <h3>{tier.name}</h3>
        {cost !== null && <span>{text('kares', { amount: price(cost) })}</span>}
      </div>
      {top !== null && (
        <div className="pk-top">
          <span>{text('top_card')}</span>
          <b>
            {price(top)}
            <small>KARES</small>
          </b>
        </div>
      )}
      <table className="pk-ladder">
        <thead>
          <tr>
            <th>{text('col_grade')}</th>
            <th>{text('col_odds')}</th>
            <th>{text('col_back')}</th>
          </tr>
        </thead>
        <tbody>
          {rows.map(({ card, back }) => (
            <tr key={card.item_type} data-pack-card={card.item_type}>
              <td>
                <Grade text={text} card={card} />
              </td>
              <td>{card.percent}%</td>
              <td>{back === null ? '—' : price(back)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  )
}

/** The latest pulls of every tier, pushed by the server. It asks again whenever no other market view holds
 *  the socket's one observation (the sale dialog takes it while it is open). */
/** A share of the whole KARES supply, with the digits a small share needs to not read as zero. */
const supply_share = (amount: bigint, locale: string): string =>
  new Intl.NumberFormat(locale, { maximumSignificantDigits: 3 }).format(
    Number((amount * 100_000_000n) / KARES_SUPPLY) / 1_000_000
  )

const RecentPulls = ({ text }: Readonly<{ text: CopyText }>) => {
  const observation = useSiteStore(({ marketplace }) => marketplace.observation)
  const openings = useSiteStore(({ marketplace }) => marketplace.openings)
  const burned = useSiteStore(({ marketplace }) => marketplace.pack_burned_kares)
  const locale = useSiteStore((state) => state.locale)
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
    const tier = card && tier_of_card(card.item_type)
    return card && tier ? [{ row, card, tier }] : []
  })
  return (
    <section className="pk-panel" aria-busy={openings === null}>
      <div className="pk-panel-h">
        <h3>{text('pulls')}</h3>
        <span>{text('every_tier')}</span>
      </div>
      {burned !== null && burned > 0n && (
        <p className="pk-burned">{text('burned', { percent: supply_share(burned, locale) })}</p>
      )}
      {openings !== null && pulls.length === 0 ? (
        <p className="pk-empty">{text('pulls_empty')}</p>
      ) : (
        <ul className="pk-pulls">
          {pulls.map(({ row, card, tier }) => (
            <li key={row.id}>
              <Grade text={text} card={card} />
              <span>{card.title}</span>
              <span>{tier.label}</span>
              <span>{relative_time(row.ts_ms, locale)}</span>
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}

/** One owned card: list it on the market, or sell it back to the house in one press. */
const OwnedCard = ({
  copy,
  text,
  price,
  row,
  card,
  back,
  refused,
  selling,
  sell,
  list,
}: Parts &
  Readonly<{
    copy: AppCopy
    row: ItemRow
    card: PackCard
    back: bigint | null
    /** The house refused this card's last sell-back for a short pot. Pressing again asks again. */
    refused: boolean
    /** This card's sell-back is running or waiting its turn. */
    selling: boolean
    sell: () => void
    list: () => void
  }>) => {
  const label = (amount: bigint): string => {
    if (selling) return text('selling')
    return refused ? text('out_of_funds') : text('sell_back', { amount: price(amount) })
  }
  return (
    <article className="pk-mc" data-selling={selling ? '' : undefined}>
      <img alt={row.name} src={item_detail_icon(row.item_type) ?? undefined} />
      <div className="pk-mc-meta">
        <Grade text={text} card={card} />
        <span>{tier_of_card(card.item_type)?.name}</span>
      </div>
      {card.stats.length > 0 && (
        <div className="pk-mc-stats">
          {card.stats.map(([stat, value]) => (
            <ItemStatLine
              key={stat}
              range_to=""
              stat={{ key: stat, minimum: value, maximum: value, label: stat_name(copy, stat) }}
            />
          ))}
        </div>
      )}
      <div className="pk-mc-acts">
        <Button disabled={selling} onClick={list} type="button">
          {text('list')}
        </Button>
        {back !== null && (
          <Button disabled={selling} onClick={sell} type="button">
            {label(back)}
          </Button>
        )}
      </div>
    </article>
  )
}

/** A sold card, said once per receipt: the coin sound, one shake of the page and the amount in large type. */
const SoldPop = ({
  sold,
  text,
  price,
  done,
}: Parts & Readonly<{ sold: Readonly<{ digest: string; amount: bigint }>; done: () => void }>) => {
  useEffect(() => {
    // The audio registry is game-side code: it loads with the first sale, not with the page.
    void import('../game/audio/audio_registry.ts').then(({ play_audio }) => play_audio('sale', 0.6))
    const page = document.documentElement
    page.removeAttribute('data-pk-quake')
    // Reading the box restarts the animation when two sales land close together.
    void page.offsetWidth
    page.setAttribute('data-pk-quake', '')
    return () => page.removeAttribute('data-pk-quake')
  }, [sold.digest])
  return createPortal(
    <output className="pk-sold" aria-live="polite" onAnimationEnd={done}>
      +{text('kares', { amount: price(sold.amount) })}
    </output>,
    document.body
  )
}

const MyCards = ({
  copy,
  text,
  price,
  house,
  finance,
}: Parts & Readonly<{ copy: AppCopy; house: PackHouse; finance: Finance }>) => {
  const sale = useMarketSell()
  // The cards the account can still dispose of: one that is listed or in a trade is not shown here.
  // A card with a sale receipt is gone, whatever the bag still shows: it cannot be pressed a second time.
  const [gone, set_gone] = useState<ReadonlySet<string>>(new Set())
  const owned = sale.items.flatMap((selection) => {
    const card = pack_card(selection.row.item_type)
    return card && !gone.has(selection.row.id) ? [{ selection, card }] : []
  })
  // The pot is never checked here: the house alone says whether it can pay, by refusing the transaction.
  const [asked, ask] = useState<string | null>(null)
  const { request, queued, digest, error } = finance.state
  const refused = request === null && error === PACK_POT_SHORT
  const running = request?.kind === 'execute' && request.action.kind === 'card_sell' ? request.action : null
  const selling = new Set(
    [...(running ? [running] : []), ...queued].flatMap((action) =>
      action.kind === 'card_sell' ? [action.item_id] : []
    )
  )
  // Presses line up: each card is sold in its turn, behind the one that is running. The price asked is kept
  // per card, because a sold card can leave the bag before its receipt is read here.
  const asked_prices = useRef(new Map<string, bigint>())
  const sell = (row: Readonly<ItemRow>, back: bigint): void => {
    ask(row.id)
    asked_prices.current.set(row.id, back)
    finance.dispatch({
      type: 'request',
      request: { kind: 'execute', action: { kind: 'card_sell', item_id: row.id, kiosk: row.kiosk } },
    })
  }
  // A receipt is the sale: its amount is the price asked for the card that was running when it arrived.
  const [sold, set_sold] = useState<Readonly<{ digest: string; amount: bigint }> | null>(null)
  const running_id = running?.item_id
  useEffect(() => {
    const amount = running_id ? asked_prices.current.get(running_id) : undefined
    if (!digest || !running_id || amount === undefined) return
    set_sold((last) => (last?.digest === digest ? last : { digest, amount }))
    set_gone((ids) => (ids.has(running_id) ? ids : new Set([...ids, running_id])))
  }, [digest, running_id])
  return (
    <section className="pk-mine">
      {sold && <SoldPop key={sold.digest} sold={sold} text={text} price={price} done={() => set_sold(null)} />}
      <div className="pk-mine-h">
        <h2>{text('my_cards')}</h2>
        <span>{owned.length}</span>
        <SiteLink href={SITE_ADDRESSES.portfolio}>{text('all_relics')}</SiteLink>
      </div>
      {/* A card whose collect failed stays on chain: it is collected from here. */}
      <PendingClaims copy={copy} />
      {owned.length === 0 ? (
        <p className="pk-empty px-0">{text('my_cards_empty')}</p>
      ) : (
        <div className="pk-mine-grid">
          {owned.map(({ selection, card }) => {
            const back = price_of(house.cards, card.item_type)
            return (
              <OwnedCard
                key={selection.row.id}
                copy={copy}
                text={text}
                price={price}
                row={selection.row}
                card={card}
                back={back}
                refused={refused && asked === selection.row.id}
                selling={selling.has(selection.row.id)}
                sell={() => back !== null && sell(selection.row, back)}
                list={() => sale.choose(selection)}
              />
            )
          })}
        </div>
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

export const PacksSection = ({ copy, wallet }: Readonly<{ copy: AppCopy; wallet: AuthSession | null }>) => {
  const text = copy_text(copy.packs_page)
  const numbers = useNumbers()
  const price: Price = (value) => numbers.amount(value, 0)
  const out_of_funds = text('out_of_funds')
  const refusals = useMemo(() => ({ [PACK_POT_SHORT]: out_of_funds }), [out_of_funds])
  const finance = useFinance({ network: env.network, rpc_url: env.sui_rpc_url }, wallet, undefined, refusals)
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
    <div className="pk" data-packs="">
      <div className="pk-grid">
        <div className="pk-left">
          <div className="pk-stage">
            <img alt="" src={still} />
          </div>
          <Tiers text={text} price={price} house={house} tier={tier} pick={pick} />
          <Buy
            copy={copy}
            text={text}
            price={price}
            cost={cost}
            balance={finance.state.balances?.kares_balance ?? null}
            signed_in={wallet !== null}
            buy={set_buying}
          />
        </div>
        <aside className="pk-aside">
          <Ladder text={text} price={price} house={house} tier={tier} />
          <RecentPulls text={text} />
        </aside>
      </div>
      {wallet && <MyCards copy={copy} text={text} price={price} house={house} finance={finance} />}
      {buying !== null && cost !== null && (
        <Suspense fallback={null}>
          <PackOpening copy={copy} tier={tier} count={buying} cost={cost} house={house} close={done} />
        </Suspense>
      )}
    </div>
  )
}
