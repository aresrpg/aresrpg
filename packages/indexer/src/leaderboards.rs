// SPDX-License-Identifier: LicenseRef-AresRPG-Source-Available
// © 2026 Sceat — All rights reserved. See LICENSE.
//! Certified transaction facts, independent of connections and current ownership.

use std::collections::HashMap;

use anyhow::Result;
use serde::{Deserialize, Serialize};

use crate::decode::{self, Addr, Character, Id};
use crate::events;
use crate::ownership::ObjView;
use crate::publish::TxView;

pub const META_KEY: &str = "leaderboards:meta";
pub const CHANNEL: &str = "evt:leaderboards";

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Metric {
    Xp,
    Jobs,
    Marketplace,
}

impl Metric {
    pub fn key(self) -> &'static str {
        match self {
            Self::Xp => "xp",
            Self::Jobs => "jobs",
            Self::Marketplace => "marketplace",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Contribution {
    pub metric: Metric,
    pub address: Addr,
    pub amount: u64,
}

impl Contribution {
    pub fn new(metric: Metric, address: Addr, amount: u64) -> Self {
        Self {
            metric,
            address,
            amount,
        }
    }
}

fn characters(views: &[ObjView<'_>], game: &str) -> Result<HashMap<Id, Character>> {
    views
        .iter()
        .filter(|view| view.type_key.is(game, "character", "Character"))
        .map(|view| Ok((view.id, view.decode()?)))
        .collect()
}

fn gained_xp(tx: &TxView<'_>, game: &str) -> Result<Vec<Contribution>> {
    let before = characters(tx.inputs, game)?;
    let after = characters(tx.outputs, game)?;
    let mut gains = Vec::new();
    for (id, character) in after {
        let previous = before.get(&id).map_or(0, |row| row.experience);
        let amount = character
            .experience
            .checked_sub(previous)
            .ok_or_else(|| anyhow::anyhow!("Character XP decreased: {}", id.hex()))?;
        if amount > 0 {
            // Move awards XP only through winning settlement, whose guard requires
            // owner == ctx.sender. The authority gate pins this projection dependency.
            gains.push(Contribution::new(Metric::Xp, tx.sender, amount));
        }
    }
    Ok(gains)
}

pub fn extract(tx: &TxView<'_>, game: &str) -> Result<Vec<Contribution>> {
    let mut facts = gained_xp(tx, game)?;
    for event in tx.events.iter().filter(|event| event.package == game) {
        let (earner, job_xp) = match (event.module, event.name) {
            ("gathering", "ResourceGathered") => {
                let event: events::ResourceGathered = decode::from_bytes(event.bytes)?;
                (event.gatherer, event.job_xp_gained)
            }
            ("crafting", "Crafted") => {
                let event: events::Crafted = decode::from_bytes(event.bytes)?;
                (event.crafter, event.job_xp_gained)
            }
            _ => continue,
        };
        facts.push(Contribution::new(Metric::Jobs, earner, job_xp));
    }
    Ok(facts)
}
