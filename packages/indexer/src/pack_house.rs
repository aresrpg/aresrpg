// SPDX-License-Identifier: LicenseRef-AresRPG-Source-Available
// © 2026 Sceat — All rights reserved. See LICENSE.
//! The card pack house's money. The house emits no event: a purchase and a sell-back are read from
//! the objects of their transaction, exactly. The pot is a field of the shared `packs::House`, the
//! buyer's payment and the treasury's fee are coins, and what left all three was burned. PURE.
use std::collections::HashSet;

use sui_indexer_alt_framework::types::base_types::SuiAddress;
use sui_indexer_alt_framework::types::coin::Coin;
use sui_indexer_alt_framework::types::object::{Object, Owner};

use crate::analytics::MoneyDelta;
use crate::decode::Addr;
use crate::pipeline::{game_target, OwnedTx};

/// What one transaction did to the house and to the two wallets around it, in the house's coin.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct PackFlow {
    pub pot_before: u64,
    pub pot_after: u64,
    /// What the sender's coins lost, and gained.
    pub sender_spent: u64,
    pub sender_received: u64,
    /// What the house's treasury gained.
    pub treasury_gained: u64,
}

/// `House { id, treasury, game: TypeName, treasury_bps, burn_bps, pot, .. }`: the treasury and the pot.
pub(crate) fn house_head(bytes: &[u8]) -> Option<([u8; 32], u64)> {
    let treasury: [u8; 32] = bytes.get(32..64)?.try_into().ok()?;
    let mut at = 64;
    let mut name_len = 0usize;
    for shift in (0..).step_by(7).take(5) {
        let byte = *bytes.get(at)?;
        at += 1;
        name_len |= usize::from(byte & 0x7f) << shift;
        if byte & 0x80 == 0 {
            break;
        }
    }
    let pot = at.checked_add(name_len)?.checked_add(16)?;
    let pot: [u8; 8] = bytes.get(pot..pot.checked_add(8)?)?.try_into().ok()?;
    Some((treasury, u64::from_le_bytes(pot)))
}

/// The house among these objects, with the coin it holds.
fn house(objects: &[&Object]) -> Option<(String, [u8; 32], u64)> {
    objects.iter().find_map(|object| {
        let object_type = object.data.try_as_move()?;
        let tag = object_type.type_();
        if tag.module().as_str() != "packs" || tag.name().as_str() != "House" {
            return None;
        }
        let coin = tag.type_params().into_iter().next()?;
        let (treasury, pot) = house_head(object_type.contents())?;
        Some((coin.to_canonical_string(true), treasury, pot))
    })
}

fn held(objects: &[&Object], owner: &[u8; 32], coin: &str) -> u128 {
    objects
        .iter()
        .filter(|object| {
            matches!(object.owner(), Owner::AddressOwner(address) if address.as_ref() == owner)
        })
        .filter_map(|object| Coin::extract_balance_if_coin(object).ok().flatten())
        .filter(|(held, _)| held.to_canonical_string(true) == coin)
        .map(|(_, balance)| u128::from(balance))
        .sum()
}

/// The flow of a transaction that changed a house. `None` everywhere else.
pub(crate) fn flow(
    sender: &SuiAddress,
    inputs: &[&Object],
    outputs: &[&Object],
) -> Option<PackFlow> {
    let (coin, treasury, pot_after) = house(outputs)?;
    let (_, _, pot_before) = house(inputs)?;
    let sender: [u8; 32] = sender.as_ref().try_into().ok()?;
    let change = |owner: &[u8; 32]| (held(inputs, owner, &coin), held(outputs, owner, &coin));
    let amount = |value: u128| u64::try_from(value).unwrap_or(u64::MAX);
    let (sender_before, sender_after) = change(&sender);
    let (treasury_before, treasury_after) = change(&treasury);
    Some(PackFlow {
        pot_before,
        pot_after,
        sender_spent: amount(sender_before.saturating_sub(sender_after)),
        sender_received: amount(sender_after.saturating_sub(sender_before)),
        treasury_gained: amount(treasury_after.saturating_sub(treasury_before)),
    })
}

/// A flow is trusted only behind the game's own doors: they accept the real house type alone, so a
/// look-alike `packs::House` of another package never reaches them.
fn calls(tx: &OwnedTx, game_packages: &HashSet<String>, door: &str) -> bool {
    tx.move_calls
        .iter()
        .filter_map(|call| game_target(call, game_packages))
        .any(|target| target == door)
}

/// One purchase or one sell-back as dashboard money, and the buyer of a purchase.
pub(crate) fn deltas(
    txs: &[OwnedTx],
    game_packages: &HashSet<String>,
) -> (Vec<MoneyDelta>, Vec<Addr>) {
    let mut money = vec![];
    let mut openers = vec![];
    for tx in txs.iter().filter(|tx| tx.successful) {
        let Some(flow) = tx.pack else { continue };
        if calls(tx, game_packages, "api::buy_packs") {
            let pot_in = flow.pot_after.saturating_sub(flow.pot_before);
            money.push(MoneyDelta {
                pack_volume_kares: flow.sender_spent,
                pack_fee_kares: flow.treasury_gained,
                pack_pot_in_kares: pot_in,
                pack_burned_kares: flow
                    .sender_spent
                    .saturating_sub(flow.treasury_gained)
                    .saturating_sub(pot_in),
                pack_cards: tx
                    .events
                    .iter()
                    .filter(|event| event.module == "loot_box" && event.name == "LootBoxOpened")
                    .count() as u64,
                ..MoneyDelta::default()
            });
            openers.push(tx.sender);
        } else if calls(tx, game_packages, "api::sell_card") {
            money.push(MoneyDelta {
                pack_payout_kares: flow.pot_before.saturating_sub(flow.pot_after),
                ..MoneyDelta::default()
            });
        }
    }
    (money, openers)
}
