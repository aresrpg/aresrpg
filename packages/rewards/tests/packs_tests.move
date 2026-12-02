// SPDX-License-Identifier: LicenseRef-AresRPG-Source-Available
// © 2026 Sceat — All rights reserved. See LICENSE.
#[test_only]
module aresrpg_rewards::packs_tests;

use aresrpg_rewards::{amounts, community::{Self, CommunityPool}, packs::{Self, House}, test_coin::{Self, TEST_COIN}};
use sui::{clock, coin::{Self, Coin}, coin_registry::Currency, test_scenario::{Self, Scenario}};

const TREASURY: address = @0xA;
const PLAYER: address = @0xB;
const TIER: address = @0x71;
const CARD: address = @0xCA;

public struct Game has drop {}
public struct Stranger has drop {}

/// A treasury-created house with a 100-token tier and an 80-token card; the player holds 1,000.
fun fixture(treasury_bps: u64, burn_bps: u64, creator: address): (Scenario, CommunityPool<TEST_COIN>, Currency<TEST_COIN>) {
  let mut s = test_scenario::begin(TREASURY);
  test_coin::mint(amounts::community_tokens() + 1_000, 9, true, s.ctx());
  s.next_tx(TREASURY);
  let (currency, mut supply) = test_coin::take(&s);
  let clock = clock::create_for_testing(s.ctx());
  let pool = community::create(supply.split(amounts::community_tokens(), s.ctx()).into_balance(), TREASURY, &clock, s.ctx());
  clock.destroy_for_testing();
  transfer::public_transfer(supply, PLAYER);
  s.next_tx(creator);
  packs::create<TEST_COIN, Game>(&pool, treasury_bps, burn_bps, s.ctx());
  s.next_tx(TREASURY);
  let mut house = s.take_shared<House<TEST_COIN>>();
  packs::set_pack_price(&mut house, TIER.to_id(), 100, s.ctx());
  packs::set_card_price(&mut house, CARD.to_id(), 80, s.ctx());
  test_scenario::return_shared(house);
  s.next_tx(PLAYER);
  (s, pool, currency)
}

fun finish(s: Scenario, pool: CommunityPool<TEST_COIN>, currency: Currency<TEST_COIN>) {
  community::destroy_for_testing(pool);
  test_scenario::return_to_address(@0xC, currency);
  s.end();
}

fun buy(s: &mut Scenario, currency: &mut Currency<TEST_COIN>, count: u64, amount: u64) {
  let mut house = s.take_shared<House<TEST_COIN>>();
  let mut wallet = s.take_from_address<Coin<TEST_COIN>>(PLAYER);
  packs::buy(&mut house, currency, TIER.to_id(), count, wallet.split(amount, s.ctx()), s.ctx());
  transfer::public_transfer(wallet, PLAYER);
  test_scenario::return_shared(house);
  s.next_tx(PLAYER);
}

fun sell<Game: drop>(s: &mut Scenario, proof: Game, card: address) {
  let mut house = s.take_shared<House<TEST_COIN>>();
  transfer::public_transfer(packs::sell(&mut house, proof, card.to_id(), s.ctx()), PLAYER);
  test_scenario::return_shared(house);
  s.next_tx(PLAYER);
}

#[test]
fun a_sale_splits_three_ways_and_the_pot_buys_cards_back_until_the_treasury_empties_it() {
  let (mut s, pool, mut currency) = fixture(100, 100, TREASURY);
  let supply = currency.total_supply().destroy_some();
  buy(&mut s, &mut currency, 3, 300);
  assert!(currency.total_supply().destroy_some() == supply - 3, 0);
  sell(&mut s, Game {}, CARD);
  s.next_tx(TREASURY);
  let mut house = s.take_shared<House<TEST_COIN>>();
  assert!(packs::pot(&house) == 214 && packs::card_price(&house, CARD.to_id()) == 80 && packs::pack_price(&house, TIER.to_id()) == 100, 1);
  let share = s.take_from_sender<Coin<TEST_COIN>>();
  assert!(share.value() == 3, 2);
  packs::deposit(&mut house, share);
  coin::burn_for_testing(packs::withdraw(&mut house, 217, s.ctx()));
  assert!(packs::pot(&house) == 0, 3);
  test_scenario::return_shared(house);
  s.next_tx(PLAYER);
  let refund = s.take_from_sender<Coin<TEST_COIN>>();
  assert!(refund.value() == 80, 4);
  coin::burn_for_testing(refund);
  finish(s, pool, currency);
}

#[test]
fun a_house_without_shares_keeps_the_whole_price() {
  let (mut s, pool, mut currency) = fixture(0, 0, TREASURY);
  buy(&mut s, &mut currency, 1, 100);
  let house = s.take_shared<House<TEST_COIN>>();
  assert!(packs::pot(&house) == 100, 0);
  test_scenario::return_shared(house);
  finish(s, pool, currency);
}

#[test, expected_failure(abort_code = 5, location = aresrpg_rewards::packs)]
fun a_short_pot_refuses_the_sell_back() {
  let (mut s, pool, currency) = fixture(100, 100, TREASURY);
  sell(&mut s, Game {}, CARD);
  finish(s, pool, currency);
}

#[test, expected_failure(abort_code = 4, location = aresrpg_rewards::packs)]
fun only_the_game_can_ask_for_a_payout() {
  let (mut s, pool, mut currency) = fixture(100, 100, TREASURY);
  buy(&mut s, &mut currency, 1, 100);
  sell(&mut s, Stranger {}, CARD);
  finish(s, pool, currency);
}

#[test, expected_failure(abort_code = 2, location = aresrpg_rewards::packs)]
fun a_removed_price_stops_the_sale() {
  let (mut s, pool, mut currency) = fixture(100, 100, TREASURY);
  s.next_tx(TREASURY);
  let mut house = s.take_shared<House<TEST_COIN>>();
  packs::set_pack_price(&mut house, TIER.to_id(), 0, s.ctx());
  test_scenario::return_shared(house);
  s.next_tx(PLAYER);
  buy(&mut s, &mut currency, 1, 100);
  finish(s, pool, currency);
}

#[test, expected_failure(abort_code = 3, location = aresrpg_rewards::packs)]
fun the_payment_must_be_exact() {
  let (mut s, pool, mut currency) = fixture(100, 100, TREASURY);
  buy(&mut s, &mut currency, 2, 199);
  finish(s, pool, currency);
}

#[test, expected_failure(abort_code = 1, location = aresrpg_rewards::packs)]
fun shares_cannot_exceed_the_price() {
  let (s, pool, currency) = fixture(9_000, 1_001, TREASURY);
  finish(s, pool, currency);
}

#[test, expected_failure(abort_code = 0, location = aresrpg_rewards::packs)]
fun only_the_treasury_creates_a_house() {
  let (s, pool, currency) = fixture(100, 100, PLAYER);
  finish(s, pool, currency);
}

#[test, expected_failure(abort_code = 0, location = aresrpg_rewards::packs)]
fun only_the_treasury_sets_prices() {
  let (mut s, pool, currency) = fixture(100, 100, TREASURY);
  let mut house = s.take_shared<House<TEST_COIN>>();
  packs::set_pack_price(&mut house, TIER.to_id(), 1, s.ctx());
  test_scenario::return_shared(house);
  finish(s, pool, currency);
}

#[test, expected_failure(abort_code = 0, location = aresrpg_rewards::packs)]
fun only_the_treasury_withdraws() {
  let (mut s, pool, mut currency) = fixture(100, 100, TREASURY);
  buy(&mut s, &mut currency, 1, 100);
  let mut house = s.take_shared<House<TEST_COIN>>();
  coin::burn_for_testing(packs::withdraw(&mut house, 1, s.ctx()));
  test_scenario::return_shared(house);
  finish(s, pool, currency);
}

#[test, expected_failure(abort_code = 0, location = aresrpg_rewards::packs)]
fun only_the_treasury_sets_card_prices() {
  let (mut s, pool, currency) = fixture(100, 100, TREASURY);
  let mut house = s.take_shared<House<TEST_COIN>>();
  packs::set_card_price(&mut house, CARD.to_id(), 1, s.ctx());
  test_scenario::return_shared(house);
  finish(s, pool, currency);
}

#[test, expected_failure(abort_code = 2, location = aresrpg_rewards::packs)]
fun a_pack_tier_is_not_a_card_the_house_buys() {
  let (mut s, pool, mut currency) = fixture(100, 100, TREASURY);
  buy(&mut s, &mut currency, 1, 100);
  sell(&mut s, Game {}, TIER);
  finish(s, pool, currency);
}
