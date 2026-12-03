// SPDX-License-Identifier: LicenseRef-AresRPG-Source-Available
// © 2026 Sceat — All rights reserved. See LICENSE.
//! AresRPG indexer — the chain's one projectionist.
//!
//! Streams Sui checkpoints and projects the game's LIVE state into FalkorDB:
//! graph (live truth), analytics, per-address sales history, and pub/sub (the live wire).
//! The ONLY writer of this Redis; everything it stores
//! is a re-derivable cache of public chain truth. Contract: README.md.
//!
//! Config is TWO game-specific ids (original package + latest upgrade) — type
//! origins and the start checkpoint derive from chain state at boot.

mod analytics;
mod analytics_totals;
mod boot;
mod character_changes;
mod character_deletions;
mod decode;
mod events;
mod graph;
mod ingestion;
mod leaderboard_store;
mod leaderboards;
mod market_prices;
mod market_volume;
mod notification_events;
mod notification_loot;
mod ownership;
mod pack_house;
mod personal_kiosk;
mod pipeline;
mod publish;
mod store;
mod tournament;
mod trade_tokens;

use anyhow::{Context, Result};
use clap::Parser;
use sui_indexer_alt_framework::ingestion::{
    ingestion_client::IngestionClientArgs, streaming_client::StreamingClientArgs, ClientArgs,
    IngestConcurrencyConfig, IngestionConfig,
};
use sui_indexer_alt_framework::pipeline::sequential::SequentialConfig;
use sui_indexer_alt_framework::pipeline::IngestionConfig as PipelineIngestionConfig;
use sui_indexer_alt_framework::{Indexer, IndexerArgs};
use tracing::info;
use url::Url;

use crate::pipeline::AresHandler;
use crate::store::FalkorStore;

#[derive(Parser, Debug)]
#[command(
    name = "aresrpg-indexer",
    version,
    about = "AresRPG chain projectionist"
)]
struct Args {
    /// Framework indexer args (--first-checkpoint / --last-checkpoint / --pipeline).
    #[clap(flatten)]
    indexer: IndexerArgs,

    /// gRPC checkpoint streaming source; when set, streams live with the remote
    /// store as backfill. Unset = remote-store polling only.
    #[clap(flatten)]
    streaming: StreamingClientArgs,

    /// HTTP checkpoint store (backfill + polling source).
    #[arg(
        long,
        env = "REMOTE_STORE_URL",
        default_value = "https://checkpoints.testnet.sui.io"
    )]
    remote_store_url: Url,

    /// The FalkorDB instance (graph + zsets + pub/sub — the one store).
    #[arg(long, env = "REDIS_URL", default_value = "redis://127.0.0.1:6379")]
    redis_url: String,

    /// The game package's ORIGINAL id — type origins match against it.
    #[arg(long, env = "PACKAGE_ORIGINAL")]
    package_original: String,

    /// The game package's LATEST upgrade id — validates the lineage at boot.
    #[arg(long, env = "PACKAGE_LATEST")]
    package_latest: String,

    /// The seed (living-content) package's ORIGINAL id. The store binds to it at boot.
    #[arg(long, env = "SEED_PACKAGE_ORIGINAL")]
    seed_package_original: String,

    /// The KARES market's fee pool, the treasury it pays and the KARES coin type. All three or none:
    /// a network without the market counts no market fee.
    #[arg(long, env = "KARES_MARKET_POOL", requires_all = ["kares_treasury", "kares_coin_type"])]
    kares_market_pool: Option<String>,
    #[arg(long, env = "KARES_TREASURY", requires = "kares_market_pool")]
    kares_treasury: Option<String>,
    #[arg(long, env = "KARES_COIN_TYPE", requires = "kares_market_pool")]
    kares_coin_type: Option<String>,

    /// Official GraphQL endpoint for boot derivation (lineage + publish
    /// checkpoint). Mainnet: https://sui-mainnet.mystenlabs.com/graphql
    #[arg(
        long,
        env = "GRAPHQL_URL",
        default_value = "https://graphql.testnet.sui.io/graphql"
    )]
    graphql_url: String,

    /// Ceiling on concurrent checkpoint fetches against the shared public
    /// bucket: the framework's adaptive default causes 429 storms there.
    #[arg(
        long = "ingest-max-concurrency",
        env = "INGEST_MAX_CONCURRENCY",
        default_value_t = 16
    )]
    ingest_max_concurrency: usize,
}

/// A connection string with its userinfo stripped — `redis://user:pw@host:6379`
/// becomes `redis://***@host:6379`. Boot logs name the endpoint the administrator
/// needs to recognise; the credential in it is not part of that fact, and logs
/// outlive the process in places the secret store does not reach.
fn redacted_url(url: &str) -> String {
    let Some((scheme, rest)) = url.split_once("://") else {
        return url.to_string();
    };
    match rest.rsplit_once('@') {
        Some((_, host)) => format!("{scheme}://***@{host}"),
        None => url.to_string(),
    }
}

#[tokio::main]
async fn main() -> Result<()> {
    dotenvy::dotenv().ok();
    tracing_subscriber::fmt()
        .with_target(false)
        .with_env_filter(
            tracing_subscriber::EnvFilter::try_from_default_env()
                .unwrap_or_else(|_| tracing_subscriber::EnvFilter::new("info")),
        )
        .init();

    let mut args = Args::parse();
    let package_original = pipeline::canonical(&args.package_original)?;
    let seed_package_original = pipeline::canonical(&args.seed_package_original)?;
    let package_latest = pipeline::canonical(&args.package_latest)?;

    let store = FalkorStore::new(&args.redis_url)
        .await
        .context("connecting store")?;

    // ── boot derivation: two ids in, everything else from chain state ──
    let mut boot_conn = store::connect(&args.redis_url)
        .await
        .context("boot connection")?;
    boot::ensure_indexes(&mut boot_conn).await?;
    boot::bind_projection(&mut boot_conn, &package_original, &seed_package_original).await?;
    boot::bind_analytics_schema(&mut boot_conn).await?;
    // A RESUMING deploy (a watermark exists) never touches the network at boot
    // (README): lineage was validated when the store was fresh, and the store
    // itself is bound to its chain by the chain-id guard.
    let fresh = !boot::has_watermark(&mut boot_conn).await?;
    if !fresh {
        let initialized: bool = redis::cmd("EXISTS")
            .arg(leaderboards::META_KEY)
            .query_async(&mut boot_conn)
            .await?;
        anyhow::ensure!(
            initialized,
            "leaderboards require a complete replay from original publication; rebuild this disposable indexer store"
        );
    }
    if fresh {
        args.indexer.first_checkpoint = Some(
            boot::publish_checkpoint(&args.graphql_url, &package_original)
                .await
                .context("deriving the start checkpoint")?,
        );
    }
    let activity_lineage = boot::activity_lineage(
        &mut boot_conn,
        &args.graphql_url,
        &package_original,
        &package_latest,
        fresh,
    )
    .await?;

    info!(
        redis_url = %redacted_url(&args.redis_url),
        package_original = %package_original,
        seed_package_original = %seed_package_original,
        package_latest = %package_latest,
        remote_store_url = %redacted_url(args.remote_store_url.as_str()),
        streaming_url = ?args
            .streaming
            .streaming_url
            .as_ref()
            .map(|url| redacted_url(&url.to_string())),
        first_checkpoint = ?args.indexer.first_checkpoint,
        "starting AresRPG indexer"
    );

    let client_args = ClientArgs {
        ingestion: IngestionClientArgs {
            remote_store_url: Some(args.remote_store_url),
            ..Default::default()
        },
        streaming: args.streaming,
    };

    let ingestion_config = IngestionConfig {
        ingest_concurrency: IngestConcurrencyConfig::Adaptive {
            initial: 1,
            min: 1,
            max: args.ingest_max_concurrency,
            dead_band: None,
        },
        ..IngestionConfig::default()
    };

    let registry = prometheus::Registry::new();
    let (archive, streaming, gap_fill) =
        ingestion::clients(client_args, &ingestion_config, &registry)?;
    let mut indexer = Indexer::with_ingestion_clients(
        store,
        args.indexer,
        archive,
        streaming,
        gap_fill,
        ingestion_config,
        None,
        &registry,
    )
    .await
    .context("creating indexer")?;

    let market = match (
        &args.kares_market_pool,
        &args.kares_treasury,
        &args.kares_coin_type,
    ) {
        (Some(pool), Some(treasury), Some(coin)) => {
            Some(pipeline::MarketFees::new(pool, treasury, coin)?)
        }
        _ => None,
    };
    // The ONE pipeline: objects → graph; transactions/events → analytics, sales, and pub/sub.
    indexer
        .sequential_pipeline(
            AresHandler::new(&package_original, &package_latest, &activity_lineage)?
                .with_market(market),
            // Explicit channel sizes: the framework defaults derive them from num_cpus/2,
            // which is 0 under a 1-CPU container limit, and mpsc::channel(0) panics at boot.
            // Sized for one sequential pipeline, not cores.
            SequentialConfig {
                ingestion: PipelineIngestionConfig {
                    subscriber_channel_size: Some(4),
                },
                processor_channel_size: Some(4),
                pipeline_depth: Some(4),
                ..SequentialConfig::default()
            },
        )
        .await
        .context("registering ares pipeline")?;

    info!("pipeline registered; running");
    let mut service = indexer.run().await.context("starting indexer service")?;
    service.join().await.context("joining indexer service")?;
    info!("indexer stopped");
    Ok(())
}

#[cfg(test)]
#[path = "../test/redis.rs"]
mod test_redis;

#[cfg(test)]
#[path = "../test/core.rs"]
mod core_suite;

#[cfg(test)]
#[path = "../test/gates.rs"]
mod gates;
