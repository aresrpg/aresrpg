// SPDX-License-Identifier: LicenseRef-AresRPG-Source-Available
// © 2026 Sceat — All rights reserved. See LICENSE.
// The execution lane after submission. A browser sends and takes the receipt; with no receipt it says so and
// keeps nothing, so the next action goes out at once. A host journals the one envelope it sent, sends it once
// more after a lost reply, and is released when that brings no receipt either.

import { expect, test } from 'bun:test'
import { TransactionDataBuilder } from '@mysten/sui/transactions'

import {
  pre_submission_failure,
  pre_submission_stale_owned_ref,
  pre_submission_version_race,
} from '../src/transaction_error.ts'
import {
  create_transaction_execution,
  type SentTransaction,
  type TransactionJournal,
} from '../src/transaction_execution.ts'

const raw = new Uint8Array([1, 2, 3])
const digest = TransactionDataBuilder.getDigestFromBytes(raw)
const receipt = {
  Transaction: { digest, effects: { status: { success: true }, changedObjects: [] }, events: [], objectTypes: {} },
}
type Core = Parameters<typeof create_transaction_execution>[0]['core']
const lane = (core: Partial<Core>, options: Partial<Parameters<typeof create_transaction_execution>[0]> = {}) =>
  create_transaction_execution({
    key: 'testnet:alice',
    core: {
      executeTransaction: async () => receipt,
      waitForTransaction: async () => receipt,
      ...core,
    },
    on_receipt: () => {},
    ...options,
  })

test('a browser sends and folds its receipt once; with no receipt it says so, keeps nothing and blocks nothing', async () => {
  const folds: unknown[] = []
  const sent: Uint8Array[] = []
  const node: { answer: unknown } = { answer: receipt }
  const browser = lane(
    {
      executeTransaction: async ({ transaction }) => {
        sent.push(transaction)
        if (node.answer instanceof Error) throw node.answer
        return node.answer as typeof receipt
      },
      waitForTransaction: async () => {
        throw new Error('a send is never looked up again')
      },
    },
    { on_receipt: (value) => void folds.push(value) }
  )
  expect(await browser.submit(raw, ['signature'])).toBe(receipt)
  // The node does not answer: the player is told what is known, and the bytes are not sent a second time.
  node.answer = new Error('response unavailable')
  const unanswered = await browser.submit(raw, ['signature']).then(
    () => new Error('the submission resolved'),
    (failure: unknown) => failure as Error
  )
  expect(unanswered.message).toMatch(/outcome unknown: .*no receipt came back \(response unavailable\)/)
  expect([pre_submission_failure(unanswered), sent.length]).toEqual([false, 2])
  // A receipt for another transaction, or one with missing parts, is no receipt.
  node.answer = { Transaction: { digest: 'wrong' } }
  await expect(browser.submit(raw, ['signature'])).rejects.toThrow('outcome unknown')
  // Nothing is remembered: the lane is idle and the next action goes out at once.
  expect(browser.is_transaction_idle()).toBe(true)
  await expect(browser.before_next(false)).resolves.toBe(false)
  expect(await browser.recover_pending()).toBe(false)
  node.answer = receipt
  expect(await browser.submit(raw, ['signature'])).toBe(receipt)
  expect([sent.length, folds]).toEqual([4, [receipt, receipt]])
})

test('validators that refuse a consumed input have executed nothing: the caller gets a refusal it rebuilds from', async () => {
  // Mainnet, the owner's console on 2026-12-03 (transaction BbEM3RbC…): a card sale signed with the personal
  // kiosk cap one version behind. The lane called this an unknown outcome and blocked the tab.
  const refusal =
    'Transaction processing aborted (retriable with another submission). Non-retriable errors: [Transaction needs to be rebuilt because object 0x6135bedcb500e149b369d8a80171fe5a05007be6d988ce168b3b9ffae14e76f6 version 0x42cf9210 (GRjn3E7FS8TNbhRB96impkhN7vXJT2yFfniT9CQebpgc) is unavailable for consumption, current version: 0x42cf9211 { k#91c6f438.., k#a478cfe0.., k#b094f8e9.. } with 167 stake].'
  const refused = lane({
    executeTransaction: async () => {
      throw new Error(refusal)
    },
  })
  const error = await refused.submit(raw, ['signature']).then(
    () => new Error('the submission resolved'),
    (failure: unknown) => failure as Error
  )
  expect([
    pre_submission_failure(error),
    pre_submission_version_race(error),
    pre_submission_stale_owned_ref(error),
  ]).toEqual([true, true, true])
  expect(error.message).toContain('unavailable for consumption')
  expect(refused.is_transaction_idle()).toBe(true)
})

test('a certified failure is a receipt: it folds once and the lane goes on', async () => {
  const failed = {
    FailedTransaction: {
      digest,
      effects: { status: { success: false, error: { message: 'MoveAbort' } }, changedObjects: [] },
      events: [],
      objectTypes: {},
    },
  }
  const outcomes: unknown[] = []
  const certified = lane(
    { executeTransaction: async () => failed },
    { on_receipt: (value) => void outcomes.push(value) }
  )
  expect(await certified.submit(raw, ['signature'])).toBe(failed)
  expect([certified.is_transaction_idle(), outcomes]).toEqual([true, [failed]])
  const queued = lane({})
  const gate = Promise.withResolvers<void>()
  const first = queued.enqueue(() => gate.promise)
  const second = queued.enqueue(async () => {})
  expect(queued.is_transaction_idle()).toBe(false)
  gate.resolve()
  await Promise.all([first, second])
  expect(queued.is_transaction_idle()).toBe(true)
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
      { key: 'testnet:fixture', journal, on_receipt: () => void events.push('receipt') }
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
      { key: 'testnet:fixture', journal, on_receipt: () => void events.push('receipt') }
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
