// SPDX-License-Identifier: LicenseRef-AresRPG-Source-Available
// © 2026 Sceat — All rights reserved. See LICENSE.
/// pack house: one pot that sells card packs and buys the cards back. The game rolls and burns;
/// this module only moves the currency. Buying is never limited. A sell-back waits while the pot
/// holds less than the card's price, and the treasury deposits and withdraws at will.
module aresrpg_rewards::packs;

use aresrpg_rewards::{community::{Self, CommunityPool}, tournament_rewards::portion};
use std::type_name::{Self, TypeName};
use sui::{balance::{Self, Balance}, coin::Coin, coin_registry::{Self, Currency}, vec_map::{Self, VecMap}};

const ENotTreasury: u64 = 0;
const EShares: u64 = 1;
const ENotSold: u64 = 2; // not a pack tier of this house, or not one of its cards
const EPayment: u64 = 3;
const ENotGame: u64 = 4;
const EPotShort: u64 = 5; // the client reads this as "temporarily out of funds"

public struct House<phantom Token> has key {
  id: UID,
  treasury: address,
  game: TypeName, // the game's proof that it burned the card it asks to be paid for
  treasury_bps: u64,
  burn_bps: u64,
  pot: Balance<Token>,
  // Plain maps, not tables: a client reads every price in one object read, and the rows are few.
  packs: VecMap<ID, u64>, // pack tier → what a pack costs
  cards: VecMap<ID, u64>, // card template → what the house pays for it
}


/// The community pool exists only for the funded currency and names its treasury, so it proves both.
public fun create<Token, Game: drop>(
  community: &CommunityPool<Token>, treasury_bps: u64, burn_bps: u64, ctx: &mut TxContext,
) {
  assert!(ctx.sender() == community::treasury(community), ENotTreasury);
  open<Token, Game>(treasury_bps, burn_bps, ctx);
}

fun open<Token, Game: drop>(treasury_bps: u64, burn_bps: u64, ctx: &mut TxContext) {
  assert!(treasury_bps + burn_bps <= 10_000, EShares);
  transfer::share_object(House<Token> {
    id: object::new(ctx), treasury: ctx.sender(), game: type_name::with_original_ids<Game>(),
    treasury_bps, burn_bps, pot: balance::zero(), packs: vec_map::empty(), cards: vec_map::empty(),
  });
}

/// Set what a pack of this tier costs. Zero stops selling it.
public fun set_pack_price<Token>(house: &mut House<Token>, tier: ID, price: u64, ctx: &TxContext) {
  assert!(ctx.sender() == house.treasury, ENotTreasury);
  set(&mut house.packs, tier, price);
}

/// Set what the house pays for this card. Zero stops buying it back.
public fun set_card_price<Token>(house: &mut House<Token>, card: ID, price: u64, ctx: &TxContext) {
  assert!(ctx.sender() == house.treasury, ENotTreasury);
  set(&mut house.cards, card, price);
}

fun set(prices: &mut VecMap<ID, u64>, id: ID, price: u64) {
  if (prices.contains(&id)) { prices.remove(&id); };
  if (price > 0) prices.insert(id, price);
}

public fun deposit<Token>(house: &mut House<Token>, payment: Coin<Token>) {
  house.pot.join(payment.into_balance());
}

public fun withdraw<Token>(house: &mut House<Token>, amount: u64, ctx: &mut TxContext): Coin<Token> {
  assert!(ctx.sender() == house.treasury, ENotTreasury);
  let coin = house.pot.split(amount).into_coin(ctx);
  coin
}

/// Take the exact price of `count` packs and split it: treasury, burn, and the rest to the pot.
public fun buy<Token>(
  house: &mut House<Token>, currency: &mut Currency<Token>, tier: ID, count: u64, mut payment: Coin<Token>,
  ctx: &mut TxContext,
) {
  let paid = price(&house.packs, tier) * count;
  assert!(payment.value() == paid, EPayment);
  let to_treasury = payment.split(portion(paid, house.treasury_bps), ctx);
  let to_burn = payment.split(portion(paid, house.burn_bps), ctx);
  if (to_treasury.value() > 0) transfer::public_transfer(to_treasury, house.treasury) else to_treasury.destroy_zero();
  if (to_burn.value() > 0) coin_registry::burn(currency, to_burn) else to_burn.destroy_zero();
  house.pot.join(payment.into_balance());
}

/// The game burned one `card`; pay its price to the seller. Aborts while the pot is short.
public fun sell<Token, Game: drop>(
  house: &mut House<Token>, _burned: Game, card: ID, ctx: &mut TxContext,
): Coin<Token> {
  assert!(house.game == type_name::with_original_ids<Game>(), ENotGame);
  let paid = price(&house.cards, card);
  assert!(house.pot.value() >= paid, EPotShort);
  let coin = house.pot.split(paid).into_coin(ctx);
  coin
}

public fun pot<Token>(house: &House<Token>): u64 { house.pot.value() }

public fun pack_price<Token>(house: &House<Token>, tier: ID): u64 { price(&house.packs, tier) }
public fun card_price<Token>(house: &House<Token>, card: ID): u64 { price(&house.cards, card) }

fun price(prices: &VecMap<ID, u64>, id: ID): u64 {
  assert!(prices.contains(&id), ENotSold);
  prices[&id]
}

#[test_only]
/// The sender becomes the treasury; the game's tests have no community pool to prove it with.
public fun create_for_testing<Token, Game: drop>(treasury_bps: u64, burn_bps: u64, ctx: &mut TxContext) {
  open<Token, Game>(treasury_bps, burn_bps, ctx);
}
