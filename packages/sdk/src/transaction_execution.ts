// SPDX-License-Identifier: LicenseRef-AresRPG-Source-Available
// © 2026 Sceat — All rights reserved. See LICENSE.

import { TransactionDataBuilder } from '@mysten/sui/transactions'
import { isValidTransactionDigest } from '@mysten/sui/utils'

import { receipt_digest, type Receipt } from './cache.ts'
import { transaction_resolution_error } from './transaction_error.ts'

export type ReceiptOptions = Readonly<{ include?: object; gas_scope?: string; gas_payer?: string }>
export type PendingTransaction = ReceiptOptions &
  Readonly<{
    digest: string
    phase: 'submitted' | 'visible' | 'recovered'
    /** The last epoch the signed transaction may execute in. Past it, an absent transaction is dead. */
    expires_epoch?: number
  }>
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
export type TransactionStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>
/** Runs `task` while holding the exclusive lock `name` and settles as `task` settles. The holder releases
 * the lock on every settlement; a browser also releases it when the tab that holds it closes.
 * It protects one account's gas and owned-object selection, through signing and submission, across the
 * tabs of one origin: two tabs never resolve and sign at once. It does not protect against another tab's
 * uncertain submission (each tab keeps its own record), another device, or another origin. An external
 * wallet's signing prompt holds the lock until the player answers it. */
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

/** The browser tab retains uncertain submissions across reloads. No signatures or transaction bytes persist. */
export const browser_transaction_storage = (): TransactionStorage | null =>
  typeof window === 'undefined' ? null : window.sessionStorage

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

/** The last epoch these signed bytes may execute in; undefined when they name none. */
export const transaction_expiry = (raw: Uint8Array): number | undefined => {
  try {
    const { expiration } = TransactionDataBuilder.fromBytes(raw)
    const epoch = expiration?.Epoch ?? expiration?.ValidDuring?.maxEpoch
    const last = Number(epoch)
    return epoch !== undefined && epoch !== null && Number.isSafeInteger(last) ? last : undefined
    // eslint-disable-next-line no-silent-failures/no-swallowed-failure -- Bytes this builder cannot read name no expiry: the answer is the data, and the lane then keeps its record as before.
  } catch {
    return undefined
  }
}

/** How long the digest is looked for after validators refused a consumed input, before that refusal is final. */
const CONSUMED_INPUT_CHECK_MS = 5_000
/** What validators answer when an owned input of the signed transaction was already consumed: its version is
 * gone for good, so those bytes can never execute. Null for every other answer. */
export const consumed_input_refusal = (refused: unknown): string | null => {
  const message = refused instanceof Error ? refused.message : typeof refused === 'string' ? refused : ''
  return /needs to be rebuilt because object \S+ version \S+ .*is unavailable for consumption/i.test(message)
    ? message
    : null
}

const decode_pending = (source: string): PendingTransaction => {
  const value = JSON.parse(source) as PendingTransaction
  if (
    !value ||
    typeof value.digest !== 'string' ||
    !isValidTransactionDigest(value.digest) ||
    value.phase !== 'submitted' ||
    (value.include !== undefined && (value.include === null || typeof value.include !== 'object')) ||
    (value.expires_epoch !== undefined && !Number.isSafeInteger(value.expires_epoch))
  )
    throw new Error('[sdk] invalid pending transaction record; refusing to submit')
  if (!(['gas_scope', 'gas_payer'] as const).every((key) => value[key] === undefined || typeof value[key] === 'string'))
    throw new Error('[sdk] invalid pending transaction metadata; refusing to submit')
  return value
}

const verify_receipt = (receipt: Receipt, record: PendingTransaction): Receipt => {
  if (receipt_digest(receipt) !== record.digest) throw new Error('Recovery returned another transaction')
  const result = receipt.Transaction ?? receipt.FailedTransaction ?? {}
  const includes = record.include ?? {}
  const complete = [
    typeof result.effects?.status?.success === 'boolean',
    Array.isArray(result.effects?.changedObjects),
    !Reflect.get(includes, 'events') || Array.isArray(result.events),
    !Reflect.get(includes, 'objectTypes') || (result.objectTypes !== null && typeof result.objectTypes === 'object'),
  ].every(Boolean)
  if (!complete) throw new Error('Recovery omitted required receipt fields')
  return receipt
}

/** One execution boundary: submit once, recover by digest, then feed the ordinary receipt pipeline once. */
export const create_transaction_execution = ({
  core,
  key,
  storage = browser_transaction_storage(),
  lock = browser_transaction_lock() ?? fifo_lock(),
  on_receipt,
  journal,
  response_timeout_ms = RESPONSE_TIMEOUT_MS,
  recovery_timeout_ms = 60_000,
  current_epoch,
}: Readonly<{
  core: ExecutionCore
  key: string
  storage?: TransactionStorage | null
  lock?: TransactionLock
  journal?: TransactionJournal
  on_receipt: (receipt: Receipt, gas_scope?: string, gas_payer?: string) => void
  response_timeout_ms?: number
  recovery_timeout_ms?: number
  /** The chain's epoch now. With it, an unknown outcome ends when its transaction can no longer execute. */
  current_epoch?: () => Promise<number>
}>) => {
  let pending: ExecutionPending | null = null
  let journal_loaded = !journal
  let queued = 0
  // The lane's one name: its per-tab record's storage key and the lock that orders its passes.
  const storage_key = key.toLowerCase()
  const read_pending = (): PendingTransaction | null => {
    const stored = storage?.getItem(storage_key)
    return stored ? decode_pending(stored) : pending
  }
  const load_pending = async (): Promise<ExecutionPending | null> => {
    if (!journal) return read_pending()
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
  /** One digest runs at most once, so the same signed bytes may be sent once more after a lost reply: the
   * chain runs them now or returns what it already ran. A rebuilt transaction is never sent here. */
  const send_again = async (record: ExecutionPending): Promise<Receipt> => {
    const { bytes, signatures = [] } = record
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
  }
  /** A host's second send without a receipt ends the wait: the host is told and reads its state again. */
  const resend = async (record: ExecutionPending): Promise<Receipt | null> => {
    try {
      return await send_again(record)
    } catch (error) {
      console.warn('[sdk] sent twice without a receipt; released', record.digest, error)
      await journal!.released(record)
      pending = null
      return null
    }
  }
  /** Whether the chain is past the last epoch the transaction could execute in. An unreadable epoch proves nothing. */
  const expired = async ({ expires_epoch }: ExecutionPending): Promise<boolean> => {
    if (expires_epoch === undefined || !current_epoch) return false
    try {
      return (await current_epoch()) > expires_epoch
    } catch (error) {
      console.warn('[sdk] the epoch could not be read; the record is kept', error)
      return false
    }
  }
  /** The browser's one resend: the receipt, or what the node answered. Once per transaction: the memory
   * record gives its bytes up before they are sent again. */
  const send_once_more = async (
    record: ExecutionPending
  ): Promise<Readonly<{ receipt: Receipt | null; refused: unknown }>> => {
    const { bytes: _bytes, signatures: _signatures, ...kept } = record
    pending = kept
    try {
      return { receipt: await send_again(record), refused: undefined }
    } catch (error) {
      console.warn('[sdk] sent twice without a receipt; waiting for the digest', record.digest, error)
      return { receipt: null, refused: error }
    }
  }
  /** Why the node gave no receipt is the diagnosis: the last send's own error ends the final error. */
  const last_send = (refused: unknown): string =>
    refused === undefined ? '' : ` (last send: ${refused instanceof Error ? refused.message : String(refused)})`
  /** The record ends without a receipt: the lane is free and the next intent goes on. */
  const release = (record: ExecutionPending, why: string): void => {
    console.warn(why, record.digest)
    storage?.removeItem(storage_key)
    pending = null
  }
  /** A browser holds the signed bytes in memory only, never in storage. While it has them it sends them once
   * more; without a receipt, or after a reload, it waits for the digest and blocks the next intent until it
   * is seen. Two things end that wait with no receipt. Validators that refused a consumed input have not
   * executed the transaction and never can: the caller gets a refusal it may rebuild from. A transaction
   * still absent after its last valid epoch can never execute either: its record is released. */
  const recover = async (record: ExecutionPending, refused?: unknown): Promise<Receipt | null> => {
    if (journal && record.bytes) return resend(record)
    const again = record.bytes ? await send_once_more(record) : { receipt: null, refused }
    if (again.receipt) return again.receipt
    const consumed = consumed_input_refusal(again.refused)
    const dead = consumed === null && (await expired(record))
    const timeout = consumed === null ? (dead ? response_timeout_ms : recovery_timeout_ms) : CONSUMED_INPUT_CHECK_MS
    try {
      const receipt = await bounded_request(
        (signal) => core.waitForTransaction({ digest: record.digest, include: record.include, signal, timeout }),
        timeout
      )
      return verify_receipt(receipt, record)
    } catch (cause) {
      if (consumed !== null) {
        release(record, '[sdk] validators refused a consumed input; released')
        throw transaction_resolution_error(new Error(consumed, { cause }))
      }
      if (!dead)
        throw new Error(
          `[sdk] transaction outcome unknown: ${record.digest}; check this transaction before trying again${last_send(again.refused)}`,
          { cause }
        )
      release(record, '[sdk] transaction expired without executing; released')
      return null
    }
  }
  const accept = async (receipt: Receipt, record: PendingTransaction): Promise<void> => {
    await journal?.settled(receipt, record)
    // Keep recovery evidence until receipt processing succeeds. This callback accounts for failures too.
    on_receipt(receipt, record.gas_scope, record.gas_payer)
    pending = { digest: receipt_digest(receipt), phase: 'visible' }
    storage?.removeItem(storage_key)
  }
  const send_envelope = async (
    raw: Uint8Array,
    signatures: readonly string[],
    record: PendingTransaction
  ): Promise<Receipt> => {
    // Storage failure is a pre-submission refusal, never a reason to send without recovery evidence.
    storage?.setItem(storage_key, JSON.stringify(record))
    // The bytes stay in this memory for the one resend; what is written to storage above never holds them.
    const retained: ExecutionPending = { ...record, bytes: raw.slice(), signatures }
    pending = retained
    const receipt = await bounded_request(
      (signal) =>
        core.executeTransaction({ transaction: raw, signatures: [...signatures], include: record.include, signal }),
      response_timeout_ms
    )
      .then((receipt) => verify_receipt(receipt, record))
      .catch((error: unknown) => {
        console.warn('[sdk] submission response unavailable; recovering transaction', record.digest, error)
        return recover(retained, error)
      })
    if (!receipt) throw new Error(`[sdk] transaction ended without a receipt: ${record.digest}`)
    await accept(receipt, record)
    return receipt
  }
  const recover_pending = async (): Promise<boolean> => {
    const record = await load_pending()
    if (!record || record.phase !== 'submitted') return false
    const receipt = await recover(record)
    if (receipt) await accept(receipt, record)
    // An expired transaction left nothing behind: the lane is simply free again.
    else if (!journal) return false
    // A host with a journal reads its own state again; a browser is told to refresh before its next intent.
    pending = journal ? null : { digest: record.digest, phase: 'recovered' }
    return true
  }
  return Object.freeze({
    /** Reload safety for THIS tab only: none of its own passes is queued, waiting for the lock or running,
     * and its own per-tab record holds no unresolved submission. Another tab's transaction never changes it. */
    is_transaction_idle: (): boolean => journal_loaded && queued === 0 && read_pending()?.phase !== 'submitted',
    /** The lock orders every pass of this account, in this tab and in every other tab. Each pass reads this
     * tab's record and resolves gas only after it holds the lock. The caller keeps the pass's own failure. */
    enqueue: <T>(action: () => Promise<T>): Promise<T> => {
      queued += 1
      return lock(storage_key, action).finally(() => {
        queued -= 1
      })
    },
    recover_pending,
    /** Resolves true when this lane's last receipt was awaited and is now visible on the node. */
    before_next: async (wait_for_visibility?: boolean): Promise<boolean> => {
      const record = await load_pending()
      if (!record) return false
      if (record.phase === 'recovered')
        throw new Error(
          `[sdk] previous transaction recovered: ${record.digest}; refresh your game state before trying again`
        )
      if (record.phase === 'submitted') {
        if (!(await recover_pending())) return false
        // The original caller is gone. Invalidate this session's queued work until fresh state is loaded.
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
      const previous = read_pending()
      if (previous && previous.phase !== 'visible')
        throw new Error(
          `[sdk] transaction outcome unknown: ${previous.digest}; check this transaction before trying again`
        )
      const record: PendingTransaction = {
        ...options,
        digest: TransactionDataBuilder.getDigestFromBytes(raw),
        phase: 'submitted',
        expires_epoch: transaction_expiry(raw),
        include: { ...options.include, effects: true, events: true },
      }
      const { phase: _phase, ...sent } = record
      await journal?.sent({ ...sent, bytes: raw.slice(), signatures: [...signatures] })
      return send_envelope(raw, signatures, record)
    },
  })
}
