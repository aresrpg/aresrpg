// SPDX-License-Identifier: LicenseRef-AresRPG-Source-Available
// © 2026 Sceat — All rights reserved. See LICENSE.
import type { ClientPacket, ServerPacket, AgentStatus } from '@aresrpg/protocol'

import { run_observation, told_run } from './actor_observation.ts'
import { lane_key_for } from './command_admission.ts'
import { empty_lane, type Command, type Lane } from './control.ts'
import type { Bot } from './model.ts'
import type { ControlStore } from './store.ts'

type WalletState = AgentStatus['state']
/** Run statuses a watching owner is shown, most active first. An ended run shows nothing. */
const RUN_STATES: readonly WalletState[] = ['active', 'waiting', 'awaiting_ai', 'paused']

/**
 * What the wallet is doing as a whole, for its owner. A paused wallet is said first;
 * then its command in flight; then its most active hero run. Pure: the status sharer supplies the
 * lane, the lane's active command and the run statuses it already read.
 */
export const wallet_state = (
  bot: Pick<Bot, 'status'>,
  lane: Lane,
  command: Pick<Command, 'status' | 'waiting_for_resume'> | null,
  run_statuses: readonly string[],
  now: number
): WalletState => {
  const run = RUN_STATES.find((state) => run_statuses.includes(state)) ?? null
  const gates: readonly (readonly [boolean, WalletState])[] = [
    [[bot.status !== 'ready', lane.paused].some(Boolean), 'paused'],
    [[Boolean(lane.active_command), !command].every(Boolean), 'unavailable'],
    [[run, command].some(Boolean) && lane.lease_until <= now, 'unavailable'],
    [Boolean(command?.waiting_for_resume), 'waiting'],
    [Boolean(command && ['accepted', 'executing'].includes(command.status)), 'active'],
    [[lane.pending, lane.reconciliation_command].some(Boolean), 'waiting'],
    [true, run ?? 'idle'],
  ]
  return gates.find(([matches]) => matches)![1]
}
/** A wallet that settled nothing yet has paid zero, never nothing. */
const wallet_fees = (lane: Lane | null) => lane?.fees_mist ?? '0'
/**
 * The owner's clients follow a hosted wallet from its own game socket, and from nowhere else. Its
 * status (wallet state and fees, runs with theirs, direct command, readiness) is sent when it differs
 * from the last one sent, and always to a new socket baseline or an owner who started watching; never on
 * a cadence. A status that no owner received is the last one sent: the server says so, and the bot shares
 * again when an owner asks or its readiness changes, so an unwatched wallet sends nothing as it plays. A run
 * that ended by itself is in it with its reason until its hero starts again, so an owner who watches later
 * is told too. The
 * game server relays it and keeps nothing. A pass of the signing queue is what moves a run or a command,
 * so the runtime shares after each pass. A stop or a pause may be written by another process: the
 * runtime also shares at its lease heartbeat, which is when this process reads the wallet again.
 */
export const create_status_sharer = (
  store: ControlStore,
  bot: Bot,
  event_fence: number,
  ready: () => boolean,
  now: () => number,
  monotonic_now: () => number,
  send: (packet: ClientPacket) => Promise<boolean>
) => {
  let shared = ''
  let seen_ready = false
  // A status that left is presumed read until the server answers that nobody received that very one.
  // `unheard` is then its stamp, and nothing is read or sent until an owner asks or readiness changes.
  let sent_at: number | null = null
  let unheard = false
  let last: Promise<void> = Promise.resolve()
  const read_and_send = async (always: boolean) => {
    if (unheard && !always) return
    // The stamp is taken before the reads, so a status never claims to be newer than what it holds.
    const sampled_at = monotonic_now()
    const [lane, current] = await Promise.all([store.read<Lane>(lane_key_for(bot)), store.read<Bot>(`bot:${bot.id}`)])
    const { runs, direct } = await run_observation(store, lane, { bot_id: bot.id }, told_run)
    const command = lane?.active_command ? await store.read<Command>(`command:${lane.active_command}`) : null
    const statuses = runs.map(({ status }) => status)
    const state = wallet_state(current ?? bot, lane ?? empty_lane(bot), command, statuses, now())
    const status = { ready: ready(), event_fence, state, runs, direct, fees_mist: wallet_fees(lane) }
    const fingerprint = JSON.stringify(status)
    if (!always && fingerprint === shared) return
    // A status that did not leave is not shared: the next one is sent whatever it holds.
    const sent = await send({ type: 'packet/agent_status', status: { ...status, sampled_at } })
    shared = sent ? fingerprint : ''
    if (sent) [sent_at, unheard] = [sampled_at, false]
  }
  /** One share at a time: two overlapping reads could otherwise send the older status last. */
  const share = (always = false): Promise<void> => {
    last = last.then(
      () => read_and_send(always),
      () => read_and_send(always)
    )
    return last
  }
  return {
    share,
    /** After each packet of the bot's socket: a watching owner is answered, a readiness change is told. */
    observed: async (packet?: ServerPacket | null) => {
      if (packet?.type === 'packet/agent_status_wanted') return share(true)
      // Only the answer to the last status that left quiets the bot: a late one names an older stamp.
      if (packet?.type === 'packet/agent_status_unwatched') return void (unheard ||= packet.sampled_at === sent_at)
      if (ready() === seen_ready) return
      seen_ready = ready()
      // A readiness change is a new baseline, often on a new socket: it is told even when nothing else moved.
      await share(true)
    },
  }
}
