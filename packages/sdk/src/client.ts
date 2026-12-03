// SPDX-License-Identifier: LicenseRef-AresRPG-Source-Available
// © 2026 Sceat — All rights reserved. See LICENSE.
// The SDK composes pre-resolved game PTBs; the Sui resolver owns gas payment and budget.

import { KioskClient, TransferPolicyTransaction, type KioskOwnerCap } from '@mysten/kiosk'
import { SuiGraphQLClient, isSuiGraphQLClient } from '@mysten/sui/graphql'
import { SuiGrpcClient } from '@mysten/sui/grpc'
import {
  Transaction,
  type TransactionArgument,
  type TransactionObjectArgument,
  type TransactionPlugin,
} from '@mysten/sui/transactions'
import { fromBase64, normalizeSuiObjectId } from '@mysten/sui/utils'
import type { Signer } from '@mysten/sui/cryptography'

import { DEFAULT_NETWORK, resolve_pins, type Pins } from './pins.ts'
import { DOORS, type DoorArgs } from './doors.gen.ts'
import { PURE_KINDS, bind_doors, type DoorCtx, type Resolvable } from './doors.ts'
import {
  create_cache,
  absorb_receipt,
  absorb_object,
  owned_ref,
  receipt_digest,
  shared_ref,
  type Receipt,
  type FetchedObject,
} from './cache.ts'
import { create_balance_cache } from './balance.ts'
import { kares_coin_type } from './kares_ptb.ts'
import { coin_of, receipt_personal_kiosk_cap, with_kiosk, with_personal_kiosk } from './ptb.ts'
import { create_gas_ledger, gas_mist_from_receipt, log_transaction_receipt } from './gas.ts'
import { GAS_BUDGET_MIST } from './gas_budget.ts'
import {
  bounded_request,
  create_transaction_execution,
  RESPONSE_TIMEOUT_MS,
  type ExecutionCore,
  type TransactionLock,
  type TransactionStorage,
  type TransactionJournal,
} from './transaction_execution.ts'
import { pre_submission_version_race, transaction_resolution_error } from './transaction_error.ts'

export type { Pins }
export * from './ptb.ts'
export * from './cache.ts'
export * from './gas.ts'
export * from './gas_budget.ts'

export type SharedPin = { id: string | null; shared_version: string | null }
const is_shared_pin = (value: unknown): value is Readonly<{ id: string; shared_version: string }> =>
  typeof value === 'object' &&
  value !== null &&
  typeof Reflect.get(value, 'id') === 'string' &&
  typeof Reflect.get(value, 'shared_version') === 'string'

/** Structural Core transport: hydrate, resolve, simulate, execute, and synchronize writes. */
export interface SuiTransport {
  core: {
    getTransaction?: SuiGrpcClient['core']['getTransaction']
    resolveTransactionPlugin: () => TransactionPlugin
    getProtocolConfig?: () => Promise<{
      protocolConfig: { protocolVersion: string; attributes: Record<string, string | null> }
    }>
    getBalance: (input: { owner: string; coinType?: string }) => Promise<{
      balance: { balance: string | bigint; addressBalance?: string | bigint; coinBalance?: string | bigint }
    }>
    getCurrentSystemState: () => Promise<{
      systemState: { epoch: string; referenceGasPrice: string }
    }>
    getChainIdentifier: () => Promise<{ chainIdentifier: string }>
    getReferenceGasPrice: () => Promise<{ referenceGasPrice: string | bigint }>
    listCoins: (input: { owner: string; coinType?: string; limit?: number; cursor?: string | null }) => Promise<{
      objects: FetchedObject[]
      cursor?: string | null
      hasNextPage?: boolean
    }>
    getObjects: (input: {
      objectIds: string[]
      include?: { json?: boolean; previousTransaction?: boolean }
      signal?: AbortSignal
    }) => Promise<{ objects: FetchedObject[] }>
    simulateTransaction: (input: { transaction: Uint8Array; include?: object }) => Promise<Receipt>
    executeTransaction: ExecutionCore['executeTransaction']
    waitForTransaction: ExecutionCore['waitForTransaction']
  }
}

/** Upstream GraphQL and gRPC clients expose the same Core methods through distinct nominal types.
 * Keep that compatibility assertion at this one boundary so callers stay structurally checked. */
/** How long the epoch of a receipt is trusted to end a later transaction: far less than one epoch. */
const EPOCH_TRUST_MS = 60 * 60 * 1_000

export const sui_transport = (client: SuiGraphQLClient | SuiGrpcClient): SuiTransport =>
  client as unknown as SuiTransport

export type SdkNetwork = 'testnet' | 'mainnet'
export type TransactionExecution = Readonly<{
  digest: string
  outcome: 'success' | 'failure'
  gas_mist?: string
}>
export type TransactionSigner = (
  transaction: Transaction,
  before_sign?: () => void
) => Promise<Readonly<{ bytes: string | Uint8Array; signature: string }>>

const signing_method =
  (signer: Signer | undefined, callback: TransactionSigner | undefined): TransactionSigner =>
  (tx, before_sign) => {
    if (signer) return tx.sign({ signer })
    if (callback) return callback(tx, before_sign)
    throw new Error('[sdk] execute needs a signer')
  }

const require_write_transport = (client: SuiTransport): void => {
  if (isSuiGraphQLClient(client))
    throw new Error('[sdk] writes require a gRPC client or rpc_url for complete transaction receipts')
}

export type SdkOptions = {
  /** injected transport for tests and existing callers */
  client?: SuiTransport
  /** zkLogin keypair, wallet adapter…; execute needs it */
  signer?: Signer
  /** connected owner when execution uses externally signed bytes */
  address?: string
  /** Wallet Standard adapter. The SDK remains the sole transaction lifecycle owner. */
  sign_transaction?: TransactionSigner
  /** pins.json key */
  network?: SdkNetwork
  /** constructs a read-only GraphQL transport when client is omitted */
  graphql_url?: string
  /** Sui gRPC endpoint for resolution, submission, and complete receipt recovery */
  rpc_url?: string
  /** override for tests/local publishes; defaults to the current deployment */
  pins?: Pins
  /** optional explicit budget in MIST; `'estimate'` lets the Sui resolver price the
   *  transaction itself (variable-cost batches); otherwise the game-door default applies */
  gas_budget?: bigint | 'estimate'
  transaction_storage?: TransactionStorage | null
  /** orders this account's lane; defaults to the browser's Web Locks across tabs, else an in-memory FIFO */
  transaction_lock?: TransactionLock
  transaction_journal?: TransactionJournal
}

/**
 * The game client's one write surface: `sdk.tx()` opens a Transaction, `sdk.doors.<door>(tx, args)`
 * composes calls, `sdk.execute(tx)` simulates, signs, submits once and absorbs the receipt.
 * A bare object id resolves from the cache (shared or exact owned ref); an unknown id THROWS.
 * Hydrate first or pass a full ref: a build never reads over RPC.
 */
export function SDK({
  client,
  signer,
  address,
  sign_transaction,
  network = DEFAULT_NETWORK,
  graphql_url,
  rpc_url,
  pins: supplied_pins,
  gas_budget,
  transaction_storage,
  transaction_lock,
  transaction_journal,
}: SdkOptions = {}) {
  const pins = resolve_pins(network, supplied_pins)
  const sui_client =
    client ??
    (rpc_url
      ? sui_transport(new SuiGrpcClient({ network, baseUrl: rpc_url }))
      : graphql_url
        ? sui_transport(new SuiGraphQLClient({ network, url: graphql_url }))
        : null)
  if (!sui_client)
    throw new Error('[sdk] SDK({ client }), SDK({ rpc_url }), or SDK({ graphql_url }) needs a chain transport')
  // On-chain type arguments name types by their FIRST-publish package address forever;
  // pins.package / pins.math_package follow the latest upgrade's package object and are
  // move-call targets only. Raw reads — the pins proxy fails fast on missing pins.
  const defining_package = (key: 'package' | 'math_package'): string | null => {
    const original = pins[`${key}_original`]
    if (typeof original === 'string' && original) return original
    const latest = pins[key]
    return typeof latest === 'string' && latest ? latest : null
  }
  const game_type_package = defining_package('package')
  const math_type_package = defining_package('math_package')
  // the kiosk client rides the same transport (structurally identical at the core seam)
  const kiosk_client = new KioskClient({
    client: sui_client as ConstructorParameters<typeof KioskClient>[0]['client'],
    network,
  })
  // The `kiosk_package` pin upgrades Mysten's kiosk rules lineage. Calls must target the pin (one
  // lineage version per transaction); owned-object type filters must use the defining version.
  const { kiosk_package } = pins
  const kiosk_transaction_client =
    typeof kiosk_package === 'string' && kiosk_package
      ? new KioskClient({
          client: sui_client as ConstructorParameters<typeof KioskClient>[0]['client'],
          network,
          packageIds: { personalKioskRulePackageId: kiosk_package },
        })
      : kiosk_client
  const cache = create_cache()
  const pure_inputs = new WeakMap<Transaction, Map<string, TransactionArgument>>()
  const sender = address ?? signer?.toSuiAddress() ?? null
  const sign = signing_method(signer, sign_transaction)
  const gas_ledger = create_gas_ledger({ address: sender, network })
  const transaction_listeners = new Set<(execution: TransactionExecution) => void>()
  const balance = create_balance_cache({
    get_balance: async (owner) => {
      if (!sui_client.core.getBalance) throw new Error('[sdk] transport does not support balance reads')
      const result = await sui_client.core.getBalance({ owner })
      return BigInt(result.balance.balance)
    },
  })
  // ── transaction factory + game-object resolver ────────────────────────────────────
  const create_transaction = (): Transaction => {
    const transaction = new Transaction()
    const { math_package } = pins
    if (typeof math_package === 'string' && math_package)
      transaction.moveCall({ target: `${math_package}::aresrpg::aresrpg` })
    return transaction
  }
  const resolve = (tx: Transaction, value: Resolvable, mutable: boolean): TransactionObjectArgument => {
    if (typeof value !== 'string') {
      // already an in-PTB argument (a result, a resolved input) or an explicit ref object
      if ('objectId' in value && 'digest' in value) return tx.objectRef(value)
      if ('objectId' in value && 'initialSharedVersion' in value) return tx.sharedObjectRef({ mutable, ...value })
      return value as TransactionObjectArgument
    }
    const shared = shared_ref(cache, value)
    if (shared)
      return tx.sharedObjectRef({ objectId: value, initialSharedVersion: shared.initialSharedVersion, mutable })
    const owned = owned_ref(cache, value)
    if (owned) return tx.objectRef(owned)
    throw new Error(
      `[sdk] unresolved object ${value} — hydrate it first (sdk.hydrate([id])) or pass a full ref; the SDK never resolves over RPC inside a build`
    )
  }
  const intern_pure = (
    tx: Transaction,
    type: string,
    value: unknown,
    create: () => TransactionArgument
  ): TransactionArgument => {
    const values = pure_inputs.get(tx) ?? new Map<string, TransactionArgument>()
    if (!pure_inputs.has(tx)) pure_inputs.set(tx, values)
    const encoded = JSON.stringify(value, (_key, entry) => (typeof entry === 'bigint' ? `${entry}n` : entry))
    const key = `${type}:${encoded}`
    const existing = values.get(key)
    if (existing) return existing
    const input = create()
    values.set(key, input)
    return input
  }
  const ctx: DoorCtx = {
    pins: new Proxy(pins, {
      get(target, key) {
        if (typeof key !== 'string') return Reflect.get(target, key)
        const value = target[key]
        if (!value) throw new Error(`[sdk] missing pin "${key}" — pins.json carries no id for it on this network`)
        return value
      },
    }),
    game_type_package,
    math_type_package,
    obj: resolve,
    pin: (tx, key, mutable) => {
      const entry = pins[key]
      if (!is_shared_pin(entry))
        throw new Error(`[sdk] missing pin "${key}" — pins.json carries no id for it on this network`)
      return tx.sharedObjectRef({
        objectId: String(entry.id),
        initialSharedVersion: String(entry.shared_version),
        mutable,
      })
    },
    receiving: (tx, value) => {
      const ref = typeof value === 'string' ? owned_ref(cache, value) : value
      if (!ref || !('objectId' in ref) || !('digest' in ref))
        throw new Error(
          `[sdk] unresolved receiving object ${typeof value === 'string' ? value : ''} — hydrate it first or pass {objectId, version, digest}`
        )
      return tx.receivingRef(ref)
    },
    pure: {
      ...(Object.fromEntries(
        PURE_KINDS.map((type) => [
          type,
          (tx: Transaction, value: never) => intern_pure(tx, type, value, () => tx.pure[type](value)),
        ])
      ) as Omit<DoorCtx['pure'], 'option' | 'vector'>),
      option: (tx, type, value) =>
        intern_pure(tx, `option:${type}`, value, () => tx.pure.option(type as never, value as never)),
      vector: (tx, type, value) =>
        intern_pure(tx, `vector:${type}`, value, () => tx.pure.vector(type as never, [...value] as never)),
    },
  }

  const bound_doors = bind_doors<DoorArgs>(DOORS, ctx)

  // ── the ONE sanctioned roundtrip: seed object refs. Sui cold-resolves gas. ─────────────
  const hydrate_objects = async (ids: readonly string[]): Promise<void> => {
    const groups = Array.from({ length: Math.ceil(ids.length / 50) }, (_, index) =>
      ids.slice(index * 50, index * 50 + 50)
    )
    const results = await Promise.all(groups.map((object_ids) => sui_client.core.getObjects({ objectIds: object_ids })))
    for (const { objects } of results) for (const row of objects) absorb_object(cache, row)
  }

  const hydrate = async (ids: readonly string[] = []) => {
    await hydrate_objects(ids)
    return cache
  }

  /** Fetch only ids the cache does not know. A missing object is an answer, not a throw. */
  const hydrate_unknown = async (ids: readonly string[]) => {
    const unknown = [...new Set(ids)].filter((id) => !owned_ref(cache, id) && !shared_ref(cache, id))
    if (unknown.length) await hydrate_objects(unknown)
    return cache
  }

  // A failure arrives as the FailedTransaction branch or as `success: false` inside Transaction.
  const failure_of = (result: Receipt): string | null => {
    const failed =
      result?.FailedTransaction ??
      (result?.$kind === 'FailedTransaction' ? (result as { effects?: { status?: unknown } }) : null)
    const effects = (failed ?? result?.Transaction ?? result)?.effects as
      { status?: { success?: boolean; error?: { message?: string } | string | null } } | undefined
    const status = effects?.status
    if (!failed && status?.success !== false) return null
    const error = status?.error
    if (error && typeof error === 'object') return error.message ?? JSON.stringify(error)
    return error ?? JSON.stringify('unknown')
  }

  const current_epoch = async (): Promise<number> =>
    Number((await sui_client.core.getCurrentSystemState()).systemState.epoch)
  // The epoch of this lane's last receipt. For an hour it is at most one epoch old, which the margin of one
  // epoch in the expiry covers; an older reading is not trusted.
  let seen_epoch: Readonly<{ epoch: number; at_ms: number }> | null = null
  const fresh_epoch = (): number | null =>
    seen_epoch && Date.now() - seen_epoch.at_ms < EPOCH_TRUST_MS ? seen_epoch.epoch : null
  const remember_epoch = (receipt: Receipt): void => {
    const epoch = Number((receipt?.Transaction ?? receipt?.FailedTransaction)?.epoch ?? Number.NaN)
    if (Number.isSafeInteger(epoch)) seen_epoch = { epoch, at_ms: Date.now() }
  }

  // The resolver selects gas and simulates before signing; never pin gas from a prior receipt.
  // Executed failures never retry. Variable-cost actions opt into the resolver's estimated budget.
  const prepare_transaction = async (
    tx: Transaction,
    sender_address: string,
    { budget = gas_budget }: { budget?: bigint | 'estimate' } = {}
  ) => {
    tx.setSenderIfNotSet(sender_address)
    if (budget !== 'estimate') tx.setGasBudgetIfNotSet(budget ?? GAS_BUDGET_MIST)
    try {
      // Nothing is signed or sent yet: a node that never answers ends here, and the caller may try again.
      await bounded_request(() => tx.build({ client: sui_client as never }), RESPONSE_TIMEOUT_MS)
      // A transaction gets an end, unless the resolver already gave it one: if it never executes, it stops
      // being a possibility and its lane is released instead of blocked for good. The epoch comes from this
      // lane's own receipts, so a write stays one round; without a fresh one the transaction has no end.
      const { expiration } = tx.getData()
      const last_epoch = fresh_epoch()
      if ((!expiration || expiration.$kind === 'None') && last_epoch !== null)
        tx.setExpiration({ Epoch: last_epoch + 1 })
    } catch (error) {
      throw transaction_resolution_error(error)
    }
  }

  // A kiosk created by this session's own certified receipt. Ownership listings can lag behind it.
  let created_personal_kiosk: KioskOwnerCap | null = null
  const remember_created_kiosk = (receipt: Receipt): void => {
    if (failure_of(receipt) === null) created_personal_kiosk ??= receipt_personal_kiosk_cap(receipt)
  }
  const execution = create_transaction_execution({
    core: sui_client.core,
    key: `aresrpg:transaction:${network}:${sender}`,
    storage: transaction_storage,
    lock: transaction_lock,
    journal: transaction_journal,
    current_epoch,
    on_receipt: (receipt, gas_scope, gas_payer = sender ?? undefined) => {
      log_transaction_receipt(receipt)
      if (gas_payer === sender) {
        gas_ledger.record(receipt)
        if (gas_scope) gas_ledger.tag(receipt, gas_scope)
      }
      if (sender) balance.invalidate(sender)
      absorb_receipt(cache, receipt)
      remember_epoch(receipt)
      remember_created_kiosk(receipt)
      const execution: TransactionExecution = {
        digest: receipt_digest(receipt),
        outcome: failure_of(receipt) === null ? 'success' : 'failure',
        ...(gas_mist_from_receipt(receipt) === null ? {} : { gas_mist: gas_mist_from_receipt(receipt)!.toString() }),
      }
      for (const listener of transaction_listeners) {
        try {
          listener(execution)
        } catch (error) {
          console.error('Transaction observer failed.', error)
        }
      }
    },
  })
  const execute_signed = async (
    bytes: string | Uint8Array,
    signature: string,
    options: { include?: object; gas_scope?: string } = {}
  ) => {
    const raw = typeof bytes === 'string' ? fromBase64(bytes) : bytes
    const receipt = await execution.submit(raw, [signature], options)
    const failure = failure_of(receipt)
    if (failure !== null) {
      throw new Error(`[sdk] transaction ${receipt_digest(receipt)} failed on-chain: ${failure}`)
    }
    return receipt
  }
  const simulate = async (
    tx: Transaction,
    { budget = gas_budget, include }: { budget?: bigint | 'estimate'; include?: object } = {}
  ): Promise<Receipt> => {
    if (!sender) throw new Error('[sdk] simulate needs an address')
    await prepare_transaction(tx, sender, { budget })
    const bytes = await tx.build()
    return sui_client.core.simulateTransaction({ transaction: bytes, include: { effects: true, ...include } })
  }
  const execute_now = async (
    tx: Transaction,
    {
      budget = gas_budget,
      include,
      gas_scope,
      before_sign,
    }: { budget?: bigint | 'estimate'; include?: object; gas_scope?: string; before_sign?: () => void } = {}
  ) => {
    if (!sender) throw new Error('[sdk] execute needs an address')
    require_write_transport(sui_client)
    // Unresolved gas forces checked Core simulation; pre-resolved writes retain the ledger barrier.
    await execution.before_next(tx.getData().gasData.payment !== null)
    try {
      await prepare_transaction(tx, sender, { budget })
    } catch (error) {
      // The resolving node may not hold this lane's last receipt yet. Nothing is signed: wait for that
      // receipt there and resolve once more. A version that came from elsewhere has no receipt to wait
      // for here: the SDK owns no timer, so that timing stays with the caller.
      if (!pre_submission_version_race(error) || !(await execution.before_next(true))) throw error
      await prepare_transaction(tx, sender, { budget })
    }
    let signed: Awaited<ReturnType<TransactionSigner>>
    try {
      before_sign?.()
      signed = await sign(tx, before_sign)
    } catch (error) {
      throw transaction_resolution_error(error)
    }
    return execute_signed(signed.bytes, signed.signature, { include, gas_scope })
  }

  const execute = (tx: Transaction, options: Readonly<Parameters<typeof execute_now>[1]> = {}): Promise<Receipt> =>
    execution.enqueue(() => execute_now(tx, options))

  const execute_personal_kiosk = async (
    tx: Transaction,
    cap: KioskOwnerCap | null,
    options: { budget?: bigint | 'estimate' } = {}
  ) => {
    // objectTypes always rides: callers fold their own minted/touched items from it
    const receipt = await execute(tx, { ...options, include: { objectTypes: true } })
    const kiosk_cap = cap ?? receipt_personal_kiosk_cap(receipt)
    if (!kiosk_cap)
      throw new Error(
        `[sdk] transaction ${receipt_digest(receipt)} created no reusable PersonalKioskCap in its receipt.`
      )
    return Object.freeze({ receipt, kiosk_cap })
  }

  return {
    network,
    pins,
    game_type_package,
    math_type_package,
    cache,
    sui_client,
    hydrate,
    hydrate_unknown,
    get_owned_kiosks: (address: string, pagination?: Parameters<KioskClient['getOwnedKiosks']>[0]['pagination']) =>
      kiosk_client.getOwnedKiosks({ address, pagination }),
    get_kiosk: (id: string, options?: Parameters<KioskClient['getKiosk']>[0]['options']) =>
      kiosk_client.getKiosk({ id, options }),
    get_owned_transfer_policies: (address: string) => kiosk_client.getOwnedTransferPolicies({ address }),
    transfer_policy_transaction: (transaction: Transaction, rule_package?: string) =>
      new TransferPolicyTransaction({
        kioskClient: rule_package
          ? new KioskClient({
              client: sui_client as ConstructorParameters<typeof KioskClient>[0]['client'],
              network,
              packageIds: {
                royaltyRulePackageId: rule_package,
                kioskLockRulePackageId: rule_package,
                personalKioskRulePackageId: rule_package,
              },
            })
          : kiosk_client,
        transaction,
      }),
    simulate,
    /** Freshest known owned ref (receipt-fed), or undefined. */
    ref: (object_id: string) => owned_ref(cache, object_id),
    tx: create_transaction,
    door_context: ctx,
    doors: bound_doors,
    execute,
    is_transaction_idle: execution.is_transaction_idle,
    recover_pending_transaction: () => execution.enqueue(execution.recover_pending),
    synchronize_transactions: (): Promise<void> => execution.enqueue(async () => void (await execution.before_next())),
    execute_personal_kiosk,
    read_sui_balance_snapshot: () => balance.read_snapshot(sender ?? ''),
    read_sui_balance: () => balance.read(sender ?? ''),
    read_kares_balance: async (): Promise<bigint | null> => {
      if (!sender) throw new Error('[sdk] balance reads need an address')
      if (!pins.kares_coin_type) return null
      const coin_type = kares_coin_type(pins.kares_coin_type)
      const result = await sui_client.core.getBalance({ owner: sender, coinType: coin_type })
      return BigInt(result.balance.balance)
    },
    gas_spent_24h: gas_ledger.spent_24h,
    created_personal_kiosk: (): KioskOwnerCap | null => created_personal_kiosk,
    on_transaction: (listener: (execution: TransactionExecution) => void): (() => void) => {
      transaction_listeners.add(listener)
      return () => {
        transaction_listeners.delete(listener)
      }
    },
    tag_gas: gas_ledger.tag,
    with_owner_kiosk: <T>(tx: Transaction, cap: KioskOwnerCap | null, compose: Parameters<typeof with_kiosk<T>>[3]) => {
      if (!cap) throw new Error('No owned kiosk cap is available for this transaction.')
      return with_kiosk(tx, kiosk_transaction_client, cap, compose)
    },
    with_personal_kiosk: <T>(
      tx: Transaction,
      cap: KioskOwnerCap | null,
      compose: Parameters<typeof with_personal_kiosk<T>>[3]
    ) => with_personal_kiosk(tx, kiosk_transaction_client, cap, compose),
    coin_of,
  }
}
export type Sdk = ReturnType<typeof SDK>
