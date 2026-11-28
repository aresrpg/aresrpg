// SPDX-License-Identifier: LicenseRef-AresRPG-Source-Available
// © 2026 Sceat — All rights reserved. See LICENSE.
// The transaction lifecycle: the one check before a signature, the sent envelope, its gas, its certified
// outcome, a release without a receipt and the reconciliation that frees the wallet's signing slot.
import { expect, test } from 'bun:test'
import type { CharacterRow } from '@aresrpg/protocol'
import type { Receipt } from '@aresrpg/sdk/cache'
import { TransactionDataBuilder } from '@mysten/sui/transactions'

import { action_projected, reconcile_action } from '../src/action_reconciliation.ts'
import { empty_snapshot } from '../src/actor_snapshot.ts'
import { create_control_service, empty_lane, lane_key_for, type Command, type Lane } from '../src/control.ts'
import type { Grant } from '../src/model.ts'
import { record_command_failure } from '../src/run_runtime.ts'
import { create_transaction_lifecycle } from '../src/transaction_lifecycle.ts'

import { fixture_bot, fixture_config, grant_of, memory_store, put } from './fixture.ts'

const ledger = async (bytes = new Uint8Array([1, 2, 3]), patch: Partial<Command> = {}) => {
  const store = memory_store()
  const lane_key = lane_key_for(fixture_bot)
  const grant = grant_of(fixture_bot, { client_id: 'fixture-client' })
  const command: Command = {
    id: 'command',
    grant_id: grant.id,
    bot_id: fixture_bot.id,
    lane_key,
    fingerprint: 'fixture',
    kind: 'fight_turn',
    payload: {},
    status: 'accepted',
    ...patch,
  }
  await put(store, `bot:${fixture_bot.id}`, fixture_bot)
  await put(store, 'grant:grant', grant)
  await put(store, 'command:command', command)
  await put(store, lane_key, {
    ...empty_lane(fixture_bot),
    actor_id: 'actor',
    fence: 1,
    lease_until: 10000,
    observed_at: 1000,
    needs_resync: false,
    active_command: command.id,
    latest_command: command.id,
  })
  const journal = create_transaction_lifecycle(
    store,
    fixture_config,
    () => ({ command, actor_id: 'actor', fence: 1 }),
    () => 1000
  )
  const digest = TransactionDataBuilder.getDigestFromBytes(bytes)
  const signed = { digest, bytes, signatures: ['fixture-signature-not-usable'] }
  const record = { digest, phase: 'submitted' as const }
  const lane = async () => (await store.read<Lane>(lane_key))!
  const stored = async () => (await store.read<Command>('command:command'))!
  const binding = { command, actor_id: 'actor', fence: 1 }
  return { store, grant, command, journal, signed, record, lane_key, lane, stored, binding }
}
const receipt_of = (
  digest: string,
  success: boolean,
  rebate = '2',
  error: unknown = { message: 'fixture Move abort' }
): Receipt => {
  const result = {
    digest,
    effects: {
      status: { success, error },
      gasUsed: { computationCost: '20', storageCost: '5', storageRebate: rebate },
    },
  }
  return (success ? { Transaction: result } : { FailedTransaction: result }) as Receipt
}

test('S20 one check gates the signature and one record holds what was sent: a pause, a takeover or a second envelope is refused', async () => {
  const f = await ledger()
  await f.journal.admit()
  const lane = await f.lane()
  await put(f.store, f.lane_key, { ...lane, paused: true })
  await expect(f.journal.admit()).rejects.toThrow('execution_not_authorized')
  await expect(f.journal.sent(f.signed)).rejects.toThrow('execution_not_authorized')
  await put(f.store, f.lane_key, { ...lane, actor_id: 'takeover', fence: 2 })
  await expect(f.journal.sent(f.signed)).rejects.toThrow('actor_fenced')
  expect([(await f.lane()).pending, (await f.stored()).status]).toEqual([null, 'accepted'])
  await put(f.store, f.lane_key, lane)
  await f.journal.sent(f.signed)
  expect([await f.store.read<Grant>('grant:grant'), (await f.stored()).status]).toEqual([f.grant, 'executing'])
  expect(await f.journal.read()).toEqual({
    digest: f.signed.digest,
    bytes: f.signed.bytes,
    signatures: f.signed.signatures,
    include: undefined,
    gas_scope: undefined,
    gas_payer: undefined,
  })
  await expect(f.journal.sent(f.signed)).rejects.toThrow('unresolved_envelope')
  await put(f.store, f.lane_key, { ...(await f.lane()), actor_id: 'other', fence: 2 })
  await expect(f.journal.read()).rejects.toThrow('actor_fenced')
  // Two pods and two bot ids of one address share one signing lease.
  const control = create_control_service(f.store, fixture_config, 1000, () => 1000)
  await put(f.store, f.lane_key, lane)
  await expect(control.acquire({ ...fixture_bot, id: 'other-logical-bot' }, 'other-actor', 1000)).rejects.toThrow(
    'actor_owned'
  )
})

test('S23 an incomplete outcome rolls back; a negative net rebate is kept; a settled command is told without its receipt', async () => {
  const f = await ledger()
  await f.journal.sent(f.signed)
  const incomplete = {
    Transaction: {
      digest: f.signed.digest,
      effects: { gasUsed: { computationCost: '20', storageCost: '5', storageRebate: '2' } },
    },
  }
  await expect(f.journal.settled(incomplete, f.record)).rejects.toThrow('receipt_outcome_missing')
  expect([(await f.lane()).pending!.digest, (await f.stored()).status, (await f.stored()).receipt]).toEqual([
    f.signed.digest,
    'executing',
    undefined,
  ])
  const rebated = receipt_of(f.signed.digest, true, '100')
  await f.journal.settled(rebated, f.record)
  expect(await f.stored()).toMatchObject({ receipt: rebated, status: 'completed', result: { gas_mist: '-75' } })
  expect(await f.store.read<Grant>('grant:grant')).toEqual(f.grant)
  // A settled command is told by digest and outcome, never by its receipt body.
  const reported = await create_control_service(f.store, fixture_config, 60000, () => 1000).status(f.grant, 'command')
  expect(reported).toMatchObject({ status: 'completed', result: { digest: f.signed.digest, success: true } })
  expect(['receipt' in reported, JSON.stringify(reported).includes('gasUsed')]).toEqual([false, false])
})

test('S21 a revoked grant signs nothing more, yet a certified failure settles once, charges its gas and keeps a resync; success always reconciles', async () => {
  const f = await ledger()
  await f.journal.sent(f.signed)
  await put(f.store, 'grant:grant', { ...f.grant, revoked: true, budget_mist: '0' })
  await expect(f.journal.admit()).rejects.toThrow('invalid_token')
  const failed = receipt_of(f.signed.digest, false)
  await f.journal.settled(failed, f.record)
  await f.journal.settled(failed, f.record)
  expect(await f.stored()).toMatchObject({
    receipt: failed,
    status: 'failed',
    ended_at: 1000,
    error: 'fixture Move abort',
    result: { gas_mist: '23', success: false },
  })
  expect([(await f.store.read<Grant>('grant:grant'))!.revoked, (await f.lane()).pending]).toEqual([true, null])
  for (const success of [false, true])
    for (const needs_resync of [false, true]) {
      const g = await ledger()
      await g.journal.sent(g.signed)
      await put(g.store, g.lane_key, { ...(await g.lane()), needs_resync })
      await g.journal.settled(receipt_of(g.signed.digest, success, '2', { message: 'Move abort' }), g.record)
      expect(await g.lane()).toMatchObject({
        needs_resync: success || needs_resync,
        pending: null,
        active_command: null,
      })
    }
  // A duplicate settlement rechecks the fence atomically after its outer lane read.
  const d = await ledger()
  await d.journal.sent(d.signed)
  const aborted = receipt_of(d.signed.digest, false, '0', 'aborted')
  await d.journal.settled(aborted, d.record)
  const lane = await d.lane()
  const racing = {
    ...d.store,
    transaction: async <T>(...args: Parameters<typeof d.store.transaction<T>>) => {
      await put(d.store, d.lane_key, { ...lane, actor_id: 'replacement', fence: 2 })
      return d.store.transaction<T>(...args)
    },
  }
  const lifecycle = create_transaction_lifecycle(
    racing,
    fixture_config,
    () => d.binding,
    () => 1000
  )
  await expect(lifecycle.settled(aborted, d.record)).rejects.toThrow('actor_fenced')
})

test('S22 a command that fails before its transaction is sent is failed and frees the wallet; once sent it stays in flight with its envelope', async () => {
  const bare = await ledger()
  await record_command_failure(bare.store, bare.binding, new Error('execution_not_authorized'), undefined, 1000)
  expect([(await bare.stored()).status, (await bare.stored()).ended_at, await bare.lane()]).toEqual([
    'failed',
    1000,
    expect.objectContaining({ pending: null, active_command: null, needs_resync: true }),
  ])
  const sent = await ledger()
  await sent.journal.sent(sent.signed)
  await record_command_failure(sent.store, sent.binding, new Error('socket closed'), undefined, 1000)
  expect([
    (await sent.stored()).status,
    (await sent.lane()).pending?.digest,
    (await sent.lane()).active_command,
  ]).toEqual(['executing', sent.signed.digest, sent.command.id])
  // One lifecycle follows the next command binding and never reopens a settled submission.
  const h = await ledger()
  let { command } = h
  const lifecycle = create_transaction_lifecycle(
    h.store,
    fixture_config,
    () => ({ command, actor_id: 'actor', fence: 1 }),
    () => 1000
  )
  await lifecycle.sent(h.signed)
  await lifecycle.settled(receipt_of(h.signed.digest, false, '0', 'aborted'), h.record)
  command = { ...command, id: 'next-command' }
  await put(h.store, `command:${command.id}`, command)
  await put(h.store, h.lane_key, { ...(await h.lane()), active_command: command.id, latest_command: command.id })
  await lifecycle.sent(h.signed)
  expect([(await h.lane()).pending!.command_id, await h.store.read('command:command')]).toEqual([command.id, null])
})

test('S24 a transaction sent twice without a receipt fails its command once and frees the wallet; a pause and a stop are kept', async () => {
  const f = await ledger()
  await f.journal.sent(f.signed)
  await put(f.store, f.lane_key, { ...(await f.lane()), paused: true })
  await put(f.store, 'behavior:stopped', { status: 'stopped', issue: 'explicit_stop' })
  await put(f.store, 'grant:grant', { ...f.grant, revoked: true })
  await f.journal.released(f.record)
  await f.journal.released(f.record)
  expect(await f.stored()).toMatchObject({
    status: 'failed',
    error: 'executed_without_receipt',
    ended_at: 1000,
    result: { digest: f.signed.digest },
  })
  expect((await f.stored()).receipt).toBeUndefined()
  expect(await f.lane()).toMatchObject({ paused: true, needs_resync: true, pending: null, active_command: null })
  expect(await f.store.read('behavior:stopped')).toEqual({ status: 'stopped', issue: 'explicit_stop' })
  // Another digest releases nothing, and a process that lost the wallet writes nothing.
  const g = await ledger()
  await g.journal.sent(g.signed)
  await g.journal.released({ ...g.record, digest: 'other' })
  expect([(await g.lane()).pending?.digest, (await g.stored()).status]).toEqual([g.signed.digest, 'executing'])
  await put(g.store, g.lane_key, { ...(await g.lane()), fence: 2 })
  await expect(g.journal.released(g.record)).rejects.toThrow('actor_fenced')
})

test('8 a settled action frees the slot once its own effect is projected, in either receipt order, or after the retry delay', async () => {
  for (const projection_first of [true, false]) {
    const f = await ledger(undefined, {
      kind: 'world_search',
      payload: { character_id: '0x1', world: 'test', x: 3, z: 4 },
      action_baseline: { checkpoint_ms: 100 },
    })
    const command = await f.stored()
    const journal = create_transaction_lifecycle(
      f.store,
      fixture_config,
      () => ({ command, actor_id: 'actor', fence: 1 }),
      () => 1000
    )
    const control = create_control_service(f.store, fixture_config, 60000, () => 1000)
    await journal.sent(f.signed)
    const receipt = {
      Transaction: {
        ...receipt_of(f.signed.digest, true).Transaction!,
        events: [
          { type: '0x1::zone::ZoneSearched', json: { world: 'test', zone_x: 0, zone_z: 0, seed: '7', fresh: true } },
        ],
      },
    } as Receipt
    if (projection_first) await control.observed(f.lane_key, 'actor', 1, true)
    await journal.settled(receipt, f.record)
    if (!projection_first) await control.observed(f.lane_key, 'actor', 1, true)
    // An observation that does not show the effect is not proof of it.
    await control.observed(f.lane_key, 'actor', 1, true)
    expect((await f.lane()).needs_resync).toBeTrue()
    const character = { id: '0x1', world: 'test', x: 3, z: 4, at_ms: 100 } as CharacterRow
    const snapshot = {
      ...empty_snapshot(),
      ready: true,
      characters: [character],
    }
    const context = { address: fixture_bot.address, command, snapshot, now: 1000, freshness_ms: 60000 }
    await reconcile_action(f.store, f.lane_key, 'actor', 1, context, 5000, 1000)
    const moved = { ...context, snapshot: { ...snapshot, characters: [{ ...character, at_ms: 101 }] } }
    await reconcile_action(f.store, f.lane_key, 'actor', 1, moved, 5000, 5999)
    expect((await f.lane()).needs_resync).toBeTrue()
    const zone = (seed: string, searched_at_ms: number) => ({
      'test:0:0': {
        zone: { world: 'test', zx: 0, zz: 0, seed, searched_at_ms, mob_taken: '0', res_taken: [] },
        spawns: { type: 'packet/zone_spawns' as const, world: 'test', zx: 0, zz: 0, mobs: [], resources: [] },
      },
    })
    const projected = { ...moved, snapshot: { ...moved.snapshot, zones: zone('7', 101) } }
    const completed = await f.stored()
    expect(
      action_projected(completed, receipt, { ...moved, snapshot: { ...moved.snapshot, zones: zone('8', 200) } })
    ).toBeTrue()
    expect(
      action_projected(completed, receipt, { ...moved, snapshot: { ...moved.snapshot, zones: zone('8', 99) } })
    ).toBeFalse()
    // An effect that never shows is waited for at most the retry delay: the wallet then acts on what it reads.
    await reconcile_action(
      f.store,
      f.lane_key,
      'actor',
      1,
      projection_first ? projected : moved,
      5000,
      projection_first ? 1000 : 6000
    )
    expect(await f.lane()).toMatchObject({ needs_resync: false, reconciliation_command: null })
  }
})
