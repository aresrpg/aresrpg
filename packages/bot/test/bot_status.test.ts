// SPDX-License-Identifier: LicenseRef-AresRPG-Source-Available
// © 2026 Sceat — All rights reserved. See LICENSE.
// What a hosted wallet tells its owner: the status it shares on its own socket, when it shares it, and when it stays quiet.
import { expect, test, describe } from 'bun:test'
import type { AgentStatus } from '@aresrpg/protocol'

import { owned_run_observation } from '../src/actor_observation.ts'
import { type BehaviorScript } from '../src/behavior_script.ts'
import { empty_lane } from '../src/control.ts'
import { create_status_sharer } from '../src/status_sharer.ts'
import { type ControlStore } from '../src/store.ts'
import { live_value, persistent_value } from '../src/store_projection.ts'

import { character, hero_runs, resource } from './fixture_game.ts'
import { put, runtime_fixture as fixture, fixture_bot } from './fixture.ts'

describe('status sharer', () => {
  const fixture = hero_runs
  const lane_key = `lane:mainnet:${fixture_bot.address}`
  const lane = { ...empty_lane(fixture_bot), lease_until: 60_000 }
  const objective = { title: 'Herbalist level 30', description: 'Gather, then craft.', steps: ['Gather plants'] }
  const run = {
    id: 'current',
    bot_id: fixture_bot.id,
    lane_key,
    character_id: 'hero',
    status: 'active',
    script: { version: '1', objective, tree: { type: 'wait' } },
  }

  /** A wallet's records as the sharer reads them; each share reports the status it sent, or none. */
  const wallet = (records: Readonly<Record<string, unknown>>) => {
    const rows = new Map<string, unknown>(Object.entries({ [`bot:${fixture_bot.id}`]: fixture_bot, ...records }))
    const sent: AgentStatus[] = []
    let connected = true
    let ready = true
    const sharer = create_status_sharer(
      { read: async (key: string) => rows.get(key) ?? null } as unknown as ControlStore,
      fixture_bot,
      7,
      () => ready,
      () => 1_000,
      () => 10,
      async (packet) => {
        if (!connected) return false
        if (packet.type === 'packet/agent_status') sent.push(packet.status)
        return true
      }
    )
    return {
      connect: (next: boolean) => {
        connected = next
        ready = next
      },
      put: (key: string, value: unknown) => rows.set(key, value),
      share: async (always = false) => {
        const before = sent.length
        await sharer.share(always)
        return sent.length > before ? sent.at(-1)! : null
      },
      observed: sharer.observed,
      sent,
    }
  }

  test('a hero run is told with its authored objective and issue; an ended run leaves the wallet idle', async () => {
    const w = wallet({ [lane_key]: { ...lane, runs: { hero: 'current' } }, 'behavior:current': run })
    expect(await w.share()).toMatchObject({
      state: 'active',
      runs: [{ id: 'current', character_id: 'hero', status: 'active', objective }],
    })
    w.put('behavior:current', { ...run, status: 'awaiting_ai', issue: 'Supplies unavailable' })
    expect(await w.share()).toMatchObject({
      state: 'awaiting_ai',
      runs: [{ status: 'awaiting_ai', issue: 'Supplies unavailable', objective }],
    })
    w.put('behavior:current', { ...run, status: 'completed' })
    expect(await w.share()).toMatchObject({ state: 'idle', runs: [{ status: 'completed' }] })
    w.put(lane_key, { ...lane, runs: { hero: 'current' }, paused: true })
    expect(await w.share()).toMatchObject({ state: 'paused' })
  })

  test('an unchanged status is not sent again; a status nobody received is the last until an owner asks', async () => {
    const w = wallet({ [lane_key]: lane })
    const pong = { type: 'packet/pong' as const, id: 0 }
    // The baseline became ready: that is told once.
    await w.observed(pong)
    expect(w.sent).toMatchObject([{ ready: true, state: 'idle', sampled_at: 10 }])
    expect(await w.share()).toBeNull()
    await w.observed(pong)
    expect(w.sent).toHaveLength(1)
    await w.observed({ type: 'packet/agent_status_wanted' })
    expect(w.sent).toHaveLength(2)
    // The answer to an older status quiets nothing; the answer to the last one does, until an owner asks.
    const unwatched = (sampled_at: number) => w.observed({ type: 'packet/agent_status_unwatched', sampled_at })
    await unwatched(9)
    w.put(lane_key, { ...lane, paused: true })
    expect(await w.share()).toMatchObject({ state: 'paused' })
    await unwatched(10)
    w.put(lane_key, lane)
    expect(await w.share()).toBeNull()
    await w.observed({ type: 'packet/agent_status_wanted' })
    expect(w.sent.at(-1)).toMatchObject({ state: 'idle' })
    // A quiet wallet still tells a change of readiness: a new socket needs its baseline.
    await unwatched(10)
    w.connect(false)
    await w.observed(pong)
    w.connect(true)
    await w.observed(pong)
    expect(w.sent.at(-1)).toMatchObject({ ready: true, state: 'idle' })
    expect(w.sent.filter(({ ready }) => ready)).toHaveLength(5)
  })

  /** A tree that harvests until its hero holds the level it was sent for. The fixture hero already does,
   * so its first tick ends it. `reason` is what its author wrote on the end. */
  const until_level = (reason?: string): BehaviorScript => ({
    version: '1',
    objective: { title: 'Reach level 1' },
    tree: {
      type: 'loop',
      child: {
        type: 'selector',
        children: [
          {
            type: 'sequence',
            children: [
              {
                type: 'condition',
                condition: { fact: { type: 'level', character_id: character.id }, op: 'gte', value: 1 },
              },
              { type: 'complete', ...(reason ? { reason } : {}) },
            ],
          },
          {
            type: 'action',
            action: { type: 'gather', character_id: character.id, item_type: resource.item_type, order: 'nearest' },
          },
        ],
      },
    },
  })
  /** The real control, run tick and store of one wallet, and the owner who watches its pushed status. */
  const watched = async () => {
    const f = await fixture()
    const sent: AgentStatus[] = []
    const sharer = create_status_sharer(
      f.store,
      f.bot,
      f.first_fence,
      () => true,
      () => f.clock.now,
      () => 10,
      async (packet) => {
        if (packet.type === 'packet/agent_status') sent.push(packet.status)
        return true
      }
    )
    let started = 0
    return {
      ...f,
      begin: (script: BehaviorScript) => {
        started += 1
        const idempotency_key = `start-${started}`
        return f.control.start_behavior(f.grant, {
          idempotency_key,
          script,
        })
      },
      /** The status this share sent to the owner, or null when it sent none. */
      share: async (always = false) => {
        const before = sent.length
        await sharer.share(always)
        return sent.length > before ? sent.at(-1)! : null
      },
    }
  }

  test('a run that ends because its target is reached is told with its reason until its hero starts again', async () => {
    const w = await watched()
    const run = await w.begin(until_level('objective_reached'))
    expect((await w.share())?.runs).toMatchObject([{ id: run.id, status: 'active' }])
    expect(await w.tick(run.id)).toBe('completed')
    // The ended run gave its slot back, and the owner is told why it ended.
    expect((await w.lane()).runs).toEqual({})
    const told = await w.share()
    expect(told).toMatchObject({
      state: 'idle',
      runs: [
        {
          id: run.id,
          character_id: character.id,
          status: 'completed',
          ended: 'objective_reached',
          objective: { title: 'Reach level 1' },
          fees_mist: '0',
        },
      ],
    })
    // Nothing moved: it is not sent twice. An owner who starts watching later is still told.
    expect(await w.share()).toBeNull()
    expect((await w.share(true))?.runs).toEqual(told!.runs)
    // A read of the bot says the same, and a restart of the bot keeps it.
    const read = await owned_run_observation(w.store, await w.lane(), { bot_id: w.bot.id })
    expect(read.runs).toMatchObject([{ id: run.id, status: 'completed', ended: 'objective_reached' }])
    const stored = persistent_value(w.key, await w.lane())
    expect(live_value(w.key, stored)).toMatchObject({ ended: { [run.id]: 'objective_reached' } })
    // The hero starts again: its last ending is no longer told.
    const again = await w.begin(until_level('objective_reached'))
    expect((await w.lane()).ended).toEqual({})
    const restarted = (await w.share())!.runs
    expect(restarted).toMatchObject([{ id: again.id, status: 'active' }])
    expect(restarted[0]).not.toHaveProperty('ended')
    await w.runtime.stop()
  })
})
