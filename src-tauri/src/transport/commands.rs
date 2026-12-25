use async_std::future::timeout;
use futures::channel::{mpsc, oneshot};
use futures::future::{select, Either};
use futures::lock::Mutex;
use futures::SinkExt;

use serde::{Deserialize, Serialize};

use std::future::Future;
use std::time::Duration;

use tauri::async_runtime::JoinHandle;
use tauri::{command, AppHandle, Emitter, Manager, State};

#[derive(Debug, Serialize, Deserialize)]
pub struct AvailableDevice {
    pub label: String,
    pub id: String,
}

#[derive(Debug)]
struct Connection {
    id: u64,
    sender: mpsc::Sender<Vec<u8>>,
    // Dropping this ends the attempt or the write task, also while a write is stuck
    _closer: oneshot::Sender<()>,
}

#[derive(Debug, Default)]
struct Slot {
    last_id: u64,
    current: Option<Connection>,
}

#[derive(Debug, Default)]
pub struct ActiveConnection {
    slot: Mutex<Slot>,
}

/// What a connection attempt, and later the write task of the connection, needs
pub struct ConnectionHandle {
    pub id: u64,
    pub recv: mpsc::Receiver<Vec<u8>>,
    pub closed: oneshot::Receiver<()>,
}

impl ActiveConnection {
    /// Reserve the active connection when an attempt starts. The previous connection or attempt ends, so only the newest one can become active
    pub async fn open(&self) -> ConnectionHandle {
        let (sender, recv) = mpsc::channel(5);
        let (_closer, closed) = oneshot::channel();

        let mut slot = self.slot.lock().await;
        slot.last_id += 1;
        let id = slot.last_id;
        slot.current = Some(Connection { id, sender, _closer });

        ConnectionHandle { id, recv, closed }
    }

    /// End the connection with this id. Get false when it was closed or replaced before, so a late close does not end a newer connection
    pub async fn end(&self, id: u64) -> bool {
        let mut slot = self.slot.lock().await;

        if slot.current.as_ref().is_some_and(|c| c.id == id) {
            slot.current = None;
            true
        } else {
            false
        }
    }

    /// Send on the connection with this id. It fails when that one ended, so nothing reaches another keyboard
    pub async fn send(&self, id: u64, data: Vec<u8>) -> Result<(), String> {
        // Release the lock before sending, so a stuck send does not block a close
        let sender = self.slot.lock().await.current.as_ref().filter(|c| c.id == id).map(|c| c.sender.clone());

        sender
            .ok_or("Not connected")?
            .send(data)
            .await
            .map_err(|e| format!("Failed to send to the device: {}", e))
    }
}

/// Carry out a step of a connection attempt. It is dropped when the attempt is closed or replaced, or takes too long
pub async fn attempt<T>(
    closed: &mut oneshot::Receiver<()>,
    limit: Duration,
    step: impl Future<Output = Result<T, String>>,
) -> Result<T, String> {
    let step = timeout(limit, step);
    futures::pin_mut!(step);

    // Poll the close first, so a replaced attempt never succeeds
    match select(closed, step).await {
        Either::Left(_) => Err("The connection attempt was replaced".to_string()),
        Either::Right((result, _)) => result.unwrap_or(Err("The device took too long to connect".to_string())),
    }
}

/// A task that ends when this is dropped
pub struct ScopedTask(JoinHandle<()>);

impl ScopedTask {
    pub fn spawn(task: impl Future<Output = ()> + Send + 'static) -> Self {
        Self(tauri::async_runtime::spawn(task))
    }
}

impl Drop for ScopedTask {
    fn drop(&mut self) {
        self.0.abort();
    }
}

#[derive(Clone, Serialize)]
struct ConnectionData<'a> {
    id: u64,
    data: &'a [u8],
}

/// Hand received data to the frontend, with the connection it came from
pub fn emit_data(app_handle: &AppHandle, id: u64, data: &[u8]) {
    if let Err(e) = app_handle.emit("connection_data", ConnectionData { id, data }) {
        println!("Failed to hand RPC data to the frontend: {}", e);
    }
}

/// End a connection and tell the frontend, unless it closed the connection itself or opened a new one
pub async fn end_connection(app_handle: &AppHandle, id: u64) {
    if app_handle.state::<ActiveConnection>().end(id).await {
        if let Err(e) = app_handle.emit("connection_disconnected", id) {
            println!("Failed to raise the disconnect: {}", e);
        }
    }
}

#[command]
pub async fn transport_send_data(
    id: u64,
    data: Vec<u8>,
    state: State<'_, ActiveConnection>,
) -> Result<(), String> {
    state.send(id, data).await
}

#[command]
pub async fn transport_close(id: u64, state: State<'_, ActiveConnection>) -> Result<(), ()> {
    state.end(id).await;

    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use futures::executor::block_on;
    use futures::{FutureExt, StreamExt};

    const LONG: Duration = Duration::from_secs(60);

    #[test]
    fn sent_data_arrives_in_order() {
        block_on(async {
            let connection = ActiveConnection::default();
            let mut handle = connection.open().await;

            connection.send(handle.id, vec![1]).await.unwrap();
            connection.send(handle.id, vec![2]).await.unwrap();

            assert_eq!(handle.recv.next().await, Some(vec![1]));
            assert_eq!(handle.recv.next().await, Some(vec![2]));
        });
    }

    #[test]
    fn send_fails_without_a_connection_or_after_the_write_task_ended() {
        block_on(async {
            let connection = ActiveConnection::default();
            assert_eq!(connection.send(1, vec![1]).await, Err("Not connected".to_string()));

            let id = connection.open().await.id;
            assert!(connection.send(id, vec![1]).await.is_err());
        });
    }

    #[test]
    fn a_send_with_an_old_id_never_reaches_the_newer_connection() {
        block_on(async {
            let connection = ActiveConnection::default();
            let old = connection.open().await;
            let mut new = connection.open().await;

            assert_eq!(connection.send(old.id, vec![1]).await, Err("Not connected".to_string()));
            assert!(new.recv.next().now_or_never().is_none());
        });
    }

    #[test]
    fn close_signals_the_write_task() {
        block_on(async {
            let connection = ActiveConnection::default();
            let mut handle = connection.open().await;
            assert!((&mut handle.closed).now_or_never().is_none());

            assert!(connection.end(handle.id).await);

            assert!((&mut handle.closed).now_or_never().is_some());
            assert!(!connection.end(handle.id).await);
        });
    }

    #[test]
    fn a_late_end_leaves_a_newer_connection_alone() {
        block_on(async {
            let connection = ActiveConnection::default();
            let old = connection.open().await;
            let new = connection.open().await;

            assert!(!connection.end(old.id).await);
            assert!(connection.send(new.id, vec![1]).await.is_ok());
            assert!(connection.end(new.id).await);
        });
    }

    #[test]
    fn an_attempt_fails_when_a_newer_one_started_even_if_its_step_is_done() {
        block_on(async {
            let connection = ActiveConnection::default();
            let mut old = connection.open().await;
            let mut new = connection.open().await;

            assert!(attempt(&mut old.closed, LONG, async { Ok(()) }).await.is_err());
            assert_eq!(attempt(&mut new.closed, LONG, async { Ok(7) }).await, Ok(7));
        });
    }

    #[test]
    fn a_stalled_step_is_dropped_when_the_attempt_is_replaced() {
        block_on(async {
            let connection = ActiveConnection::default();
            let mut old = connection.open().await;
            let (alive, mut dropped) = oneshot::channel::<()>();
            let stalled = attempt(&mut old.closed, LONG, async move {
                let _alive = alive;
                futures::future::pending::<Result<(), String>>().await
            });

            let (result, _new) = futures::join!(stalled, connection.open());

            assert!(result.is_err());
            assert!((&mut dropped).now_or_never().is_some());
        });
    }

    #[test]
    fn a_stalled_step_ends_after_the_limit() {
        block_on(async {
            let connection = ActiveConnection::default();
            let mut handle = connection.open().await;
            let stalled = futures::future::pending::<Result<(), String>>();

            let result = attempt(&mut handle.closed, Duration::from_millis(10), stalled).await;

            assert_eq!(result, Err("The device took too long to connect".to_string()));
        });
    }
}
