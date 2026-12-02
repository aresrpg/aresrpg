// SPDX-License-Identifier: LicenseRef-AresRPG-Source-Available
// © 2026 Sceat — All rights reserved. See LICENSE.
//! Leaderboard contributions: who earned what, from certified fights, events and objects.

use super::*;
use crate::decode;
use crate::leaderboards::{Contribution, Metric};
use crate::pipeline::OwnedObj;

/// Character `object` with `xp` experience.
fn hero(object: u8, xp: u64) -> OwnedObj {
    let base = character(id(object), OwnerKind::Object(id(200)));
    let mut value: decode::Character = decode::from_bytes(&base.bytes).unwrap();
    value.experience = xp;
    OwnedObj {
        bytes: bcs(&value),
        ..base
    }
}

/// Contributions of one transaction sent by `addr(99)`.
fn contributions(
    inputs: Vec<OwnedObj>,
    outputs: Vec<OwnedObj>,
    events: Vec<OwnedEvent>,
) -> anyhow::Result<Vec<Contribution>> {
    let writes = try_run(&[OwnedTx {
        sender: addr(99),
        inputs,
        outputs,
        events,
        ..tx()
    }])?;
    Ok(leaderboard(&writes))
}

#[test]
fn experience_credits_the_sender_and_job_experience_its_earner() {
    // Settlement credits gained XP to the sender; a new character counts from zero.
    let gained = contributions(
        vec![hero(10, 100)],
        vec![hero(10, 250), hero(12, 60)],
        vec![],
    );
    let mut gained = gained.unwrap();
    gained.sort_by_key(|fact| fact.amount);
    assert_eq!(
        gained,
        [
            Contribution::new(Metric::Xp, addr(99), 60),
            Contribution::new(Metric::Xp, addr(99), 150)
        ]
    );
    // A custody transfer changes no experience and earns nothing.
    assert!(
        contributions(vec![hero(10, 250)], vec![hero(10, 250)], vec![])
            .unwrap()
            .is_empty()
    );
    assert!(contributions(vec![hero(10, 250)], vec![hero(10, 100)], vec![]).is_err());

    // Job XP comes from gathering and crafting only.
    let gathered = game_event(
        "gathering",
        "ResourceGathered",
        &(
            "world",
            1u32,
            2u32,
            addr(2),
            "wheat",
            1u8,
            17u64,
            10u64,
            false,
        ),
    );
    let crafted = game_event(
        "crafting",
        "Crafted",
        &(id(1), id(10), addr(2), id(3), 100u16, 10u16, 300u64),
    );
    let fed = game_event("pet", "PetFed", &(id(5), addr(2), 500u64));
    assert_eq!(
        contributions(vec![], vec![], vec![gathered, crafted, fed]).unwrap(),
        [
            Contribution::new(Metric::Jobs, addr(2), 10),
            Contribution::new(Metric::Jobs, addr(2), 300)
        ]
    );
}
