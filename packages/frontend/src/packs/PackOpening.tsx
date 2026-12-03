// SPDX-License-Identifier: LicenseRef-AresRPG-Source-Available
// © 2026 Sceat — All rights reserved. See LICENSE.
// A pack purchase on screen: the box reveal with the pack stage as its act. The site loads this module on
// demand, because the reveal and the stage belong to the game's side (its sounds, its art).
import type { PackHouse } from '@aresrpg/sdk/kares'

import { BoxReveal } from '../characters/BoxReveal.tsx'
import type { BoxResult } from '../characters/BoxRevealCell.tsx'
import { mob_icon } from '../content/assets.ts'
import { copy_text, type AppCopy } from '../i18n/copy.ts'
import { useNumbers } from '../i18n/useNumbers.ts'
import { dispatch_app } from '../store.ts'

import { card_stats, GRADE_MOB, price_of, rarest_card, type PackTier } from './model.ts'
import { PackStage } from './stage/PackStage.tsx'

const PackOpening = ({
  copy,
  tier,
  count,
  cost,
  house,
  close,
}: Readonly<{ copy: AppCopy; tier: PackTier; count: number; cost: bigint; house: PackHouse; close: () => void }>) => {
  const text = copy_text(copy.packs_page)
  const numbers = useNumbers()
  // One opening is drawn for the whole purchase: the rarest card it pulled.
  const act = (rolled: readonly BoxResult[] | null, landed: () => void) => {
    const card = rolled && rarest_card(rolled.map(({ item_type }) => item_type))
    const back = card ? price_of(house.cards, card.item_type) : null
    return (
      <PackStage
        tier={tier.rank}
        card={
          card
            ? {
                grade: card.grade,
                name: card.name,
                stats: card_stats(copy, card.stats),
                mob_src: mob_icon(GRADE_MOB[card.grade]) ?? '',
                floor: back === null ? '' : text('kares', { amount: numbers.amount(back, 0) }),
                pay_multiple: back === null ? 0 : Number((back * 10n) / cost) / 10,
              }
            : null
        }
        labels={{
          grade: card ? text(`grade_${card.grade}`) : '',
          spell_caption: (level) => text('spell_caption', { level }),
        }}
        done={landed}
      />
    )
  }
  return (
    <BoxReveal
      box={tier}
      count={count}
      copy={copy}
      close={close}
      open={async (session) => {
        const { rolls } = await session.packs.buy_packs({
          tier_item_type: tier.item_type,
          count,
          max_total: cost * BigInt(count),
        })
        // The purchase spent KARES: the one balance every surface reads is read again now.
        dispatch_app({ type: 'wallet/refresh' })
        return rolls
      }}
      act={act}
      worth={(item_type) => {
        const back = price_of(house.cards, item_type)
        return back === null
          ? null
          : { caption: text('col_back'), value: text('kares', { amount: numbers.amount(back, 0) }) }
      }}
    />
  )
}
export default PackOpening
