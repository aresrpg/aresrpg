// SPDX-License-Identifier: LicenseRef-AresRPG-Source-Available
// © 2026 Sceat — All rights reserved. See LICENSE.

import { TransactionDataBuilder } from '@mysten/sui/transactions'
import { isValidTransactionDigest } from '@mysten/sui/utils'

import { receipt_digest, type Receipt } from './cache.ts'
import { transaction_resolution_error } from './transaction_error.ts'

export type ReceiptOptions = Readonly<{ include?: object; gas_scope?: string; gas_payer?: string }>
export type PendingTransaction = ReceiptOptions & Readonly<{ digest: string; phase: 'submitted' | 'visible' }>
type ExecutionPending = PendingTransaction & Readonly<{ bytes?: Uint8Array; signatures?: readonly string[] }>
/** A signed transaction on its way to the chain: its exact bytes and signatures. */
export type SentTransaction = ReceiptOptions &
  Readonly<{ digest: string; bytes: Uint8Array; signatures: readonly string[] }>
/** A host that keeps the one transaction it sent and has no receipt for. `sent` commits before the bytes
 * leave and refuses a second one; `read` returns it; `settled` ends it with its receipt. `released` ends
 * it without one: the same bytes were sent twice and no receipt came back, so the host reads its state again. */
export type TransactionJournal = Readonly<{
  read: () => Promise<SentTransaction | null>
  sent: (record: SentTransaction) => Promise<void>
  settled: (receipt: Receipt, record: PendingTransaction) => Promise<void>
  released: (record: PendingTransaction) => Promise<void>
}>
export type { Receipt } from './cache.ts'
/** Runs `task` while holding the exclusive lock `name` and settles as `task` settles. The holder releases
 * the lock on every settlement; a browser also releases it when the tab that holds it closes.
 * It protects one account's gas and owned-object selection, through signing and submission, across the
 * tabs of one origin: two tabs never resolve and sign at once. It does not protect against another device
 * or another origin. An external wallet's signing prompt holds the lock until the player answers it. */
export type TransactionLock = <T>(name: string, task: () => Promise<T>) => Promise<T>
export type ExecutionCore = Readonly<{
  executeTransaction: (input: {
    transaction: Uint8Array
    signatures: string[]
    include?: object
    signal?: AbortSignal
  }) => Promise<Receipt>
  waitForTransaction: (input: {
    digest: string
    include?: object
    signal?: AbortSignal
    timeout?: number
    pollSchedule?: number[]
  }) => Promise<Receipt>
}>

/** The browser's Web Locks order this account's lane across tabs; null on a host without them. */
export const browser_transaction_lock = (): TransactionLock | null => {
  if (typeof window === 'undefined' || !('locks' in window.navigator)) return null
  const { locks } = window.navigator
  return (name, task) => locks.request(name, () => task())
}

/** The lock of a host without Web Locks: exclusive per name inside this process, granted in request
 * order, released when the task settles. A failed task never blocks the next one. */
const fifo_lock = (): TransactionLock => {
  const tails = new Map<string, Promise<void>>()
  return (name, task) => {
    const result = (tails.get(name) ?? Promise.resolve()).then(task)
    const tail = result.then(
      () => undefined,
      () => undefined
    )
    tails.set(name, tail)
    void tail.then(() => {
      if (tails.get(name) === tail) tails.delete(name)
    })
    return result
  }
}

/** How long one node answer may take, for a resolution before signing as for a submission. */
export const RESPONSE_TIMEOUT_MS = 15_000
export const bounded_request = async <T>(
  request: (signal: AbortSignal) => Promise<T>,
  milliseconds: number
): Promise<T> => {
  const signal = AbortSignal.timeout(milliseconds)
  let stop = (): void => {}
  const aborted = new Promise<never>((_, reject) => {
    stop = () => reject(signal.reason)
    signal.addEventListener('abort', stop, { once: true })
  })
  try {
    return await Promise.race([request(signal), aborted])
  } finally {
    signal.removeEventListener('abort', stop)
  }
}

/** What validators answer when an owned input of the signed transaction was already consumed: its version is
 * gone for good, so those bytes can never execute. Null for every other answer. */
export const consumed_input_refusal = (refused: unknown): string | null => {
  const message = refused instanceof Error ? refused.message : typeof refused === 'string' ? refused : ''
  return /needs to be rebuilt because object \S+ version \S+ .*is unavailable for consumption/i.test(message)
    ? message
    : null
}

const verify_receipt = (receipt: Receipt, record: PendingTransaction): Receipt => {
  if (receipt_digest(receipt) !== record.digest) throw new Error('The node answered with another transaction')
  const result = receipt.Transaction ?? receipt.FailedTransaction ?? {}
  const includes = record.include ?? {}
  const complete = [
    typeof result.effects?.status?.success === 'boolean',
    Array.isArray(result.effects?.changedObjects),
    !Reflect.get(includes, 'events') || Array.isArray(result.events),
    !Reflect.get(includes, 'objectTypes') || (result.objectTypes !== null && typeof result.objectTypes === 'object'),
  ].every(Boolean)
  if (!complete) throw new Error('The receipt omitted required fields')
  return receipt
}

/** One execution boundary: send, receive the receipt, feed the ordinary receipt pipeline once. A browser keeps
 * no record of a send: when no receipt comes, the caller is told and the player acts again, and the chain's
 * own rules (one execution per digest, one spender per owned object) are the only guard. A host with a
 * journal (the hosted bot) keeps the one transaction it sent and sends the same bytes once more. */
export const create_transaction_execution = ({
  core,
  key,
  lock = browser_transaction_lock() ?? fifo_lock(),
  on_receipt,
  journal,
  response_timeout_ms = RESPONSE_TIMEOUT_MS,
  recovery_timeout_ms = 60_000,
}: Readonly<{
  core: ExecutionCore
  key: string
  lock?: TransactionLock
  journal?: TransactionJournal
  on_receipt: (receipt: Receipt, gas_scope?: string, gas_payer?: string) => void
  response_timeout_ms?: number
  recovery_timeout_ms?: number
}>) => {
  // A host's unsettled send, from its journal; in every lane, the last receipt, kept for the visibility wait.
  let pending: ExecutionPending | null = null
  let journal_loaded = !journal
  let queued = 0
  // The lane's one name: the lock that orders its passes.
  const lane = key.toLowerCase()
  const load_pending = async (): Promise<ExecutionPending | null> => {
    if (!journal) return pending
    const record = await journal.read()
    journal_loaded = true
    if (record) {
      if (!isValidTransactionDigest(record.digest)) throw new Error('[sdk] invalid pending transaction record')
      pending = { ...record, phase: 'submitted' }
    }
    // The journal is the one record of an unsettled send: this memory never outlives it.
    else if (pending?.phase === 'submitted') pending = null
    return pending
  }
  /** A host's lost reply. One digest runs at most once, so the same signed bytes are sent once more: the
   * chain runs them now or returns what it already ran. A second send without a receipt ends the wait:
   * the host is told and reads its state again. A rebuilt transaction is never sent here. */
  const resend = async (record: ExecutionPending): Promise<Receipt | null> => {
    const { bytes, signatures = [] } = record
    try {
      const receipt = await bounded_request(
        (signal) =>
          core.executeTransaction({
            transaction: bytes!,
            signatures: [...signatures],
            include: record.include,
            signal,
          }),
        response_timeout_ms
      )
      return verify_receipt(receipt, record)
    } catch (error) {
      console.warn('[sdk] sent twice without a receipt; released', record.digest, error)
      await journal!.released(record)
      pending = null
      return null
    }
  }
  const accept = async (receipt: Receipt, record: PendingTransaction): Promise<void> => {
    await journal?.settled(receipt, record)
    on_receipt(receipt, record.gas_scope, record.gas_payer)
    pending = { digest: receipt_digest(receipt), phase: 'visible' }
  }
  /** A browser's send that got no receipt. Validators that refused a consumed input executed nothing and
   * never can: the caller gets a refusal it may rebuild from. Any other answer, or none, is told as it is:
   * the transaction may still have executed, and the player sees the result or acts again. */
  const unanswered = (record: PendingTransaction, error: unknown): Error => {
    const consumed = consumed_input_refusal(error)
    if (consumed !== null) return transaction_resolution_error(new Error(consumed, { cause: error })) as Error
    const said = error instanceof Error ? error.message : String(error)
    return new Error(`[sdk] transaction outcome unknown: ${record.digest}; no receipt came back (${said})`, {
      cause: error,
    })
  }
  const send_envelope = async (
    raw: Uint8Array,
    signatures: readonly string[],
    record: PendingTransaction
  ): Promise<Receipt> => {
    // Only a host keeps the bytes: its journal sends them once more after a lost reply.
    const retained: ExecutionPending | null = journal ? { ...record, bytes: raw.slice(), signatures } : null
    if (retained) pending = retained
    const receipt = await bounded_request(
      (signal) =>
        core.executeTransaction({ transaction: raw, signatures: [...signatures], include: record.include, signal }),
      response_timeout_ms
    )
      .then((receipt) => verify_receipt(receipt, record))
      .catch((error: unknown) => {
        if (!retained) throw unanswered(record, error)
        console.warn('[sdk] submission response unavailable; sending once more', record.digest, error)
        return resend(retained)
      })
    if (!receipt) throw new Error(`[sdk] transaction ended without a receipt: ${record.digest}`)
    await accept(receipt, record)
    return receipt
  }
  /** A host's journal may hold a send from before a restart: it is sent once more and settled or released. */
  const recover_pending = async (): Promise<boolean> => {
    const record = await load_pending()
    if (!journal || record?.phase !== 'submitted') return false
    const receipt = await resend(record)
    if (receipt) await accept(receipt, record)
    pending = null
    return true
  }
  return Object.freeze({
    /** None of this lane's passes is queued, waiting for the lock or running, and a host's journal holds no
     * unsettled send. Another tab's transaction never changes it. */
    is_transaction_idle: (): boolean => journal_loaded && queued === 0 && pending?.phase !== 'submitted',
    /** The lock orders every pass of this account, in this tab and in every other tab. Each pass resolves gas
     * only after it holds the lock. The caller keeps the pass's own failure. */
    enqueue: <T>(action: () => Promise<T>): Promise<T> => {
      queued += 1
      return lock(lane, action).finally(() => {
        queued -= 1
      })
    },
    recover_pending,
    /** Resolves true when this lane's last receipt was awaited and is now visible on the node. */
    before_next: async (wait_for_visibility?: boolean): Promise<boolean> => {
      const record = await load_pending()
      if (!record) return false
      if (record.phase === 'submitted') {
        await recover_pending()
        // The original caller is gone. A host reads its own state again before its next intent.
        throw new Error(
          `[sdk] previous transaction recovered: ${record.digest}; refresh your game state before trying again`
        )
      }
      // A certified receipt already resolves outcome; checked write resolution need not reread it.
      if (wait_for_visibility === false) return false
      try {
        await bounded_request(
          (signal) => core.waitForTransaction({ digest: record.digest, signal }),
          recovery_timeout_ms
        )
        pending = null
        return true
      } catch (cause) {
        const message = cause instanceof Error ? cause.message : String(cause)
        throw new Error(
          `[sdk] previous transaction ${record.digest} is not yet visible — next transaction NOT submitted: ${message}`,
          { cause }
        )
      }
    },
    submit: async (raw: Uint8Array, signatures: readonly string[], options: ReceiptOptions = {}): Promise<Receipt> => {
      const record: PendingTransaction = {
        ...options,
        digest: TransactionDataBuilder.getDigestFromBytes(raw),
        phase: 'submitted',
        include: { ...options.include, effects: true, events: true },
      }
      const { phase: _phase, ...sent } = record
      await journal?.sent({ ...sent, bytes: raw.slice(), signatures: [...signatures] })
      return send_envelope(raw, signatures, record)
    },
  })
}
