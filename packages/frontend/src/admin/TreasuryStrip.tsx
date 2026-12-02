// SPDX-License-Identifier: LicenseRef-AresRPG-Source-Available
// © 2026 Sceat — All rights reserved. See LICENSE.

import { format_amount } from '../kares/model.ts'
import { format_sui } from '../wallet_amount.ts'

import { PANEL, Stat, text } from './admin_parts.tsx'
import type { AdminRevenue } from './useAdminRevenue.ts'

const CLAIM = 'h-10 shrink-0 border border-gold/40 bg-gold/8 px-4 text-[12px] text-gold disabled:opacity-30'
const claim_label = (copy: Readonly<Record<string, string>>, revenue: AdminRevenue, claimable: bigint): string => {
  if (revenue.claiming) return text(copy, 'claiming', 'Claiming…')
  return `${text(copy, 'claim', 'Claim')} ${claimable > 0n ? `${format_sui(claimable, 2)} SUI` : ''}`
}
const community_value = (revenue: AdminRevenue): string =>
  revenue.community_claimable === null ? '—' : `${format_amount(revenue.community_claimable, 2)} KARES`
const treasury_value = (revenue: AdminRevenue): string =>
  revenue.treasury_mist === null ? '—' : `${format_sui(revenue.treasury_mist, 2)} SUI`
const claim_disabled = (revenue: AdminRevenue): boolean =>
  !revenue.connected || revenue.claimable <= 0n || revenue.claiming || revenue.claim_blocked

/** What the treasury holds and may take: the SUI royalties, then the community reserve's vested KARES. */
export const TreasuryStrip = ({
  copy,
  revenue,
}: Readonly<{ copy: Readonly<Record<string, string>>; revenue: AdminRevenue }>) => {
  const item = revenue.royalties.find((row) => row.kind === 'item')?.balance_mist ?? 0n
  const character = revenue.royalties.find((row) => row.kind === 'character')?.balance_mist ?? 0n
  const { claimable } = revenue
  return (
    <section className={`${PANEL} flex flex-wrap items-center gap-x-5 gap-y-2 px-4 py-3`}>
      <div className="mr-auto min-w-0">
        <span className="text-[12px] text-faint">{text(copy, 'treasury', 'Treasury')}</span>
        <strong className="ml-3 text-[15px] font-medium text-gold tabular-nums">{treasury_value(revenue)}</strong>
      </div>
      <Stat label={text(copy, 'item_royalties', 'Item royalties')} value={`${format_sui(item, 2)} SUI`} />
      <Stat
        label={text(copy, 'character_royalties', 'Character royalties')}
        value={`${format_sui(character, 2)} SUI`}
      />
      <button className={CLAIM} disabled={claim_disabled(revenue)} onClick={revenue.claim} type="button">
        {claim_label(copy, revenue, claimable)}
      </button>
      <Stat label={text(copy, 'community_vested', 'Community KARES vested')} value={community_value(revenue)} />
      <button className={CLAIM} disabled={!revenue.community_ready} onClick={revenue.claim_community} type="button">
        {revenue.community_claiming
          ? text(copy, 'claiming', 'Claiming…')
          : text(copy, 'claim_community', 'Claim KARES')}
      </button>
    </section>
  )
}
