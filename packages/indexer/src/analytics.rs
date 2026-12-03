// SPDX-License-Identifier: LicenseRef-AresRPG-Source-Available
// © 2026 Sceat — All rights reserved. See LICENSE.
//! Replay-safe dashboard facts and bucket policy.

use crate::decode::Addr;

pub const BUCKET_15M_MS: u64 = 15 * 60 * 1_000;
pub const HOUR_MS: u64 = 60 * 60 * 1_000;
pub const DAY_MS: u64 = 24 * 60 * 60 * 1_000;
pub const WEEK_MS: u64 = 7 * DAY_MS;
pub const INTERVAL_RETENTION_MS: u64 = 2 * DAY_MS;
pub const HOURLY_RETENTION_MS: u64 = 8 * DAY_MS;
/// Day, week and month series all keep 400 days.
pub const LONG_RETENTION_MS: u64 = 400 * DAY_MS;
pub const CHARACTER_CREATION_MIST: u64 = 10_000_000_000;

pub const ADDRESS_FIRST_SEEN_KEY: &str = "analytics:addresses";
/// The series of addresses that bought card packs, beside `active`.
pub const PACK_OPENERS: &str = "pack_openers";

pub fn bucket_15m(ts_ms: u64) -> u64 {
    ts_ms / BUCKET_15M_MS * BUCKET_15M_MS
}

pub fn bucket_day(ts_ms: u64) -> u64 {
    ts_ms / DAY_MS * DAY_MS
}

pub fn bucket_hour(ts_ms: u64) -> u64 {
    ts_ms / HOUR_MS * HOUR_MS
}

pub fn bucket_week(ts_ms: u64) -> u64 {
    let monday_offset = 4 * DAY_MS;
    ts_ms.saturating_sub(monday_offset) / WEEK_MS * WEEK_MS + monday_offset
}

// Howard Hinnant's civil calendar transform, kept local to avoid a calendar dependency.
fn civil_from_days(days: i64) -> (i64, i64) {
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1_460 + doe / 36_524 - doe / 146_096) / 365;
    let year = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let month = mp + if mp < 10 { 3 } else { -9 };
    (year + i64::from(month <= 2), month)
}

fn days_from_civil(year: i64, month: i64) -> i64 {
    let year = year - i64::from(month <= 2);
    let era = year.div_euclid(400);
    let yoe = year - era * 400;
    let shifted_month = month + if month > 2 { -3 } else { 9 };
    let doy = (153 * shifted_month + 2) / 5;
    era * 146_097 + yoe * 365 + yoe / 4 - yoe / 100 + doy - 719_468
}

pub fn bucket_month(ts_ms: u64) -> u64 {
    let (year, month) = civil_from_days((ts_ms / DAY_MS) as i64);
    (days_from_civil(year, month) as u64) * DAY_MS
}

pub fn activity_buckets(ts_ms: u64) -> [(&'static str, u64, u64, u64); 5] {
    [
        (
            "15m",
            bucket_15m(ts_ms),
            BUCKET_15M_MS,
            INTERVAL_RETENTION_MS,
        ),
        ("hour", bucket_hour(ts_ms), HOUR_MS, HOURLY_RETENTION_MS),
        ("day", bucket_day(ts_ms), DAY_MS, LONG_RETENTION_MS),
        ("week", bucket_week(ts_ms), WEEK_MS, LONG_RETENTION_MS),
        ("month", bucket_month(ts_ms), 31 * DAY_MS, LONG_RETENTION_MS),
    ]
}

pub fn expiry_seconds(bucket_ms: u64, bucket_width_ms: u64, retention_ms: u64) -> u64 {
    (bucket_ms + bucket_width_ms + retention_ms) / 1_000
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct MoneyDelta {
    pub item_royalty_mist: u64,
    pub character_royalty_mist: u64,
    pub character_creation_mist: u64,
    pub kolizeum_mist: u64,
    pub tournament_mist: u64,
    /// The treasury's fee on the KARES market, in the coin a trade paid it in: SUI or KARES.
    pub market_fee_mist: u64,
    pub market_fee_kares: u64,
    /// Card packs, in KARES: what buyers paid, the treasury's share of it, what reached the pot, what
    /// the pot paid for cards sold back, and what was burned. `pack_cards` counts the cards pulled.
    pub pack_volume_kares: u64,
    pub pack_fee_kares: u64,
    pub pack_pot_in_kares: u64,
    pub pack_payout_kares: u64,
    pub pack_burned_kares: u64,
    pub pack_cards: u64,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ActivityFact {
    pub address: Addr,
    pub ts_ms: u64,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CharacterFact {
    pub coordinate: String,
    pub delta: i8,
    pub ts_ms: u64,
}

impl CharacterFact {
    pub fn value(&self) -> String {
        serde_json::json!({ "ts_ms": self.ts_ms, "delta": self.delta }).to_string()
    }
}

pub fn series_key(domain: &str, tier: &str, bucket: u64) -> String {
    format!("analytics:{domain}:{tier}:{bucket}")
}
