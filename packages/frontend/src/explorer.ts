// SPDX-License-Identifier: LicenseRef-AresRPG-Source-Available
// © 2026 Sceat — All rights reserved. See LICENSE.

import type { Network } from './env.ts'

const explorer_origin = (network: Network): string =>
  `https://${network === 'mainnet' ? 'suivision.xyz' : `${network}.suivision.xyz`}`

/** Templates and local-demo identities are not chain objects. */
export const is_chain_object = (object_id: string | undefined): object_id is string =>
  /^0x[0-9a-f]{64}$/i.test(object_id ?? '')

export const explorer_object_url = (network: Network, object_id: string): string =>
  `${explorer_origin(network)}/object/${object_id}`

export const explorer_transaction_url = (network: Network, digest: string): string =>
  `${explorer_origin(network)}/txblock/${digest}`
