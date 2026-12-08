// SPDX-License-Identifier: LicenseRef-AresRPG-Source-Available
// © 2026 Sceat — All rights reserved. See LICENSE.

import { Button } from '@aresrpg/ui'
import { CheckCircle2, XCircle } from 'lucide-react'

import { useNumbers } from '../i18n/useNumbers.ts'
import { format_text, type AppCopy } from '../i18n/copy.ts'
import type { TransferToken } from '../agents/inventory_transfer.ts'

import { DigestLink, SendModalShell } from './SendModalShell.tsx'

export type WalletTransferState = Readonly<{
  /** `uncertain`: submitted, outcome unknown. It may have moved the funds, so nothing offers to send again. */
  phase: 'building' | 'review' | 'executing' | 'success' | 'failed' | 'uncertain'
  token: TransferToken
  /** In the coin's smallest unit; SUI and KARES both carry nine decimals. */
  amount_mist: bigint
  drain: boolean
  recipient_address: string
  recipient_name: string | null
  gas_estimate_mist?: bigint
  digest?: string | null
  error?: string
}>

const send_dictionary = (copy: AppCopy): Readonly<Record<string, unknown>> => {
  const value = copy.wallet_legacy.send
  return typeof value === 'object' && value !== null ? (value as Readonly<Record<string, unknown>>) : Object.freeze({})
}

export const send_text = (copy: AppCopy, key: string, variables?: Readonly<Record<string, string>>): string => {
  const value = send_dictionary(copy)[key]
  return format_text(typeof value === 'string' ? value : key, variables)
}

export const send_error_text = (copy: AppCopy, key: string, variables?: Readonly<Record<string, string>>): string => {
  const errors = send_dictionary(copy).err
  const value =
    typeof errors === 'object' && errors !== null ? (errors as Readonly<Record<string, unknown>>)[key] : null
  return format_text(typeof value === 'string' ? value : key, variables)
}

/** A sent amount with its coin: SUI to two decimals, KARES to four, as the wallet's Transfer shows them. */
export const token_amount = (
  numbers: Readonly<Pick<ReturnType<typeof useNumbers>, 'sui' | 'amount'>>,
  token: TransferToken,
  amount: bigint
): string => (token === 'sui' ? `${numbers.sui(amount, 2)} SUI` : `${numbers.amount(amount, 4)} KARES`)

export const truncate_address = (address: string): string => `${address.slice(0, 8)}…${address.slice(-6)}`

export const SuiTransferSuccess = ({
  close,
  copy,
  reset,
  transfer,
}: Readonly<{ close: () => void; copy: AppCopy; reset: () => void; transfer: WalletTransferState }>) => {
  const localized_numbers = useNumbers()
  return (
    <div className="flex flex-col items-center gap-5">
      <CheckCircle2
        className="text-emerald-400"
        size={36}
        style={{
          filter: 'drop-shadow(0 0 12px rgba(52,211,153,0.5))',
          animation: 'glow-pulse 3s ease-in-out infinite',
        }}
      />
      <div className="text-center text-[13px] font-semibold tracking-[0.3em] text-emerald-400 uppercase">
        {send_text(copy, 'sent')}
      </div>
      <div className="text-center text-[10px] leading-relaxed tracking-wide text-muted">
        {transfer.drain
          ? send_text(copy, 'success_drain_body', {
              recipient: transfer.recipient_name ?? truncate_address(transfer.recipient_address),
            })
          : send_text(copy, 'success_body', {
              amount: token_amount(localized_numbers, transfer.token, transfer.amount_mist),
              recipient: transfer.recipient_name ?? truncate_address(transfer.recipient_address),
            })}
      </div>
      {transfer.digest && <DigestLink copy={copy} digest={transfer.digest} />}
      <div className="mt-2 flex w-full gap-3">
        <Button tone="primary" className="flex-1 tracking-[0.2em]" onClick={reset} type="button">
          {send_text(copy, 'send_more')}
        </Button>
        <Button className="flex-1 tracking-[0.2em]" onClick={close} type="button">
          {copy.wallet_send_shared.close}
        </Button>
      </div>
    </div>
  )
}

const SuiTransferUncertain = ({ close, copy }: Readonly<{ close: () => void; copy: AppCopy }>) => (
  <div className="flex flex-col items-center gap-5">
    <div className="text-center text-[11px] leading-relaxed tracking-wide text-text" role="status">
      {copy.transaction_unknown_toast}
    </div>
    <div className="mt-2 flex w-full gap-3">
      <Button className="flex-1 tracking-[0.2em]" onClick={close} type="button">
        {copy.wallet_send_shared.close}
      </Button>
    </div>
  </div>
)

const failure_key = (error: string | undefined): string => {
  const message = error?.toLowerCase() ?? ''
  if (message.includes('reject') || message.includes('denied')) return 'user_rejected'
  if (message.includes('insufficient') || message.includes('balance')) return 'insufficient_balance'
  if (message.includes('address')) return 'invalid_address'
  if (message.includes('rate')) return 'rate_limited'
  return 'tx_failed'
}

const SuiTransferFailed = ({
  close,
  copy,
  open_funds,
  reset,
  transfer,
}: Readonly<{
  close: () => void
  copy: AppCopy
  open_funds: () => void
  reset: () => void
  transfer: WalletTransferState
}>) => {
  const key = failure_key(transfer.error)
  return (
    <div className="flex flex-col items-center gap-5">
      <XCircle className="text-red-400" size={36} style={{ filter: 'drop-shadow(0 0 12px rgba(248,113,113,0.4))' }} />
      <div className="text-center text-[11px] leading-relaxed tracking-wide text-text">
        {/* The form already refuses more than the wallet holds, so a balance failure here is the SUI for gas. */}
        {send_error_text(copy, key, { token: 'SUI' })}
      </div>
      <div className="mt-2 flex w-full gap-3">
        <Button
          tone="primary"
          className="flex-1 tracking-[0.2em]"
          onClick={key === 'insufficient_balance' ? open_funds : reset}
          type="button"
        >
          {key === 'insufficient_balance' ? copy.wallet_send_shared.add_funds : copy.wallet_send_shared.retry}
        </Button>
        <Button className="flex-1 tracking-[0.2em]" onClick={close} type="button">
          {copy.wallet_send_shared.close}
        </Button>
      </div>
    </div>
  )
}

type Ended = Readonly<{
  close: () => void
  copy: AppCopy
  open_funds: () => void
  reset: () => void
  transfer: WalletTransferState
}>

/** A sent transfer without a receipt: failed, so it may be sent again, or uncertain, so it may have executed. */
export const SuiTransferEnded = ({ close, copy, open_funds, reset, transfer }: Ended) =>
  transfer.phase === 'uncertain' ? (
    <SendModalShell
      close={close}
      close_label={copy.wallet_close}
      locked={false}
      title={send_text(copy, 'executing_title')}
    >
      <SuiTransferUncertain close={close} copy={copy} />
    </SendModalShell>
  ) : (
    <SendModalShell
      close={close}
      close_label={copy.wallet_close}
      locked={false}
      title={send_text(copy, 'failed_title')}
      tone="danger"
    >
      <SuiTransferFailed close={close} copy={copy} open_funds={open_funds} reset={reset} transfer={transfer} />
    </SendModalShell>
  )
