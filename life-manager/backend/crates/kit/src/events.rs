//! The event bus: an in-process `tokio::sync::broadcast` channel, optionally bridged over Redis
//! pub/sub so that processes running different domains see each other's events.
//!
//! - `EVENT_BUS=local`: in-process only (the monolith's default, so parallel test runs against the
//!   same Redis never see each other's events).
//! - `EVENT_BUS=redis`: every emitted event is also `PUBLISH`ed as `{"origin", "event"}` on
//!   `hermes:events:<database name>`; a subscriber task (only in processes that consume remote
//!   events: the platform's SSE stream, the knight event triggers) re-emits locally whatever other
//!   processes published, skipping its own `origin`. Both sides reconnect with backoff.
//!
//! Delivery across processes is at-most-once: an event published while Redis or a subscriber is
//! down is lost. Consumers must treat events as hints (refetch, recompute from the database), which
//! is what the web client already does: it invalidates its queries when the stream (re)connects.

use std::{
    sync::{Arc, Weak},
    time::{Duration, Instant},
};

use futures::StreamExt;
use hermes_domain::{events::SystemEvent, internal::InternalEvent};
use serde::{Deserialize, Serialize, de::DeserializeOwned};
use tokio::sync::{broadcast, mpsc};
use uuid::Uuid;

/// In-process buffer per subscriber; slow subscribers skip what they missed (`Lagged`).
pub const DEFAULT_BUS_CAPACITY: usize = 256;
/// Events waiting to be published; when Redis is slow or down, newer events are dropped.
const PUBLISH_QUEUE_CAPACITY: usize = 1024;
const MIN_BACKOFF: Duration = Duration::from_millis(250);
const MAX_BACKOFF: Duration = Duration::from_secs(30);
const CONNECT_TIMEOUT: Duration = Duration::from_secs(3);

/// `EVENT_BUS`: how a process shares its events.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum EventBusMode {
    Local,
    Redis,
}

impl EventBusMode {
    /// `EVENT_BUS` (`local` / `redis`, case-insensitive), else `default`.
    pub fn from_env_or(default: Self) -> Result<Self, String> {
        match crate::config::env_trimmed("EVENT_BUS") {
            None => Ok(default),
            Some(v) => Self::parse(&v)
                .ok_or_else(|| format!("EVENT_BUS must be `local` or `redis`, got `{v}`")),
        }
    }

    pub fn parse(raw: &str) -> Option<Self> {
        match raw.trim().to_ascii_lowercase().as_str() {
            "local" => Some(Self::Local),
            "redis" => Some(Self::Redis),
            _ => None,
        }
    }

    pub fn as_str(self) -> &'static str {
        match self {
            Self::Local => "local",
            Self::Redis => "redis",
        }
    }
}

/// Redis channel carrying the `SystemEvent`s of one database.
pub fn system_events_channel(database_name: &str) -> String {
    format!("hermes:events:{database_name}")
}

/// Redis channel carrying the service-to-service `InternalEvent`s of one database (never relayed
/// to the SSE stream).
pub fn internal_events_channel(database_name: &str) -> String {
    format!("hermes:internal:{database_name}")
}

#[derive(Serialize, Deserialize)]
struct Envelope<T> {
    origin: Uuid,
    event: T,
}

struct BusInner<T> {
    tx: broadcast::Sender<T>,
    origin: Uuid,
    channel: Option<String>,
    outbound: Option<mpsc::Sender<String>>,
}

/// A cloneable handle on one bus; clones share the channel.
pub struct Bus<T> {
    inner: Arc<BusInner<T>>,
}

impl<T> Clone for Bus<T> {
    fn clone(&self) -> Self {
        Self {
            inner: Arc::clone(&self.inner),
        }
    }
}

/// The `SystemEvent` bus (SSE stream, knight event triggers).
pub type EventBus = Bus<SystemEvent>;

/// The `InternalEvent` bus (goal rollups, study time, check-in notes: the derived-data workers).
pub type InternalBus = Bus<InternalEvent>;

impl<T> Bus<T>
where
    T: Clone + Send + Sync + Serialize + DeserializeOwned + 'static,
{
    /// In-process only.
    pub fn local() -> Self {
        let (tx, _) = broadcast::channel(DEFAULT_BUS_CAPACITY);
        Self {
            inner: Arc::new(BusInner {
                tx,
                origin: Uuid::new_v4(),
                channel: None,
                outbound: None,
            }),
        }
    }

    /// Bridged over Redis `channel`. Spawns the publisher task, and the subscriber task when
    /// `subscribe` is set; must be called inside a Tokio runtime. Never fails: an unreachable Redis
    /// is retried in the background.
    pub fn redis(client: redis::Client, channel: impl Into<String>, subscribe: bool) -> Self {
        let channel = channel.into();
        let (tx, _) = broadcast::channel(DEFAULT_BUS_CAPACITY);
        let (out_tx, out_rx) = mpsc::channel(PUBLISH_QUEUE_CAPACITY);
        let inner = Arc::new(BusInner {
            tx,
            origin: Uuid::new_v4(),
            channel: Some(channel.clone()),
            outbound: Some(out_tx),
        });
        tokio::spawn(run_publisher(client.clone(), channel.clone(), out_rx));
        if subscribe {
            tokio::spawn(run_subscriber(client, channel, Arc::downgrade(&inner)));
        }
        Self { inner }
    }

    /// Delivers `event` to this process' subscribers and, when bridged, queues it for Redis.
    pub fn emit(&self, event: T) {
        if let Some(out) = &self.inner.outbound {
            match serde_json::to_string(&Envelope {
                origin: self.inner.origin,
                event: event.clone(),
            }) {
                Ok(payload) => {
                    if out.try_send(payload).is_err() {
                        tracing::warn!("event bus publish queue full; dropping an event");
                    }
                }
                Err(e) => tracing::warn!("event bus could not serialize an event: {e}"),
            }
        }
        let _ = self.inner.tx.send(event);
    }

    /// Receives every event emitted in this process, plus (bridged, subscribing buses) the events
    /// other processes published.
    pub fn subscribe(&self) -> broadcast::Receiver<T> {
        self.inner.tx.subscribe()
    }

    pub fn is_bridged(&self) -> bool {
        self.inner.outbound.is_some()
    }

    pub fn channel(&self) -> Option<&str> {
        self.inner.channel.as_deref()
    }

    pub fn origin(&self) -> Uuid {
        self.inner.origin
    }
}

/// Exponential backoff between `MIN_BACKOFF` and `MAX_BACKOFF`.
struct Backoff(Duration);

impl Backoff {
    fn new() -> Self {
        Self(MIN_BACKOFF)
    }
    fn reset(&mut self) {
        self.0 = MIN_BACKOFF;
    }
    fn next_delay(&mut self) -> Duration {
        let current = self.0;
        self.0 = (self.0 * 2).min(MAX_BACKOFF);
        current
    }
}

async fn run_publisher(client: redis::Client, channel: String, mut rx: mpsc::Receiver<String>) {
    let mut conn: Option<redis::aio::MultiplexedConnection> = None;
    let mut backoff = Backoff::new();
    // While Redis is unreachable, events are dropped until this instant instead of trying to
    // connect for each one.
    let mut retry_at: Option<Instant> = None;
    let mut dropped: u64 = 0;

    while let Some(payload) = rx.recv().await {
        if conn.is_none() {
            if retry_at.is_some_and(|t| Instant::now() < t) {
                dropped += 1;
                continue;
            }
            match tokio::time::timeout(CONNECT_TIMEOUT, client.get_multiplexed_async_connection())
                .await
            {
                Ok(Ok(c)) => {
                    if dropped > 0 {
                        tracing::warn!(
                            "event bus reconnected to Redis; {dropped} event(s) were dropped while it was unreachable"
                        );
                    }
                    conn = Some(c);
                    backoff.reset();
                    retry_at = None;
                    dropped = 0;
                }
                Ok(Err(e)) => {
                    let delay = backoff.next_delay();
                    tracing::warn!("event bus cannot reach Redis ({e}); retrying in {delay:?}");
                    retry_at = Some(Instant::now() + delay);
                    dropped += 1;
                    continue;
                }
                Err(_) => {
                    let delay = backoff.next_delay();
                    tracing::warn!(
                        "event bus timed out connecting to Redis; retrying in {delay:?}"
                    );
                    retry_at = Some(Instant::now() + delay);
                    dropped += 1;
                    continue;
                }
            }
        }
        if let Some(c) = conn.as_mut() {
            let res: redis::RedisResult<i64> = redis::cmd("PUBLISH")
                .arg(&channel)
                .arg(&payload)
                .query_async(c)
                .await;
            if let Err(e) = res {
                tracing::warn!("event bus PUBLISH failed ({e}); reconnecting");
                conn = None;
                dropped += 1;
            }
        }
    }
}

async fn run_subscriber<T>(client: redis::Client, channel: String, bus: Weak<BusInner<T>>)
where
    T: Clone + Send + Sync + DeserializeOwned + 'static,
{
    let mut backoff = Backoff::new();
    loop {
        let Some(origin) = bus.upgrade().map(|b| b.origin) else {
            return;
        };
        let connected = tokio::time::timeout(CONNECT_TIMEOUT, async {
            let mut pubsub = client.get_async_pubsub().await?;
            pubsub.subscribe(&channel).await?;
            Ok::<_, redis::RedisError>(pubsub)
        })
        .await;
        match connected {
            Ok(Ok(pubsub)) => {
                backoff.reset();
                tracing::info!("event bus subscribed to Redis channel {channel}");
                let mut messages = pubsub.into_on_message();
                while let Some(msg) = messages.next().await {
                    let Some(inner) = bus.upgrade() else {
                        return;
                    };
                    match serde_json::from_slice::<Envelope<T>>(msg.get_payload_bytes()) {
                        Ok(envelope) if envelope.origin != origin => {
                            let _ = inner.tx.send(envelope.event);
                        }
                        Ok(_) => {}
                        Err(e) => tracing::debug!("event bus ignored a malformed message: {e}"),
                    }
                }
                tracing::warn!("event bus lost its Redis subscription; reconnecting");
            }
            Ok(Err(e)) => tracing::warn!("event bus cannot subscribe to Redis ({e})"),
            Err(_) => tracing::warn!("event bus timed out subscribing to Redis"),
        }
        tokio::time::sleep(backoff.next_delay()).await;
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::Utc;

    fn task_event(action: &str) -> SystemEvent {
        SystemEvent::TaskMutated {
            task_id: Uuid::now_v7(),
            action: action.to_string(),
            status: "todo".to_string(),
            timestamp: Utc::now(),
        }
    }

    #[test]
    fn mode_parsing() {
        assert_eq!(EventBusMode::parse(" Redis "), Some(EventBusMode::Redis));
        assert_eq!(EventBusMode::parse("local"), Some(EventBusMode::Local));
        assert_eq!(EventBusMode::parse("kafka"), None);
        assert_eq!(
            system_events_channel("hermes_os"),
            "hermes:events:hermes_os"
        );
    }

    #[tokio::test]
    async fn local_bus_delivers_to_every_subscriber() {
        let bus = EventBus::local();
        let mut a = bus.subscribe();
        let mut b = bus.clone().subscribe();
        bus.emit(task_event("created"));
        assert!(matches!(
            a.recv().await.unwrap(),
            SystemEvent::TaskMutated { .. }
        ));
        assert!(matches!(
            b.recv().await.unwrap(),
            SystemEvent::TaskMutated { .. }
        ));
        assert!(!bus.is_bridged());
    }

    /// Two bridged buses (as in two service processes) see each other's events exactly once and
    /// never their own echo. Runs only when `REDIS_URL` points at a reachable Redis.
    #[tokio::test]
    async fn redis_bridge_fans_events_out_between_processes() {
        let Some(url) = crate::config::env_trimmed("REDIS_URL") else {
            eprintln!("skipping: REDIS_URL is not set");
            return;
        };
        let client = redis::Client::open(url.as_str()).expect("valid REDIS_URL");
        if tokio::time::timeout(
            Duration::from_secs(2),
            client.get_multiplexed_async_connection(),
        )
        .await
        .map(|r| r.is_err())
        .unwrap_or(true)
        {
            eprintln!("skipping: Redis at {url} is unreachable");
            return;
        }

        let channel = format!("hermes:events:bus_test_{}", Uuid::now_v7().simple());
        // `todos` publishes only; `platform` subscribes (SSE fan-in).
        let todos = EventBus::redis(client.clone(), channel.clone(), false);
        let platform = EventBus::redis(client.clone(), channel.clone(), true);
        let mut platform_rx = platform.subscribe();
        let mut todos_rx = todos.subscribe();

        // Wait until the subscriber is attached: re-publish a probe until it arrives.
        let mut attached = false;
        for _ in 0..50 {
            todos.emit(task_event("probe"));
            if let Ok(Ok(_)) =
                tokio::time::timeout(Duration::from_millis(100), platform_rx.recv()).await
            {
                attached = true;
                break;
            }
        }
        assert!(
            attached,
            "platform never received an event from todos over Redis"
        );
        while todos_rx.try_recv().is_ok() {}

        let action_of = |ev: &SystemEvent| match ev {
            SystemEvent::TaskMutated { action, .. } => action.clone(),
            _ => String::new(),
        };
        todos.emit(task_event("created"));
        // Late probes may still be in flight; skip them.
        let got = tokio::time::timeout(Duration::from_secs(5), async {
            loop {
                let ev = platform_rx.recv().await.expect("open channel");
                if action_of(&ev) != "probe" {
                    return ev;
                }
            }
        })
        .await
        .expect("event within 5s");
        assert_eq!(action_of(&got), "created");
        // The emitter's own subscribers get it locally, once (todos doesn't subscribe to Redis).
        assert_eq!(action_of(&todos_rx.try_recv().unwrap()), "created");
        assert!(todos_rx.try_recv().is_err());

        // A subscribing bus drops the echo of its own events: exactly one local copy.
        let mut platform_self_rx = platform.subscribe();
        platform.emit(task_event("own"));
        tokio::time::sleep(Duration::from_millis(500)).await;
        let mut own_copies = 0;
        while let Ok(ev) = platform_self_rx.try_recv() {
            if action_of(&ev) == "own" {
                own_copies += 1;
            }
        }
        assert_eq!(own_copies, 1, "own event must arrive once (no Redis echo)");
    }
}
