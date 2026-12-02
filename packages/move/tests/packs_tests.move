// SPDX-License-Identifier: LicenseRef-AresRPG-Source-Available
// © 2026 Sceat — All rights reserved. See LICENSE.
#[test_only]
module aresrpg::packs_tests;

use aresrpg::{api, item, loot_box, protected_policy, version};
use aresrpg_control::admin;
use aresrpg_math::consumable_effect;
use aresrpg_rewards::{packs::{Self, House}, test_coin::{Self, TEST_COIN as KARES}};
use aresrpg_seed::{item_rows, registry};
use kiosk::personal_kiosk;
use sui::{coin::{Self, Coin}, coin_registry::Currency, kiosk, package::Publisher, random, test_scenario, transfer_policy};

const OWNER: address = @0xA;

// The production path: pay and roll in one call, claim the cards, then sell one back. `sell_other`
// tries to sell an item the house never priced.
fun run(sell_other: bool) {
  let mut scenario = test_scenario::begin(@0x0);
  random::create_for_testing(scenario.ctx());
  scenario.next_tx(OWNER);
  item::test_init(scenario.ctx());
  loot_box::test_init(scenario.ctx());
  version::test_init(scenario.ctx());
  test_coin::mint(1_000, 9, true, scenario.ctx());
  packs::create_for_testing<KARES, api::CardBurned>(100, 100, scenario.ctx());
  scenario.next_tx(OWNER);
  let publisher = scenario.take_from_sender<Publisher>();
  let (policy, policy_cap) = transfer_policy::new<item::Item>(&publisher, scenario.ctx());
  let protected = protected_policy::for_testing<item::Item>(&publisher, scenario.ctx());
  publisher.burn();
  let admin = admin::cap_for_testing(scenario.ctx());
  let mut root = registry::registry_for_testing(scenario.ctx());
  let mut tier = item_rows::template_for_testing(b"pack".to_string(), b"consumable".to_string(), scenario.ctx());
  item_rows::set_effect(&admin, &mut root, &mut tier, consumable_effect::loot_box(), scenario.ctx());
  let card = item_rows::template_for_testing(b"card".to_string(), b"relic".to_string(), scenario.ctx());
  let mut tables = scenario.take_shared<loot_box::LootRegistry>();
  loot_box::add_loot_reward(&admin, &mut root, &mut tables, &tier, &card, 1, 1, scenario.ctx());
  let mut house = scenario.take_shared<House<KARES>>();
  packs::set_pack_price(&mut house, item_rows::template_id(&tier), 100, scenario.ctx());
  packs::set_card_price(&mut house, item_rows::template_id(&card), 80, scenario.ctx());
  let mut currency = scenario.take_from_address<Currency<KARES>>(@0xC);
  let mut wallet = scenario.take_from_sender<Coin<KARES>>();
  let version = scenario.take_shared<version::Version>();
  let randomness = scenario.take_shared<random::Random>();
  api::buy_packs(&mut house, &mut currency, wallet.split(200, scenario.ctx()), &tables, &tier, 2, &randomness, &version, scenario.ctx());
  assert!(packs::pot(&house) == 196, 0);
  assert!(sui::event::events_by_type<loot_box::LootBoxOpened>().length() == 2, 1);
  test_scenario::return_shared(tables);
  test_scenario::return_shared(house);
  test_scenario::return_shared(version);
  test_scenario::return_shared(randomness);
  test_scenario::return_to_address(@0xC, currency);

  scenario.next_tx(OWNER);
  let (mut kiosk, cap) = kiosk::new(scenario.ctx());
  let personal = personal_kiosk::new(&mut kiosk, cap, scenario.ctx());
  let cap = personal_kiosk::borrow(&personal);
  let version = scenario.take_shared<version::Version>();
  let randomness = scenario.take_shared<random::Random>();
  let claims = vector[scenario.take_from_sender<loot_box::BoxClaim>(), scenario.take_from_sender<loot_box::BoxClaim>()];
  let plans = vector[api::prepare_fight_loot(&card, option::none()), api::prepare_fight_loot(&card, option::none())];
  api::claim_loot_batch(claims, plans, &mut kiosk, &personal, &policy, &randomness, &version, scenario.ctx());
  let card_id = object::last_created(scenario.ctx());
  let mut entropy = random::new_generator_from_seed_for_testing(b"other");
  let other = item::mint(&tier, 1, &mut entropy, scenario.ctx());
  let other_id = object::id(&other);
  item::deposit(&mut kiosk, cap, &policy, option::none(), other);
  let mut house = scenario.take_shared<House<KARES>>();
  let paid = api::sell_card(&mut house, &mut kiosk, cap, &protected, if (sell_other) other_id else card_id, &version, scenario.ctx());
  assert!(paid.value() == 80 && packs::pot(&house) == 116, 2);
  assert!(!kiosk.has_item(card_id) && kiosk.item_count() == 2, 3);
  wallet.join(paid);
  assert!(wallet.value() == 880, 4);
  coin::burn_for_testing(wallet);
  test_scenario::return_shared(house);
  test_scenario::return_shared(version);
  test_scenario::return_shared(randomness);
  transfer::public_transfer(kiosk, OWNER);
  personal_kiosk::transfer_to_sender(personal, scenario.ctx());
  item_rows::destroy_for_testing(tier);
  item_rows::destroy_for_testing(card);
  registry::destroy_for_testing(root);
  admin::destroy_for_testing(admin);
  protected_policy::destroy_for_testing(protected, scenario.ctx());
  transfer_policy::destroy_and_withdraw(policy, policy_cap, scenario.ctx()).into_balance().destroy_zero();
  scenario.end();
}

#[test]
fun a_paid_roll_becomes_cards_and_one_card_sells_back_for_its_price() { run(false); }

#[test, expected_failure(abort_code = 2, location = aresrpg_rewards::packs)]
fun the_house_pays_only_for_its_own_cards() { run(true); }
