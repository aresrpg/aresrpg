// SPDX-License-Identifier: LicenseRef-AresRPG-Source-Available
// © 2026 Sceat — All rights reserved. See LICENSE.
// The resolution cache — the zero-roundtrip law's memory. Two tables:
//   owned  — objectId → {objectId, version, digest}: the EXACT ref an owned/immutable input
//            needs; changes on every touch, so receipts keep it fresh.
//   shared — objectId → {initialSharedVersion}: what a sharedObjectRef needs;
//            initialSharedVersion is STABLE for the object's whole life — learned once (from a
//            receipt that created it, or a hydrate), valid forever.
// RECEIPT-FED over the core-client shapes (gRPC/GraphQL): every executed transaction's
// `effects.changedObjects` carry the fresh state of everything it touched — after one bootstrap
// hydrate, the loop sustains itself with zero reads.

import type { ItemAmountChange } from '@aresrpg/protocol'
import { normalizeSuiObjectId } from '@mysten/sui/utils'

import { event_integer, event_string } from './receipt_decode.ts'

export type OwnedRef = { objectId: string; version: string; digest: string }
export type SharedEntry = { initialSharedVersion: string; version?: string; digest?: string }
export type ResolutionCache = {
  owned: Map<string, OwnedRef>
  shared: Map<string, SharedEntry>
}

/** A core-client ObjectOwner, structurally — only the shared branch matters here. */
type ObjectOwner =
  | {
      $kind?: string
      AddressOwner?: string
      Immutable?: true
      Shared?: { initialSharedVersion?: string | number | bigint }
    }
  | null
  | undefined

type ChangedObject = {
  objectId?: string
  inputState?: string
  inputVersion?: string | number | bigint | null
  inputDigest?: string | null
  inputOwner?: ObjectOwner
  outputState?: string
  outputVersion?: string | number | bigint | null
  outputDigest?: string | null
  outputOwner?: ObjectOwner
  idOperation?: string
}

/** A TransactionResult / SimulateTransactionResult, whatever branch carries the effects. */
type Effects = {
  transactionDigest?: string
  lamportVersion?: string | null
  gasObject?: ChangedObject | null
  changedObjects?: ChangedObject[]
  gasUsed?: {
    computationCost?: string | number | bigint
    storageCost?: string | number | bigint
    storageRebate?: string | number | bigint
  }
  status?: { success?: boolean; error?: { message?: string } | string | null }
}

export type Receipt = {
  $kind?: string
  digest?: string
  Transaction?: {
    digest?: string
    checkpoint?: string | null
    effects?: Effects
    objectTypes?: Record<string, string>
    events?: unknown
  }
  FailedTransaction?: {
    digest?: string
    checkpoint?: string | null
    effects?: Effects
    objectTypes?: Record<string, string>
    events?: unknown
  }
  effects?: Effects
}

/** The digest of a receipt, whatever branch carries it, or null — display paths that can
 *  tolerate absence read this one. */
export const receipt_digest_or_null = (receipt: Receipt): string | null =>
  receipt.Transaction?.digest ?? receipt.FailedTransaction?.digest ?? receipt.digest ?? null

/** The digest of a receipt — THROWS when absent. A receipt with no digest is a broken
 *  transport; handing a caller a made-up id would end up shown to a human as a transaction. */
export const receipt_digest = (receipt: Receipt): string => {
  const digest = receipt_digest_or_null(receipt)
  if (!digest) throw new Error('The transaction receipt carries no digest — refusing to fabricate one.')
  return digest
}

/** The parsed fields of the first receipt event whose type ends with `suffix`, or null —
 *  the door builders read their own emits from here (a receipt tells the client everything
 *  about its OWN action; the server only streams what the client cannot know). */
export const receipt_events = (receipt: Receipt, suffix: string): readonly Record<string, unknown>[] => {
  const visit = (value: unknown): readonly Record<string, unknown>[] => {
    if (!value || typeof value !== 'object') return []
    if (Array.isArray(value)) return value.flatMap(visit)
    const row = value as Record<string, unknown>
    const event_type = String(row.type ?? row.eventType ?? '')
    if (event_type.endsWith(suffix)) {
      const parsed = (row.json ?? row.parsedJson ?? row.data) as Record<string, unknown> | undefined
      return parsed ? [parsed] : []
    }
    return Object.values(row).flatMap(visit)
  }
  // Only the events branches are searched — recursing the whole receipt would let any nested
  // object with a `type` + `json` pair masquerade as an event under a widened `include`.
  return visit(receipt.Transaction?.events ?? receipt.FailedTransaction?.events ?? null)
}

export const receipt_event = (receipt: Receipt, suffix: string): Record<string, unknown> | null =>
  receipt_events(receipt, suffix)[0] ?? null

/** First object CREATED with a receipt type ending in `suffix`, or null. */
export const created_object_id = (receipt: Receipt, suffix: string): string | null => {
  const transaction = receipt.Transaction
  const types = transaction?.objectTypes ?? {}
  const created = transaction?.effects?.changedObjects?.filter(({ idOperation }) => idOperation === 'Created') ?? []
  return (
    created.find(({ objectId }) => typeof objectId === 'string' && types[objectId]?.endsWith(suffix))?.objectId ?? null
  )
}

/** Every live object touched by a successful receipt whose concrete type ends in `suffix`.
 *  Unlike `created_object_id`, this includes existing objects mutated by the transaction. */
export const changed_object_ids = (receipt: Receipt, suffix: string): readonly string[] => {
  const transaction = receipt.Transaction
  const types = transaction?.objectTypes ?? {}
  const ids =
    transaction?.effects?.changedObjects
      ?.filter(
        ({ objectId, idOperation, outputState }) =>
          typeof objectId === 'string' &&
          idOperation !== 'Deleted' &&
          outputState !== 'DoesNotExist' &&
          types[objectId]?.endsWith(suffix)
      )
      .map(({ objectId }) => normalizeSuiObjectId(objectId!)) ?? []
  return Object.freeze([...new Set(ids)])
}

/** A fetched core-client Object (a hydrate row). */
export type FetchedObject = {
  previousTransaction?: string | null
  objectId?: string
  version?: string | number | bigint
  digest?: string
  owner?: ObjectOwner
  type?: string
  balance?: string
  json?: Record<string, unknown> | null
}

/** A fresh, empty cache. Plain data — hold it wherever your state lives. */
export const create_cache = (): ResolutionCache => ({ owned: new Map(), shared: new Map() })

/** The initial shared version out of a core-client ObjectOwner, or undefined. */
const shared_version_of = (owner: ObjectOwner) => owner?.Shared?.initialSharedVersion

const effects_of = (receipt: Receipt | null | undefined): Effects | undefined =>
  receipt?.Transaction?.effects ?? receipt?.FailedTransaction?.effects ?? receipt?.effects

/** The changedObjects rows of a receipt, including the separately exposed gas object. */
const changed_rows = (receipt: Receipt | null | undefined): ChangedObject[] => {
  const effects = effects_of(receipt)
  return effects?.gasObject ? [effects.gasObject, ...(effects.changedObjects ?? [])] : (effects?.changedObjects ?? [])
}

const is_newer = (known: string | undefined, candidate: string | number | bigint | null | undefined): boolean =>
  candidate != null && (known === undefined || BigInt(known) < BigInt(candidate))

const absorb_shared = (
  cache: ResolutionCache,
  object_id: string,
  initial_version: string | number | bigint,
  version?: string | number | bigint | null,
  digest?: string | null
): void => {
  const known = cache.shared.get(object_id)
  if (known && !is_newer(known.version, version)) return
  cache.shared.set(object_id, {
    initialSharedVersion: known?.initialSharedVersion ?? String(initial_version),
    ...(version != null ? { version: String(version) } : {}),
    ...(digest ? { digest } : {}),
  })
}

const absorb_owned = (
  cache: ResolutionCache,
  object_id: string,
  version?: string | number | bigint | null,
  digest?: string | null
): void => {
  if (!version || !digest || !is_newer(cache.owned.get(object_id)?.version, version)) return
  cache.owned.set(object_id, { objectId: object_id, version: String(version), digest })
}

const absorb_change = (cache: ResolutionCache, change: ChangedObject): void => {
  const { objectId, outputState, outputVersion, outputDigest, outputOwner, idOperation } = change
  if (!objectId) return
  const object_id = normalizeSuiObjectId(objectId)
  if (idOperation === 'Deleted' || outputState === 'DoesNotExist') {
    cache.owned.delete(object_id)
    cache.shared.delete(object_id)
    return
  }
  const shared_version = shared_version_of(outputOwner)
  if (shared_version !== undefined) absorb_shared(cache, object_id, shared_version, outputVersion, outputDigest)
  else absorb_owned(cache, object_id, outputVersion, outputDigest)
}

/** A sent transaction that brought no receipt may have consumed the owned inputs it named: their cached
 *  versions are in doubt, so they leave and the next build reads them from the chain again. */
export const forget_owned = (cache: ResolutionCache, object_ids: readonly string[]): ResolutionCache => {
  for (const object_id of object_ids) cache.owned.delete(normalizeSuiObjectId(object_id))
  return cache
}

/** The one write door: fold a transaction result's changed objects into the cache. Stale
 *  versions never regress a newer entry (results can land out of order). Deleted objects
 *  leave. Returns the same cache (the cache IS the store; this is its only writer). */
export const absorb_receipt = (cache: ResolutionCache, receipt: Receipt | null | undefined): ResolutionCache => {
  for (const change of changed_rows(receipt)) absorb_change(cache, change)
  return cache
}

/** Seed one object from a fetched core-client `Object` (a hydrate) — owned or shared, decided
 *  by its owner field. */
export const absorb_object = (cache: ResolutionCache, data: FetchedObject): ResolutionCache => {
  if (!data?.objectId) return cache
  const canonical_id = normalizeSuiObjectId(data.objectId)
  const shared_version = shared_version_of(data.owner)
  if (shared_version !== undefined) absorb_shared(cache, canonical_id, shared_version, data.version, data.digest)
  else absorb_owned(cache, canonical_id, data.version, data.digest)
  return cache
}

/** Freshest known OWNED ref, or undefined. */
export const owned_ref = (cache: ResolutionCache, object_id: string): OwnedRef | undefined =>
  cache.owned.get(normalizeSuiObjectId(object_id))

/** Known SHARED shape ({initialSharedVersion}), or undefined. */
export const shared_ref = (cache: ResolutionCache, object_id: string): SharedEntry | undefined =>
  cache.shared.get(normalizeSuiObjectId(object_id))

export const object_revision = (cache: ResolutionCache, object_id: string): string | null => {
  const id = normalizeSuiObjectId(object_id)
  const ref = cache.owned.get(id) ?? cache.shared.get(id)
  return ref?.version && ref.digest ? `${ref.version}:${ref.digest}` : null
}

/** The certified transaction revision, shared by every output and deletion in one PTB. */
export const receipt_version = (receipt: Receipt): string | null => {
  const native = effects_of(receipt)?.lamportVersion
  if (native) return native
  const version = changed_rows(receipt).reduce((latest, { outputVersion }) => {
    const candidate = BigInt(outputVersion ?? 0)
    return candidate > latest ? candidate : latest
  }, 0n)
  return version > 0n ? String(version) : null
}

/** Exact final quantities from this successful PTB, including destroyed merge sources. */
export const spending_receipt = (
  receipt: Receipt
): Readonly<{ digest: string; inventory_changes: readonly ItemAmountChange[] }> => {
  const rows = receipt_events(receipt, '::item::AmountChanged')
  const version = receipt_version(receipt)
  if (rows.length && version === null) throw new Error('Item receipt has no certified output version')
  const amounts = new Map<string, ItemAmountChange>()
  for (const row of rows) {
    const id = event_string(row, 'item')
    amounts.set(id, Object.freeze({ id, amount: event_integer(row, 'amount'), version: String(version) }))
  }
  return Object.freeze({ digest: receipt_digest(receipt), inventory_changes: Object.freeze([...amounts.values()]) })
}
