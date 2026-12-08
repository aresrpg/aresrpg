// SPDX-License-Identifier: LicenseRef-AresRPG-Source-Available
// © 2026 Sceat — All rights reserved. See LICENSE.

import { Transaction } from '@mysten/sui/transactions'
import { isValidSuiAddress, normalizeSuiAddress } from '@mysten/sui/utils'

import type { Sdk } from './client.ts'
import { kares_payment } from './kares_ptb.ts'
import { gas_mist_from_receipt } from './gas.ts'
import { receipt_digest } from './cache.ts'

export const sui_transfer_ptb = ({
  sender,
  recipient,
  amount_mist,
}: Readonly<{
  sender: string
  recipient: string
  amount_mist: bigint | null
}>): Transaction => {
  const transaction = new Transaction()
  transaction.setSender(normalizeSuiAddress(sender))
  const normalized_recipient = normalizeSuiAddress(recipient)
  if (amount_mist === null) transaction.transferObjects([transaction.gas], normalized_recipient)
  else {
    if (amount_mist <= 0n) throw new Error('The SUI amount must be positive')
    const [coin] = transaction.splitCoins(transaction.gas, [amount_mist])
    transaction.transferObjects([coin], normalized_recipient)
  }
  return transaction
}

/** KARES leaves as one exact coin; the sender's SUI pays the gas, so there is no drain. */
export const kares_transfer_ptb = (
  sdk: Pick<Sdk, 'pins'>,
  { sender, recipient, amount }: Readonly<{ sender: string; recipient: string; amount: bigint }>
): Transaction => {
  const transaction = new Transaction()
  transaction.setSender(normalizeSuiAddress(sender))
  transaction.transferObjects([kares_payment(sdk, transaction, amount)], normalizeSuiAddress(recipient))
  return transaction
}

/** Player and owner-authorized multisig transfers share composition, estimation and execution. */
export const sui_transfer_actions = (
  sdk: Pick<Sdk, 'simulate' | 'execute' | 'pins'>,
  sender: string,
  before_sign?: () => void
) => {
  const compose = (recipient: string, amount_mist: bigint, drain: boolean) => {
    before_sign?.()
    if (!isValidSuiAddress(recipient)) throw new Error('Enter a valid Sui address')
    if (amount_mist <= 0n) throw new Error('The SUI amount must be positive')
    return sui_transfer_ptb({ sender, recipient, amount_mist: drain ? null : amount_mist })
  }
  const compose_kares = (recipient: string, amount: bigint) => {
    before_sign?.()
    if (!isValidSuiAddress(recipient)) throw new Error('Enter a valid Sui address')
    return kares_transfer_ptb(sdk, { sender, recipient, amount })
  }
  const estimate = async (transaction: Transaction) => {
    const simulation = await sdk.simulate(transaction)
    if (simulation.$kind === 'FailedTransaction') throw new Error('The transfer cannot be built')
    const gas = gas_mist_from_receipt(simulation)
    if (gas === null) throw new Error('The simulation carried no gas figures — cannot estimate the transfer')
    return gas
  }
  const send = async (transaction: Transaction, token: string, current?: () => void) => {
    const receipt = await sdk.execute(transaction, {
      before_sign: () => {
        before_sign?.()
        current?.()
      },
    })
    if (receipt.$kind === 'FailedTransaction') throw new Error(`The ${token} transfer failed on-chain`)
    return Object.freeze({ digest: receipt_digest(receipt) })
  }
  return {
    estimate_sui_transfer: async (recipient: string, amount_mist: bigint, drain: boolean) =>
      estimate(compose(recipient, amount_mist, drain)),
    send_sui: async (recipient: string, amount_mist: bigint, drain: boolean, current?: () => void) =>
      send(compose(recipient, amount_mist, drain), 'SUI', current),
    estimate_kares_transfer: async (recipient: string, amount: bigint) => estimate(compose_kares(recipient, amount)),
    send_kares: async (recipient: string, amount: bigint, current?: () => void) =>
      send(compose_kares(recipient, amount), 'KARES', current),
  }
}
