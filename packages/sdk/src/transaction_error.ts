// SPDX-License-Identifier: LicenseRef-AresRPG-Source-Available
// © 2026 Sceat — All rights reserved. See LICENSE.

export const readable_transaction_error = (error: unknown): string => {
  const message = error instanceof Error ? error.message : String(error)
  return message.replaceAll(/%([0-9a-f]{2})/gi, (encoded, hex: string) => {
    const byte = Number.parseInt(hex, 16)
    return byte >= 0x20 && byte <= 0x7e ? String.fromCharCode(byte) : encoded
  })
}

/** The Move abort a node reports, in its own words: the code, and the module and function that raised it.
 * One reader for the whole product; every part is a public on-chain name, never player text. */
export const move_abort = (
  error: unknown
): Readonly<{ code: string; package_id: string; module: string; function: string }> | null => {
  const found = /abort code:\s*(\d+),\s*in\s*['"](0x[a-f0-9]+)::([a-z0-9_]+)::([a-z0-9_]+)/i.exec(
    readable_transaction_error(error)
  )
  return found ? { code: found[1]!, package_id: found[2]!, module: found[3]!, function: found[4]! } : null
}

/** The SDK's executed-failure envelope. A digest means the transaction is terminal even when
 * its game effects rolled back; operational callers must journal it instead of retrying. */
export const executed_transaction_digest = (error: unknown): string | null =>
  readable_transaction_error(error).match(/^\[sdk\] transaction (\S+) failed on-chain:/)?.[1] ?? null

/** Travel/cooldown rejection from the world's movement-proof owner. This alone does not permit retry. */
export const world_travel_refusal = (error: unknown): boolean => {
  const message = readable_transaction_error(error)
  return /abort code:\s*305\b/i.test(message) && message.includes('::world::prove_move')
}

/** A receipt-fresh object may reach one resolver before another: the node then reports another version,
 * or no object at all. Only pre-submission failures are retry candidates; a digest-bearing execution is
 * terminal. The executor waits for its own last receipt on that node and resolves once more. */
export const pre_submission_version_race = (error: unknown): boolean => {
  const message = readable_transaction_error(error)
  const stale_input =
    /provided version (?:doesn't|does not) match/i.test(message) ||
    /\bObject 0x[\da-f]+ not found/i.test(message) ||
    /transaction needs to be rebuilt because object .* is unavailable for consumption, current version:/i.test(message)
  return !message.includes('failed on-chain') && message.includes('NOT submitted') && stale_input
}

/** The reference this transaction named is older than the chain's: said by the resolving node before signing,
 * or by the validators that refused the signed bytes. Either way nothing executed, and a fresh read rebuilds it. */
export const pre_submission_stale_owned_ref = (error: unknown): boolean => {
  const message = readable_transaction_error(error)
  const versions =
    message.match(/provided version (?:doesn't|does not) match[^]*?provided:\s*(\d+)\s+actual:\s*(0x[\da-f]+|\d+)/i) ??
    message.match(/version (0x[\da-f]+|\d+) [^]*?is unavailable for consumption, current version: (0x[\da-f]+|\d+)/i)
  return (
    !message.includes('failed on-chain') &&
    message.includes('NOT submitted') &&
    !!versions &&
    BigInt(versions[1]!) < BigInt(versions[2]!)
  )
}

export const pre_submission_close_projection_lag = (error: unknown): boolean => {
  const message = readable_transaction_error(error)
  const close_guard = /::fight::close|::combat::assert_closable/i.test(message)
  return (
    !message.includes('failed on-chain') &&
    message.includes('NOT submitted') &&
    /abort code:\s*1712/i.test(message) &&
    close_guard
  )
}

/** Only errors produced by our unsigned transaction-preparation boundary permit rebuilding a PTB. */
export const pre_submission_failure = (error: unknown): boolean => {
  const message = error instanceof Error ? error.message : ''
  return (
    message.startsWith('[sdk] transaction resolution failed — NOT submitted:') ||
    message.startsWith('[sdk] dry run failed — transaction NOT submitted (zero gas):') ||
    (message.startsWith('[sdk] gas budget exceeded') && message.includes('NOT submitted'))
  )
}

const GAS_BUDGET_REFUSAL = /insufficient.?gas|gas.?budget/i
const refusal_error = (refusal: string): Error =>
  GAS_BUDGET_REFUSAL.test(refusal)
    ? new Error(`[sdk] gas budget exceeded — ${refusal}; NOT submitted`)
    : new Error(`[sdk] dry run failed — transaction NOT submitted (zero gas): ${refusal}`)
export const transaction_resolution_error = (error: unknown): unknown => {
  const message = error instanceof Error ? error.message : String(error)
  if (/^\[sdk\] (?:transaction (?:outcome unknown:|\S+ failed on-chain:)|previous transaction)/.test(message))
    return error
  if (GAS_BUDGET_REFUSAL.test(message)) return refusal_error(message)
  if (message.includes('NOT submitted')) return error
  return new Error(`[sdk] transaction resolution failed — NOT submitted: ${message}`, { cause: error })
}

/** Wallet Standard refusals retain their numeric code through SDK preparation wrappers. */
export const transaction_signature_refused = (error: unknown): boolean => {
  if (!error || typeof error !== 'object') return false
  const value = error as { code?: unknown; cause?: unknown }
  return value.code === 4001 || (value.cause !== error && transaction_signature_refused(value.cause))
}

/**
 * Every wording by which a node, wallet or SDK says the signer cannot pay the fees. One list for the
 * whole product: three copies drifted, and a run out of SUI was reported as a plain failure because
 * only this one missed the node's "insufficient SUI balance".
 */
const GAS_REFUSAL =
  /insufficient.?gas|insufficient(?: SUI)?.?balance|not enough (?:SUI|coins|balance|gas)|no valid gas|gas coin|gasbalancetoolow|unable to select a gas/i
export const gas_refusal = (message: string): boolean => GAS_REFUSAL.test(message)

/** Display classification never authorizes a retry; the executor still owns recovery. */
export const transaction_failure_kind = (error: unknown): 'uncertain' | 'refused' | 'funding' | 'failed' => {
  const message = readable_transaction_error(error)
  if (/^\[sdk\] (?:transaction outcome unknown:|previous transaction|invalid pending transaction)/.test(message))
    return 'uncertain'
  if (transaction_signature_refused(error)) return 'refused'
  if (pre_submission_failure(error) && gas_refusal(message)) return 'funding'
  return 'failed'
}
