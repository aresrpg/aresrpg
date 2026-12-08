// SPDX-License-Identifier: LicenseRef-AresRPG-Source-Available
// © 2026 Sceat — All rights reserved. See LICENSE.
import { Button } from '@aresrpg/ui'
import { AtSign, Check, Copy, Send } from 'lucide-react'
import { useState } from 'react'

import { useNumbers } from '../i18n/useNumbers.ts'
import type { AppCopy } from '../i18n/copy.ts'

import { TransferFact as PropRow } from './SendModalShell.tsx'
import { send_text, token_amount, type WalletTransferState } from './SuiTransferResult.tsx'

/** What the player confirms before signing: the recipient, the amount in its coin, and the gas in SUI. */
export const SendCoinReview = ({
  cancel,
  confirm,
  copy,
  transfer,
}: Readonly<{ cancel: () => void; confirm: () => void; copy: AppCopy; transfer: WalletTransferState }>) => {
  const localized_numbers = useNumbers()
  const [copied, set_copied] = useState(false)
  const gas = transfer.gas_estimate_mist ?? 2_000_000n
  const copy_address = (): void => {
    void navigator.clipboard.writeText(transfer.recipient_address).then(() => {
      set_copied(true)
      setTimeout(() => set_copied(false), 2_000)
    })
  }
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col gap-1.5">
        <span className="text-[9px] tracking-[0.25em] text-muted uppercase">{send_text(copy, 'sending_to')}</span>
        {transfer.recipient_name && (
          <div className="flex items-center gap-2 text-[12px] tracking-[0.15em] text-gold uppercase">
            <AtSign className="opacity-70" size={12} />
            {transfer.recipient_name}
          </div>
        )}
        <div className="flex items-center gap-2">
          <span className="flex-1 break-all font-mono text-[10px] tracking-wide text-text/80">
            {transfer.recipient_address}
          </span>
          <Button aria-label={copy.wallet_copy_address} className="shrink-0" onClick={copy_address} type="button">
            {copied ? <Check className="text-emerald-400" size={14} /> : <Copy className="opacity-60" size={14} />}
          </Button>
        </div>
      </div>
      <div className="h-px w-full bg-border" />
      {transfer.drain ? (
        <>
          <div
            className="px-3 py-2 text-[10px] leading-relaxed tracking-wide text-amber-400"
            style={{ border: '1px solid rgba(251,191,36,0.4)', background: 'rgba(251,191,36,0.06)' }}
          >
            {send_text(copy, 'drain_warning')}
          </div>
          <PropRow
            label={send_text(copy, 'drain_sending')}
            value={
              <span className="font-semibold text-gold">{localized_numbers.amount(transfer.amount_mist, 9)} SUI</span>
            }
          />
          <PropRow
            label={copy.wallet_send_shared.gas_estimated}
            value={
              <span className="text-[10px] text-text/60">
                ~{localized_numbers.amount(gas, 9)} SUI · {send_text(copy, 'drain_fee_note')}
              </span>
            }
          />
          <div className="h-px w-full bg-border" />
          <PropRow
            label={send_text(copy, 'drain_remaining')}
            value={<span className="font-semibold text-gold">0 SUI</span>}
          />
        </>
      ) : (
        <>
          <PropRow
            label={send_text(copy, 'amount_label')}
            value={
              <span className="font-semibold text-gold">
                {token_amount(localized_numbers, transfer.token, transfer.amount_mist)}
              </span>
            }
          />
          <PropRow
            label={copy.wallet_send_shared.gas_estimated}
            value={<span className="text-[10px] text-text/60">~{localized_numbers.amount(gas, 9)} SUI</span>}
          />
          {/* A total exists only in one coin: KARES is sent whole and its gas is paid in SUI beside it. */}
          {transfer.token === 'sui' && (
            <>
              <div className="h-px w-full bg-border" />
              <PropRow
                label={copy.wallet_send_shared.total}
                value={
                  <span className="font-semibold text-gold">
                    ~{localized_numbers.sui(transfer.amount_mist + gas, 2)} SUI
                  </span>
                }
              />
            </>
          )}
        </>
      )}
      <div className="mt-4 flex gap-3">
        <Button tone="primary" className="flex-1 tracking-[0.2em]" onClick={confirm} type="button">
          <span className="inline-flex items-center justify-center gap-2">
            <Send size={12} />
            {send_text(copy, 'send_confirm')}
          </span>
        </Button>
        <Button className="flex-1 tracking-[0.2em]" onClick={cancel} type="button">
          {copy.wallet_send_shared.cancel}
        </Button>
      </div>
    </div>
  )
}
