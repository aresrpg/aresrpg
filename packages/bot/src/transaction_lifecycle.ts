// SPDX-License-Identifier: LicenseRef-AresRPG-Source-Available
// © 2026 Sceat — All rights reserved. See LICENSE.
import type { TransactionJournal, Receipt } from '@aresrpg/sdk/transaction-execution'
import { receipt_digest } from '@aresrpg/sdk/cache'
import { gas_mist_from_receipt } from '@aresrpg/sdk'

import { assert_run_admission } from './behavior_control.ts'
import { settled_market_receipts } from './market_recovery.ts'
import { settled_fight_replays } from './fight_runtime.ts'
import { run_key, run_keys } from './run_ref.ts'
import type { BehaviorRun } from './behavior_script.ts'
import { charge_run, tally_command } from './behavior_tally.ts'
import { assert_lease, type Command, type Envelope, type Lane } from './control.ts'
import { assert_live_grant, type Bot, type BotConfig, type Grant } from './model.ts'
import type { ControlStore, ControlTransaction } from './store.ts'

export type JournalBinding = Readonly<{ command: Command; actor_id: string; fence: number }>
const as_json = (value: unknown) =>
  JSON.stringify(value, (_key, item: unknown) => (typeof item === 'bigint' ? String(item) : item))

/** `admit` is the one check before a signature: the wallet is not paused, its access is live, this
 * process still owns it and this command holds the signing slot. */
export type TransactionLifecycle = TransactionJournal & Readonly<{ admit: () => Promise<void> }>
/** The sent envelope and the commands live only in this process's memory. */
export const create_transaction_lifecycle = (
  store: ControlStore,
  config: BotConfig,
  binding: () => JournalBinding,
  now = Date.now
): TransactionLifecycle => {
  const current = () => bound_transaction_lifecycle(store, config, binding(), now)
  return {
    read: () => current().read(),
    admit: () => current().admit(),
    sent: (record) => current().sent(record),
    released: (record) => current().released(record),
    settled: (receipt, record) => current().settled(receipt, record),
  }
}

const bound_transaction_lifecycle = (
  store: ControlStore,
  config: BotConfig,
  binding: JournalBinding,
  now = Date.now
): TransactionLifecycle => {
  const { command, actor_id, fence } = binding
  const keys = [
    command.lane_key,
    `command:${command.id}`,
    `grant:${command.grant_id}`,
    `bot:${command.bot_id}`,
    ...run_keys(command),
  ]
  const lane_for = async (tx: ControlTransaction) =>
    assert_lease(await tx.get<Lane>(command.lane_key), actor_id, fence, now())
  const authorize = async (tx: ControlTransaction) => {
    const lane = await lane_for(tx)
    const grant = await tx.get<Grant>(`grant:${command.grant_id}`)
    const current = await tx.get<Command>(`command:${command.id}`)
    if (!grant || !current || !['accepted', 'executing'].includes(current.status)) throw new Error('command_not_active')
    assert_live_grant(config, grant, await tx.get<Bot>(`bot:${command.bot_id}`), now())
    if ([lane.needs_resync, lane.observed_at + config.observation_freshness_ms <= now()].some(Boolean))
      throw new Error('needs_resync')
    if ([lane.paused, lane.active_command !== command.id, !grant.scopes.includes('bot:play')].some(Boolean))
      throw new Error('execution_not_authorized')
    await assert_run_admission(tx, command, lane)
    return { lane, grant }
  }
  return {
    admit: () =>
      store.transaction(keys, async (tx) => {
        await authorize(tx)
      }),
    read: async () => {
      const lane = assert_lease(await store.read<Lane>(command.lane_key), actor_id, fence, now())
      const { pending } = lane
      if (!pending) return null
      const { digest, signatures, include, gas_scope, gas_payer } = pending
      const bytes = new Uint8Array(Buffer.from(pending.bytes, 'base64'))
      return { digest, bytes, signatures, include, gas_scope, gas_payer }
    },
    /** The one write before the bytes leave: from here the command may have executed. */
    sent: async (record) => {
      await store.transaction(keys, async (tx) => {
        const { lane, grant } = await authorize(tx)
        if (lane.pending) throw new Error('unresolved_envelope')
        const pending: Envelope = {
          command_id: command.id,
          grant_id: grant.id,
          digest: record.digest,
          bytes: Buffer.from(record.bytes).toString('base64'),
          signatures: [...record.signatures],
          include: record.include,
          gas_scope: record.gas_scope,
          gas_payer: record.gas_payer,
        }
        await tx.put(command.lane_key, { ...lane, pending })
        await tx.put(`command:${command.id}`, { ...command, status: 'executing' })
      })
    },
    /** Sent twice and no receipt came back. The command fails with that fact and the wallet reads the game
     * again: what the action changed, if it ran, is observed, never assumed. */
    released: async (record) =>
      store.transaction(keys, async (tx) => {
        const lane = await lane_for(tx)
        if (lane.pending?.digest !== record.digest) return
        const current = await tx.get<Command>(`command:${command.id}`)
        if (current)
          await tx.put(`command:${command.id}`, {
            ...current,
            status: 'failed',
            error: 'executed_without_receipt',
            ended_at: now(),
            result: { digest: record.digest },
          })
        await tx.put(command.lane_key, { ...lane, pending: null, active_command: null, needs_resync: true })
      }),
    settled: async (receipt, record) => {
      const digest = receipt_digest(receipt)
      if (digest !== record.digest) throw new Error('receipt_digest_mismatch')
      const lane = assert_lease(await store.read<Lane>(command.lane_key), actor_id, fence, now())
      const { pending } = lane
      const command_key = `command:${pending?.command_id ?? command.id}`
      // The settled command may be another one than the bound one: its run is charged in the same commit.
      const settling = await store.read<Command>(command_key)
      await settle_envelope(
        store,
        [...keys, `grant:${pending?.grant_id ?? command.grant_id}`, command_key, ...run_keys(settling ?? {})],
        command_key,
        command.lane_key,
        actor_id,
        fence,
        receipt,
        now()
      )
    },
  }
}

const settle_envelope = async (
  store: ControlStore,
  keys: readonly string[],
  command_key: string,
  lane_key: string,
  actor_id: string,
  fence: number,
  receipt: Receipt,
  now: number
) =>
  store.transaction(keys, async (tx) => {
    const digest = receipt_digest(receipt)
    const lane = assert_lease(await tx.get<Lane>(lane_key), actor_id, fence, now)
    // The receipt is carried by its command; a second delivery of the same receipt is a no-op.
    if (settled_with(await tx.get<Command>(command_key), digest)) return
    const { pending } = lane
    if (!pending || pending.digest !== digest) throw new Error('receipt_envelope_mismatch')
    const grant = await tx.get<Grant>(`grant:${pending.grant_id}`)
    const command = await tx.get<Command>(`command:${pending.command_id}`)
    const net_gas = gas_mist_from_receipt(receipt)
    if (!grant || !command || net_gas === null) throw new Error('receipt_settlement_incomplete')
    const outcome = receipt_outcome(receipt)
    await tx.put(`command:${command.id}`, {
      ...command,
      ...outcome,
      ended_at: now,
      receipt: JSON.parse(as_json(receipt)),
      result: { digest, gas_mist: String(net_gas), success: outcome.status === 'completed' },
    })
    await charge_signer(tx, { ...command, receipt }, net_gas, outcome.status === 'completed')
    const settled = settled_lane(lane, command, receipt, outcome.status === 'completed')
    await tx.put(lane_key, { ...settled, fees_mist: String(BigInt(lane.fees_mist ?? 0) + net_gas) })
  })

/** A settled receipt is folded into the run that signed it once, here: its fee, which a failed execution
 * paid too, and what a completed one gave. A tree accepted since then is another run with its own tally. */
const charge_signer = async (tx: ControlTransaction, command: Command, net_gas: bigint, completed: boolean) => {
  if (!command.run_id) return
  const key = run_key(command.run_id)
  const run = await tx.get<BehaviorRun>(key)
  if (!run || run.revision !== command.behavior_binding?.revision) return
  const charged = charge_run(run, net_gas)
  await tx.put(key, completed ? tally_command(charged, command) : charged)
}

const settled_with = (command: Command | null, digest: string) =>
  Boolean(command?.receipt && receipt_digest(command.receipt) === digest)
const settled_lane = (lane: Lane, command: Command, receipt: Receipt, completed: boolean): Lane => {
  return {
    ...lane,
    fight_replays: settled_fight_replays(lane, command, receipt, completed),
    catalogue_receipts: settled_market_receipts(lane, command, receipt),
    reconciliation_command: completed ? command.id : lane.reconciliation_command,
    pending: null,
    active_command: null,
    needs_resync: completed || lane.needs_resync,
  }
}

const receipt_outcome = (receipt: Receipt): Readonly<{ status: 'completed' | 'failed'; error?: string }> => {
  const result = [receipt.FailedTransaction, receipt.Transaction, receipt].find((value) => value !== undefined)!
  const status = result.effects?.status
  if (!status || typeof status.success !== 'boolean') throw new Error('receipt_outcome_missing')
  if (status.success) return { status: 'completed' }
  const failure = status.error
  const error = typeof failure === 'string' ? failure : (failure?.message ?? 'chain_execution_failed')
  return { status: 'failed', error }
}
