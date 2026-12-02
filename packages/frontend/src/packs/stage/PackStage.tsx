// SPDX-License-Identifier: LicenseRef-AresRPG-Source-Available
// © 2026 Sceat — All rights reserved. See LICENSE.
// The card pack stage: the Yajin opens the pack while the purchase confirms, and the pulled card rises out
// of a light burst. It renders no words of its own; every word arrives in its props. Fills its parent box.

import { useEffect, useRef, type CSSProperties, type JSX, type PointerEvent } from 'react'

import { sprite_url } from './stage_assets.ts'
import { mount_stage, tilt_card, untilt_card, type StageController } from './stage_render.ts'
import {
  GRADE_COLOR,
  type PackGrade,
  type PackStageCard,
  type PackStageInput,
  type PackStageLabels,
  type PackTier,
} from './stage_times.ts'
import './pack_stage.css'
import './pack_overlay.css'
import './pack_card.css'

export type { PackGrade, PackStageCard } from './stage_times.ts'

const ATMOSPHERE: Readonly<Record<PackGrade, string>> = {
  common: 'ps-fx-motes',
  rare: 'ps-fx-embers',
  epic: 'ps-fx-wisps',
  legendary: 'ps-fx-sparks',
  secret: 'ps-fx-threads',
}

const lean = (event: Readonly<PointerEvent<HTMLDivElement>>): void =>
  tilt_card(event.currentTarget, event.clientX, event.clientY)
const settle = (event: Readonly<PointerEvent<HTMLDivElement>>): void => untilt_card(event.currentTarget)

const PackCard = ({ card, grade_label }: Readonly<{ card: PackStageCard; grade_label: string }>): JSX.Element => (
  <div
    className={`ps-tcg ${ATMOSPHERE[card.grade]}`}
    data-grade={card.grade}
    style={{ '--tc': GRADE_COLOR[card.grade] } as CSSProperties}
    onPointerMove={lean}
    onPointerLeave={settle}
  >
    <div className="ps-tcg-body">
      <div className="ps-tcg-win">
        <div className="ps-l ps-l-far">
          <img src={sprite_url(`scenes/${card.grade}`)} alt="" />
        </div>
        <div className="ps-l ps-l-fx" />
        <div className="ps-l ps-l-mob">
          <img src={card.mob_src} alt={card.name} />
        </div>
        <div className="ps-l ps-l-fg">
          <img src={sprite_url(`fg/${card.grade}`)} alt="" />
        </div>
        <div className="ps-l ps-l-ui">
          <div className="ps-gem">
            <span>{Array.from(grade_label)[0] ?? ''}</span>
          </div>
          <div className="ps-nameplate">
            <b>{card.name}</b>
            <span>
              <i>{card.stats}</i>
            </span>
          </div>
        </div>
        <div className="ps-l-glare" />
      </div>
      <div className="ps-tcg-rim" />
      <div className="ps-tcg-edge" />
    </div>
  </div>
)

export const PackStage = ({
  tier,
  card,
  labels,
  done,
}: Readonly<{
  tier: PackTier
  /** null while the purchase is still being confirmed */
  card: PackStageCard | null
  labels: PackStageLabels
  /** called once, when the card has landed */
  done: () => void
}>): JSX.Element => {
  const root = useRef<HTMLDivElement>(null)
  const latest = useRef<PackStageInput>({ card, labels, done })
  const stage = useRef<StageController | null>(null)
  useEffect(() => {
    // eslint-disable-next-line functional/immutable-data -- the mounted stage reads its latest props through this ref.
    latest.current = { card, labels, done }
  })
  useEffect(() => {
    const node = root.current
    if (!node) return
    const mounted = mount_stage(node, tier, () => latest.current)
    // eslint-disable-next-line functional/immutable-data -- this ref holds the controller of the stage this effect mounted.
    stage.current = mounted
    return () => {
      mounted.dispose()
      // eslint-disable-next-line functional/immutable-data -- the controller leaves with its stage.
      stage.current = null
    }
  }, [tier])
  const confirmed = card !== null
  useEffect(() => {
    if (confirmed) stage.current?.start()
  }, [confirmed, tier])
  const color = card ? GRADE_COLOR[card.grade] : GRADE_COLOR.common
  return (
    <div ref={root} className="pack-stage">
      <div className="ps-far" data-node="far">
        <img className="ps-backdrop" src={sprite_url('stage/backdrop')} alt="" />
        <i className="ps-moonglow" />
        <div className="ps-cone ps-c1" data-node="cone" />
        <div className="ps-cone ps-c2" data-node="cone" />
        <div className="ps-sunburst" data-node="sunburst" />
      </div>
      <div className="ps-mid" data-node="mid">
        <img className="ps-prop ps-lantern" src={sprite_url('stage/lantern')} alt="" />
        <i className="ps-lampglow" />
        <img className="ps-prop ps-banner" src={sprite_url('stage/banner')} alt="" />
      </div>
      <div className="ps-world" data-node="world">
        <div className="ps-floor" />
        <div className="ps-dim" data-node="dim" />
        <div className="ps-packglow" data-node="packglow" />
        <div className="ps-lpool" data-node="lpool" />
        <div className="ps-rays" data-node="rays" />
        <div className="ps-motes" data-node="motes" />
        <div className="ps-blob" data-node="blob_pack" />
        <div className="ps-blob" data-node="blob_yajin" />
        <div data-node="actors_back" />
        <img className="ps-spr" data-node="pack" alt="" />
        <img className="ps-spr ps-yajin" data-node="yajin" alt="" />
        <div data-node="actors_front" />
        <div className="ps-cardwrap" data-node="cardwrap">
          <div className="ps-sil" data-node="sil" />
          <div className="ps-cardhost" data-node="cardhost">
            {card ? <PackCard card={card} grade_label={labels.grade} /> : null}
          </div>
        </div>
        <div data-node="fxlayer" />
      </div>
      <div className="ps-near" data-node="near">
        <img className="ps-prop ps-crates" src={sprite_url('stage/crates')} alt="" />
        <img className="ps-prop ps-near-lantern" src={sprite_url('stage/lantern')} alt="" />
      </div>
      <div className="ps-vig" />
      <div className="ps-spell" data-node="spell">
        <small data-node="spell_caption" />
        <b data-node="spell_name" />
        <i />
      </div>
      <div className="ps-speed" data-node="speed" />
      <div className="ps-bars">
        <i />
        <i />
      </div>
      <div className="ps-flash" />
      <div className="ps-coins" data-node="coins" />
      <div className="ps-bigmult" data-node="bigmult">
        {card ? `×${card.pay_multiple}` : null}
      </div>
      <div className="ps-slams" style={{ '--sc': color } as CSSProperties}>
        <div className="ps-slam ps-slam-grade" data-node="slam_grade">
          <b>{labels.grade}</b>
          <span>{card?.name}</span>
        </div>
        <div className="ps-slam ps-slam-money" data-node="slam_money">
          <b>{card?.floor}</b>
        </div>
      </div>
    </div>
  )
}
