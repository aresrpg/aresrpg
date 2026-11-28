// SPDX-License-Identifier: LicenseRef-AresRPG-Source-Available
// © 2026 Sceat — All rights reserved. See LICENSE.
// The execution lane after submission: an uncertain outcome is recovered by digest and folded once,
// never rebuilt; a host journals the one envelope it sent, sends it once more after a lost reply, and
// is released when that brings no receipt either.

import { expect, test } from 'bun:test'
import { Ed25519Keypair } from '@mysten/sui/keypairs/ed25519'
import { Transaction, TransactionDataBuilder, type TransactionPlugin } from '@mysten/sui/transactions'

import { SDK, type SuiTransport } from '../src/client.ts'
import {
  create_transaction_execution,
  type SentTransaction,
  type TransactionJournal,
} from '../src/transaction_execution.ts'

import { execution_receipt } from './helpers/execution_receipt.ts'
import { memory_storage } from './helpers/transport.ts'

const raw = new Uint8Array([1, 2, 3])
const digest = TransactionDataBuilder.getDigestFromBytes(raw)
const receipt = {
  Transaction: { digest, effects: { status: { success: true }, changedObjects: [] }, events: [], objectTypes: {} },
}
type Core = Parameters<typeof create_transaction_execution>[0]['core']
const lane = (core: Partial<Core>, options: Partial<Parameters<typeof create_transaction_execution>[0]> = {}) =>
  create_transaction_execution({
    key: 'testnet:alice',
    storage: memory_storage(),
    core: {
      executeTransaction: async () => receipt,
      waitForTransaction: async () => receipt,
      ...core,
    },
    on_receipt: () => {},
    ...options,
  })

test('a lost or hanging response recovers the exact receipt by digest and folds it once', async () => {
  let executions = 0
  const folds: unknown[] = []
  const reads: unknown[] = []
  const lost = lane(
    {
      executeTransaction: async () => {
        executions += 1
        throw new Error('connection lost')
      },
      waitForTransaction: async (input) => {
        reads.push(input)
        return receipt
      },
    },
    { on_receipt: (value) => void folds.push(value) }
  )
  expect(await lost.submit(raw, ['signature'], { include: { objectTypes: true } })).toBe(receipt)
  expect([executions, folds]).toEqual([1, [receipt]])
  expect(reads[0]).toMatchObject({ digest, include: { effects: true, events: true, objectTypes: true } })

  let finish!: (value: typeof receipt) => void
  let late_folds = 0
  const hanging = lane(
    {
      executeTransaction: () =>
        new Promise((resolve) => {
          finish = resolve
        }),
    },
    { response_timeout_ms: 1, on_receipt: () => void (late_folds += 1) }
  )
  expect(await hanging.submit(raw, ['signature'])).toBe(receipt)
  finish(receipt)
  await Promise.resolve()
  expect(late_folds).toBe(1)

  let recovered_reads = 0
  const foreign = lane({
    executeTransaction: async () => ({ Transaction: { digest: 'wrong' } }),
    waitForTransaction: async () => {
      recovered_reads += 1
      return receipt
    },
  })
  expect(await foreign.submit(raw, ['signature'])).toBe(receipt)
  expect(recovered_reads).toBe(1)
})

test('the SDK folds a recovered receipt into its cache and observers exactly as a direct one', async () => {
  const object_id = `0x${'1'.repeat(64)}`
  const resolver: TransactionPlugin = async (data, _options, next) => {
    data.gasData.price = '1000'
    data.gasData.payment = [{ objectId: object_id, version: '1', digest: '11111111111111111111111111111111' }]
    await next()
  }
  let executions = 0
  let submitted: Uint8Array = raw
  const client = {
    core: {
      resolveTransactionPlugin: () => resolver,
      executeTransaction: async ({ transaction }: { transaction: Uint8Array }) => {
        executions += 1
        submitted = transaction
        throw new Error('lost execution response')
      },
      waitForTransaction: async () =>
        execution_receipt(submitted, {
          Transaction: {
            effects: {
              changedObjects: [
                {
                  objectId: object_id,
                  outputVersion: '2',
                  outputDigest: digest,
                  outputState: 'ObjectWrite',
                  outputOwner: { AddressOwner: object_id },
                },
              ],
            },
          },
        }),
    },
  } as unknown as SuiTransport
  const signer = new Ed25519Keypair()
  let signatures = 0
  const sdk = SDK({
    client,
    pins: {},
    address: signer.toSuiAddress(),
    transaction_storage: null,
    sign_transaction: async (transaction) => {
      signatures += 1
      return transaction.sign({ signer })
    },
  })
  const observed: unknown[] = []
  sdk.on_transaction((execution) => observed.push(execution))
  const result = await sdk.execute(sdk.tx())
  expect(result.Transaction?.digest).toBe(TransactionDataBuilder.getDigestFromBytes(submitted))
  expect(sdk.ref(object_id)).toMatchObject({ version: '2' })
  expect(observed).toEqual([{ digest: result.Transaction?.digest, outcome: 'success' }])
  // A write queued before the recovery still carries a stale ref: it is refused before signing.
  const stale = sdk.tx()
  stale.objectRef({ objectId: object_id, version: '1', digest: '11111111111111111111111111111111' })
  client.core.resolveTransactionPlugin = () => async (data, options, next) => {
    if (data.inputs.some((input) => input.Object?.ImmOrOwnedObject?.version === '1'))
      throw new Error('provided version does not match, provided: 1 actual: 0x2')
    await resolver(data, options, next)
  }
  await expect(sdk.execute(stale)).rejects.toThrow('NOT submitted')
  expect({ signatures, executions }).toEqual({ signatures: 1, executions: 1 })
})

test('an unknown outcome blocks every new intent, survives executor recreation and is never overwritten', async () => {
  const journal = memory_storage()
  let executions = 0
  let available = false
  const core = {
    executeTransaction: async () => {
      executions += 1
      throw new Error('lost')
    },
    waitForTransaction: async () => {
      if (!available) throw new Error('not found')
      return receipt
    },
  }
  const create = () => lane(core, { storage: journal })
  await expect(create().submit(raw, ['signature'])).rejects.toThrow('outcome unknown')
  expect(create().is_transaction_idle()).toBe(false)
  await expect(create().before_next()).rejects.toThrow('outcome unknown')
  await expect(create().submit(new Uint8Array([4]), ['signature'])).rejects.toThrow(digest)
  available = true
  const restored = create()
  await expect(restored.before_next(false)).rejects.toThrow('previous transaction recovered')
  await expect(restored.before_next(false)).rejects.toThrow('previous transaction recovered')
  await create().before_next()
  expect([executions, create().is_transaction_idle()]).toEqual([1, true])

  for (const partial of [
    { Transaction: { digest: 'wrong' } },
    { Transaction: { digest, effects: { status: { success: true } } } },
  ]) {
    const record = memory_storage()
    const mismatched = lane(
      {
        executeTransaction: async () => {
          throw new Error('lost')
        },
        waitForTransaction: async () => partial,
      },
      { storage: record }
    )
    await expect(mismatched.submit(raw, ['signature'])).rejects.toThrow('outcome unknown')
    expect(record.getItem('testnet:alice')).toContain(digest)
  }
})

test('missing recovery evidence refuses submission; a failed receipt fold keeps the evidence', async () => {
  let executions = 0
  const unwritable = lane(
    {
      executeTransaction: async () => {
        executions += 1
        return receipt
      },
    },
    {
      storage: {
        ...memory_storage(),
        setItem: () => {
          throw new Error('storage unavailable')
        },
      },
    }
  )
  await expect(unwritable.submit(raw, ['signature'])).rejects.toThrow('storage unavailable')
  expect(executions).toBe(0)

  const persistence = memory_storage()
  const folding = lane(
    {
      executeTransaction: async () => {
        executions += 1
        return receipt
      },
    },
    {
      storage: persistence,
      on_receipt: () => {
        throw new Error('receipt fold failed')
      },
    }
  )
  await expect(folding.submit(raw, ['signature'])).rejects.toThrow('receipt fold failed')
  await expect(folding.before_next(false)).rejects.toThrow('receipt fold failed')
  expect([persistence.getItem('testnet:alice')?.includes(digest), folding.is_transaction_idle(), executions]).toEqual([
    true,
    false,
    1,
  ])
  const queued = lane({}, { storage: memory_storage() })
  const gate = Promise.withResolvers<void>()
  const first = queued.enqueue(() => gate.promise)
  const second = queued.enqueue(async () => {})
  expect(queued.is_transaction_idle()).toBe(false)
  gate.resolve()
  await Promise.all([first, second])
  expect(queued.is_transaction_idle()).toBe(true)
})

test('a memory-only lane keeps ambiguity for its own lifetime, folds a certified failure once and never replays', async () => {
  let sends = 0
  let visible = false
  let folds = 0
  const memory_core = {
    executeTransaction: async () => {
      sends += 1
      throw new Error('response lost')
    },
    waitForTransaction: async () => {
      if (!visible) throw new Error('not visible')
      return receipt
    },
  }
  const memory = lane(memory_core, { key: 'memory-only', storage: null, on_receipt: () => void (folds += 1) })
  await expect(memory.submit(raw, ['signature'])).rejects.toThrow('outcome unknown')
  await expect(memory.before_next(false)).rejects.toThrow('outcome unknown')
  await expect(memory.submit(new Uint8Array([4]), ['signature'])).rejects.toThrow('outcome unknown')
  const restarted = lane(memory_core, { key: 'memory-only', storage: null })
  expect([restarted.is_transaction_idle(), await restarted.recover_pending()]).toEqual([true, false])
  visible = true
  expect([await memory.recover_pending(), await memory.recover_pending()]).toEqual([true, false])
  await expect(memory.before_next(false)).rejects.toThrow('previous transaction recovered')
  expect({ sends, folds }).toEqual({ sends: 1, folds: 1 })

  const failed = {
    FailedTransaction: {
      digest,
      effects: { status: { success: false, error: 'MoveAbort' }, changedObjects: [] },
      events: [],
    },
  }
  const outcomes: unknown[] = []
  const certified = lane(
    {
      executeTransaction: async () => {
        throw new Error('response lost')
      },
      waitForTransaction: async () => failed,
    },
    { storage: null, on_receipt: (value) => void outcomes.push(value) }
  )
  expect(await certified.submit(raw, ['signature'])).toBe(failed)
  expect([await certified.recover_pending(), outcomes]).toEqual([false, [failed]])
})

// ── the bot's journal ───────────────────────────────────────────────────────────────────────────
const journal_fixture = (overrides: Partial<TransactionJournal> = {}) => {
  let retained: SentTransaction | null = null
  const events: string[] = []
  const journal: TransactionJournal = {
    read: async () => retained,
    sent: async (record) => {
      expect([record.bytes, record.signatures]).toEqual([raw, ['fixture']])
      retained = record
      events.push('sent')
    },
    settled: async () => {
      retained = null
      events.push('settled')
    },
    released: async () => {
      retained = null
      events.push('released')
    },
    ...overrides,
  }
  const create = () =>
    lane(
      {
        executeTransaction: async () => {
          events.push('execute')
          return receipt
        },
        waitForTransaction: async () => {
          throw new Error('not found')
        },
      },
      { key: 'testnet:fixture', storage: null, journal, on_receipt: () => void events.push('receipt') }
    )
  return { create, events }
}

test('the journal holds the sent envelope before the bytes leave and settles before the receipt is folded', async () => {
  const held = Promise.withResolvers<void>()
  const settlement = Promise.withResolvers<void>()
  const { create, events } = journal_fixture({
    sent: async () => {
      events.push('sent')
      await held.promise
    },
    settled: async () => {
      events.push('settled')
      await settlement.promise
    },
  })
  const durable = create()
  expect(durable.is_transaction_idle()).toBe(false)
  await durable.before_next()
  const submission = durable.submit(raw, ['fixture'])
  await Promise.resolve()
  expect(events).toEqual(['sent'])
  held.resolve()
  for (let index = 0; index < 12; index += 1) await Promise.resolve()
  expect([events, durable.is_transaction_idle()]).toEqual([['sent', 'execute', 'settled'], false])
  settlement.resolve()
  await submission
  expect(events).toEqual(['sent', 'execute', 'settled', 'receipt'])
})

test('a journal failure before sending sends nothing and frees the lane; one after sending leaves it unresolved', async () => {
  const fail = async () => {
    throw new Error('storage failed')
  }
  const unsent = journal_fixture({ sent: fail })
  const lane_u = unsent.create()
  await lane_u.before_next()
  await expect(lane_u.submit(raw, ['fixture'])).rejects.toThrow('storage failed')
  await lane_u.before_next(false)
  expect(unsent.events).toEqual([])
  const sent = journal_fixture({ settled: fail })
  const lane_s = sent.create()
  await lane_s.before_next()
  await expect(lane_s.submit(raw, ['fixture'])).rejects.toThrow('storage failed')
  expect([lane_s.is_transaction_idle(), sent.events.includes('receipt')]).toEqual([false, false])
  await expect(lane_s.before_next(false)).rejects.toThrow('storage failed')
})

test('a lost reply sends the same bytes once more: a receipt settles the lane, a second failure releases it', async () => {
  const replies = { fail: 1, sent: [] as Uint8Array[] }
  const fixture = (failures: number) => {
    replies.fail = failures
    replies.sent = []
    let retained: SentTransaction | null = null
    const events: string[] = []
    const journal: TransactionJournal = {
      read: async () => retained,
      sent: async (record) => void (retained = record),
      settled: async () => void [(retained = null), events.push('settled')],
      released: async () => void [(retained = null), events.push('released')],
    }
    const execution = lane(
      {
        executeTransaction: async ({ transaction }) => {
          replies.sent.push(transaction)
          if (replies.sent.length <= replies.fail) throw new Error('response unavailable')
          return receipt
        },
        waitForTransaction: async () => {
          throw new Error('a host never waits for a digest')
        },
      },
      { key: 'testnet:fixture', storage: null, journal, on_receipt: () => void events.push('receipt') }
    )
    return { execution, events, retained: () => retained }
  }
  const lost = fixture(1)
  expect(await lost.execution.submit(raw, ['fixture'])).toBe(receipt)
  expect([replies.sent, lost.events, lost.retained()]).toEqual([[raw, raw], ['settled', 'receipt'], null])

  // The node refuses or stays silent twice: the lane is free at once and the next intent is not blocked.
  const refused = fixture(2)
  await expect(refused.execution.submit(raw, ['fixture'])).rejects.toThrow('ended without a receipt')
  expect([replies.sent, refused.events, refused.retained()]).toEqual([[raw, raw], ['released'], null])
  await refused.execution.before_next()
  expect(refused.execution.is_transaction_idle()).toBe(true)
  expect(await refused.execution.submit(raw, ['fixture'])).toBe(receipt)
})
