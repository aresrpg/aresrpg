// SPDX-License-Identifier: LicenseRef-AresRPG-Source-Available
// © 2026 Sceat — All rights reserved. See LICENSE.
// One OPEN → CHARGE → BURST → REVEAL timeline presents single and batch rewards.
// ONE player gesture: consume the box, or buy a card pack that opens at once. The caller names that
// transaction as `open`; a card pack also names its drawn `act`, which replaces the charge and the carousel.
// The open transaction fires on mount; its RECEIPT
// starts the celebration and names the roll (the event carries the template — the item
// resolves PURELY off the authored catalog, zero chain reads). The CLAIM is the SILENT
// claimer's job (modules/claims.ts): the open fold lands the soulbound claim, the claimer
// settles it during the animation, and this card flips to collected when the claim leaves
// the session. Failures are ONE loud toast each; the claim survives on-chain and retries
// explicitly from inventory after an unsuccessful automatic attempt. prefers-reduced-motion collapses the celebration.

import { useCallback, useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import type { ItemRow } from '@aresrpg/protocol'
import type { AuthSession } from '@aresrpg/sdk/auth'
import type { BoxRoll } from '@aresrpg/sdk/character'
import { Loader2 } from 'lucide-react'
import { Button, NativeModal } from '@aresrpg/ui'

import { rolled_item_types } from '../content/item_templates.ts'
import { copy_text, type AppCopy, type CopyText } from '../i18n/copy.ts'
import { dispatch_app, read_app_state, useAppStore } from '../store.ts'
import { encumbered_asset_ids, stack_merge_sources } from '../inventory_stacks.ts'
import { toast } from '../toast.ts'

import { BoxRevealCell, type BoxPhase, type BoxResult } from './BoxRevealCell.tsx'
import { useBoxAnimation } from './useBoxAnimation.ts'
import './box_reveal.css'

const PENDING_ESCAPE_MS = 10_000
const PHASE_TITLE = {
  pending: 'unsealing',
  charging: 'unsealing',
  burst: 'revealing',
  spinning: 'revealing',
  reveal: 'reveal_eyebrow',
} as const

/** One cell per box: each charges, spins and lands on its own reward. */
const BoxGrid = ({
  item_type,
  count,
  phase,
  rolled,
  text,
  worth,
}: Readonly<{
  item_type: string
  count: number
  phase: BoxPhase
  rolled: readonly BoxResult[] | null
  text: CopyText
  worth?: (item_type: string) => Readonly<{ caption: string; value: string }> | null
}>) => (
  <div className="boxreveal__grid" data-single={count === 1 ? '' : undefined}>
    {Array.from({ length: count }, (_, index) => (
      <div
        key={index}
        className="boxreveal__cell"
        style={{ '--reveal-delay': `${Math.min(index, 8) * 45}ms` } as CSSProperties}
      >
        <BoxRevealCell
          item_type={item_type}
          phase={phase}
          roll={rolled?.[index]}
          text={text}
          sound={index === 0}
          worth={worth}
        />
      </div>
    ))}
  </div>
)

/** The transaction a reveal presents: it burns or buys the boxes and returns what each one rolled. */
export type BoxOpen = (wallet: AuthSession) => Promise<readonly BoxRoll[]>

/** Open `count` boxes of one owned stack, folding the burned amounts into the inventory. */
export const open_owned_boxes =
  (box: Readonly<ItemRow>, count: number): BoxOpen =>
  async (wallet) => {
    const state = read_app_state()
    const { rolls, inventory_changes } = await wallet.character.open_loot_boxes({
      count,
      merge_sources: stack_merge_sources(
        state.session.inventory,
        encumbered_asset_ids(state.marketplace.own_listings, state.trade.rows),
        box
      ),
      box_item_id: box.id,
      box_item_type: box.item_type,
      custody: { kiosk: box.kiosk },
    })
    if (read_app_state().session.wallet === wallet)
      dispatch_app({ type: 'inventory/amounts_changed', changes: inventory_changes })
    return rolls
  }

export const BoxReveal = ({
  box,
  count,
  copy,
  close,
  open,
  act,
  worth,
}: Readonly<{
  box: Readonly<Pick<ItemRow, 'item_type' | 'name'>>
  count: number
  copy: AppCopy
  close: () => void
  open: BoxOpen
  /** A drawn opening in place of the charge and the carousel. It calls `done` when its reward has landed. */
  act?: (rolled: readonly BoxResult[] | null, done: () => void) => ReactNode
  /** What each reward is worth, shown under its name in place of its amount. */
  worth?: (item_type: string) => Readonly<{ caption: string; value: string }> | null
}>) => {
  const t = copy_text(copy.characters_page)
  const wallet = useAppStore(({ session }) => session.wallet)
  const claims = useAppStore(({ session }) => session.claims)
  const [rolled, set_rolled] = useState<readonly BoxResult[] | null>(null)
  const { phase, skip } = useBoxAnimation(
    rolled?.map(({ claim_id }) => claim_id).join(',') ?? null,
    box.item_type,
    act !== undefined
  )
  const [escape_ready, set_escape_ready] = useState(false)
  /** the settle is durable and runs without this overlay — after a wait, stop pretending the
   *  player has to watch it (2026-08-22: a claim whose roll had not been projected yet left
   *  this button spinning on Collecting… with no way out but the Escape key) */
  const [collect_escape, set_collect_escape] = useState(false)
  // collected the moment the SILENT claimer settles the claim out of the session
  const collected = !!rolled && rolled.every((roll) => !claims.some(({ id }) => id === roll.claim_id))

  // OPEN exactly once — the ref latches across StrictMode effect replays so the
  // gas-burning open can never fire twice for one overlay (the canon's runtime-cell law).
  /* eslint-disable functional/immutable-data -- the once-only write latch is this component's own mutable machinery (DOM lifecycle boundary) */
  const flight = useRef({ opened: false, alive: true })
  useEffect(() => {
    if (!wallet) return close()
    const runtime = flight.current
    runtime.alive = true
    const cleanup = (): void => {
      runtime.alive = false
    }
    if (runtime.opened) return cleanup
    runtime.opened = true
    void (async () => {
      try {
        const state = read_app_state()
        if (state.session.wallet !== wallet) throw new Error('Wallet changed before opening boxes')
        const rolls = await open(wallet)
        if (read_app_state().session.wallet !== wallet) return
        // the fold lands the claim — the SILENT claimer settles it during the celebration
        dispatch_app({
          type: 'inventory/boxes_opened',
          claims: rolls.map(({ claim_id, rolled_template, amount }) => ({
            id: claim_id,
            kind: 'box',
            rolled_template,
            amount,
          })),
        })
        // the event names the template — resolve it PURELY off the authored catalog
        const results = rolls.map(({ claim_id, rolled_template, amount }) => {
          const item_type = rolled_item_types().get(rolled_template)
          if (!item_type) throw new Error('The rolled item is not in the authored catalog')
          return { claim_id, item_type, amount }
        })

        if (runtime.alive) set_rolled(results)
      } catch (error) {
        toast.add(error)
        if (runtime.alive) close()
      }
    })()
    return cleanup
    // eslint-disable-next-line react-hooks/exhaustive-deps -- fires the gas-burning open exactly once per mount; the box is fixed for this overlay's whole life
  }, [])
  /* eslint-enable functional/immutable-data */

  useEffect(() => {
    if (phase !== 'pending') return
    const timer = setTimeout(() => set_escape_ready(true), PENDING_ESCAPE_MS)
    return () => clearTimeout(timer)
  }, [phase])

  useEffect(() => {
    if (phase !== 'reveal' || collected) return undefined
    const timer = setTimeout(() => set_collect_escape(true), PENDING_ESCAPE_MS)
    return () => clearTimeout(timer)
  }, [phase, collected])

  const animating = phase === 'charging' || phase === 'burst' || phase === 'spinning'
  const dismiss = useCallback((): void => {
    // the claim flight is durable — dismissing never cancels it, its toast narrates
    if (phase === 'reveal' || (phase === 'pending' && escape_ready)) close()
  }, [phase, escape_ready, close])
  const columns = Math.min(count, Math.ceil(Math.sqrt(count * 1.5)))
  const mobile_columns = Math.ceil(Math.sqrt(count / 1.5))
  const wide_columns = Math.min(count, Math.ceil(Math.sqrt(count * 3)))

  return (
    <NativeModal
      close={dismiss}
      label={t(PHASE_TITLE[phase])}
      className="boxreveal"
      data-phase={phase}
      style={
        {
          '--columns': columns,
          '--rows': Math.ceil(count / columns),
          '--mobile-columns': mobile_columns,
          '--mobile-rows': Math.ceil(count / mobile_columns),
          '--wide-columns': wide_columns,
          '--wide-rows': Math.ceil(count / wide_columns),
        } as CSSProperties
      }
      onClick={() => (animating ? skip() : dismiss())}
    >
      <div className="boxreveal__surface">
        <section className="boxreveal__panel">
          <header className="boxreveal__heading" aria-live="polite">
            <p>
              {box.name} ×{count}
            </p>
            <h2>{t(PHASE_TITLE[phase])}</h2>
          </header>
          <div className="boxreveal__body">
            {act && phase !== 'reveal' ? (
              <div className="boxreveal__act">{act(rolled, skip)}</div>
            ) : (
              <BoxGrid item_type={box.item_type} count={count} phase={phase} rolled={rolled} text={t} worth={worth} />
            )}
          </div>
          <footer className="boxreveal__footer" onClick={(event) => event.stopPropagation()}>
            {animating && <Button onClick={skip}>{t('skip_hint')}</Button>}
            {phase === 'reveal' &&
              (collected || collect_escape ? (
                <Button tone="primary" className="boxreveal__collect" onClick={close}>
                  {t('continue_cta')}
                </Button>
              ) : (
                <Button tone="primary" className="boxreveal__collect" disabled>
                  <Loader2 className="boxreveal__spin" size={15} />
                  {t('collecting')}
                </Button>
              ))}
          </footer>
        </section>
      </div>
    </NativeModal>
  )
}
