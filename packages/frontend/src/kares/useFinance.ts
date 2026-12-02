// SPDX-License-Identifier: LicenseRef-AresRPG-Source-Available
// © 2026 Sceat — All rights reserved. See LICENSE.

import { useStore } from 'zustand'
import { useEffect, useMemo } from 'react'

import { toast } from '../toast.ts'

import { failed_transaction, type FinanceSession } from './model.ts'
import { create_finance_runtime, type FinanceOptions } from './runtime.ts'

/** `refusals` names the failures a surface expects, by the SDK's code: each is said in the player's words. */
export const useFinance = (
  options: FinanceOptions,
  session?: FinanceSession | null,
  confirmation?: string,
  refusals?: Readonly<Record<string, string>>
) => {
  const runtime = useMemo(
    () =>
      create_finance_runtime(
        {
          network: options.network,
          rpc_url: options.rpc_url,
          managed: options.managed,
        },
        session ?? null
      ),
    [options.network, options.rpc_url, options.managed, session]
  )
  // A transaction says how it ended once, as a toast. A failed read leaves the figures already shown.
  useEffect(
    () =>
      runtime.store.subscribe((state, previous) => {
        if (confirmation && state.digest && state.digest !== previous.digest) toast.add(confirmation, 'success')
        const failure = failed_transaction(state, previous)
        if (failure) toast.add(refusals?.[failure] ?? failure, 'error')
      }),
    [runtime, confirmation, refusals]
  )
  const state = useStore(runtime.store)
  useEffect(() => runtime.start(), [runtime])
  useEffect(() => {
    // eslint-disable-next-line one-pipeline/no-settimeout-in-stores -- This visible-page lifecycle timer dispatches refresh inputs; only chain snapshots own reward time.
    const timer = globalThis.setInterval(() => {
      if (document.visibilityState === 'visible') runtime.dispatch({ type: 'request', request: { kind: 'refresh' } })
    }, 30_000)
    return () => globalThis.clearInterval(timer)
  }, [runtime])
  return { state, dispatch: runtime.dispatch }
}
