//! Graceful shutdown: on SIGTERM (podman stop) or Ctrl+C the listener stops accepting, open
//! requests may finish, and long-lived streams that watch [`Shutdown`] (the SSE event stream) end
//! so their clients reconnect elsewhere. Whatever is still open after the grace period is dropped.

use std::{future::Future, time::Duration};

use axum::Router;
use tokio::{net::TcpListener, sync::watch};

/// How long open connections may take to finish after the shutdown signal.
pub const DEFAULT_GRACE: Duration = Duration::from_secs(10);

/// Cloneable shutdown flag.
#[derive(Clone)]
pub struct Shutdown {
    tx: watch::Sender<bool>,
}

impl Default for Shutdown {
    fn default() -> Self {
        Self::new()
    }
}

impl Shutdown {
    pub fn new() -> Self {
        let (tx, _) = watch::channel(false);
        Self { tx }
    }

    pub fn trigger(&self) {
        self.tx.send_replace(true);
    }

    pub fn is_triggered(&self) -> bool {
        *self.tx.borrow()
    }

    /// Resolves once [`Shutdown::trigger`] has been called (immediately if it already was).
    pub fn wait(&self) -> impl Future<Output = ()> + Send + use<> {
        let mut rx = self.tx.subscribe();
        async move {
            let _ = rx.wait_for(|triggered| *triggered).await;
        }
    }
}

/// Resolves on Ctrl+C or, on Unix, SIGTERM.
pub async fn os_signal() {
    let ctrl_c = async {
        let _ = tokio::signal::ctrl_c().await;
    };
    #[cfg(unix)]
    let terminate = async {
        match tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate()) {
            Ok(mut sig) => {
                sig.recv().await;
            }
            Err(_) => std::future::pending::<()>().await,
        }
    };
    #[cfg(not(unix))]
    let terminate = std::future::pending::<()>();
    tokio::select! {
        () = ctrl_c => {},
        () = terminate => {},
    }
}

/// Serves `app` until an OS signal (or `shutdown.trigger()`), then shuts down gracefully, giving
/// open connections at most `grace` to finish.
pub async fn serve(
    listener: TcpListener,
    app: Router,
    shutdown: Shutdown,
    grace: Duration,
) -> std::io::Result<()> {
    let on_signal = shutdown.clone();
    tokio::spawn(async move {
        os_signal().await;
        tracing::info!("shutdown signal received; draining connections");
        on_signal.trigger();
    });

    let graceful = axum::serve(listener, app).with_graceful_shutdown(shutdown.wait());
    let deadline = {
        let done = shutdown.wait();
        async move {
            done.await;
            tokio::time::sleep(grace).await;
        }
    };
    tokio::select! {
        res = graceful => res,
        () = deadline => {
            tracing::warn!("connections still open {grace:?} after the shutdown signal; exiting");
            Ok(())
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn wait_resolves_after_trigger_and_when_already_triggered() {
        let sd = Shutdown::new();
        let waiter = tokio::spawn(sd.wait());
        assert!(!sd.is_triggered());
        sd.clone().trigger();
        tokio::time::timeout(Duration::from_secs(1), waiter)
            .await
            .expect("wait resolves")
            .unwrap();
        tokio::time::timeout(Duration::from_secs(1), sd.wait())
            .await
            .expect("already triggered");
    }
}
