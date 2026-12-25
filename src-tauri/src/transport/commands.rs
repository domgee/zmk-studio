use futures::channel::{mpsc, oneshot};
use futures::lock::Mutex;
use futures::SinkExt;

use serde::{Deserialize, Serialize};

use tauri::ipc::InvokeBody;
use tauri::{command, ipc::Request, AppHandle, Emitter, Manager, State};

#[derive(Debug, Serialize, Deserialize)]
pub struct AvailableDevice {
    pub label: String,
    pub id: String,
}

#[derive(Debug)]
struct Connection {
    id: u64,
    sender: mpsc::Sender<Vec<u8>>,
    // Dropping this ends the write task, also while a write is stuck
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

/// What the write task of one connection needs
pub struct WriteHandle {
    pub id: u64,
    pub recv: mpsc::Receiver<Vec<u8>>,
    pub closed: oneshot::Receiver<()>,
}

impl ActiveConnection {
    /// Make a new connection the active one. The previous one ends
    pub async fn open(&self) -> WriteHandle {
        let (sender, recv) = mpsc::channel(5);
        let (_closer, closed) = oneshot::channel();

        let mut slot = self.slot.lock().await;
        slot.last_id += 1;
        let id = slot.last_id;
        slot.current = Some(Connection { id, sender, _closer });

        WriteHandle { id, recv, closed }
    }

    /// End the connection with this id. Get false when it was closed or replaced before, so a late task does not end a newer connection
    pub async fn end(&self, id: u64) -> bool {
        let mut slot = self.slot.lock().await;

        if slot.current.as_ref().is_some_and(|c| c.id == id) {
            slot.current = None;
            true
        } else {
            false
        }
    }

    pub async fn close(&self) {
        self.slot.lock().await.current = None;
    }

    pub async fn send(&self, data: Vec<u8>) -> Result<(), String> {
        // Release the lock before sending, so a stuck send does not block a close
        let sender = self.slot.lock().await.current.as_ref().map(|c| c.sender.clone());

        sender
            .ok_or("Not connected")?
            .send(data)
            .await
            .map_err(|e| format!("Failed to send to the device: {}", e))
    }
}

/// End a connection and tell the frontend, unless it closed the connection itself or opened a new one
pub async fn end_connection(app_handle: &AppHandle, id: u64) {
    if app_handle.state::<ActiveConnection>().end(id).await {
        if let Err(e) = app_handle.emit("connection_disconnected", ()) {
            println!("Failed to raise the disconnect: {}", e);
        }
    }
}

#[command]
pub async fn transport_send_data(
    req: Request<'_>,
    state: State<'_, ActiveConnection>,
) -> Result<(), String> {
    if let InvokeBody::Raw(data) = req.body() {
        state.send(data.clone()).await?;
    }

    Ok(())
}

#[command]
pub async fn transport_close(state: State<'_, ActiveConnection>) -> Result<(), ()> {
    state.close().await;

    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use futures::executor::block_on;
    use futures::{FutureExt, StreamExt};

    #[test]
    fn sent_data_arrives_in_order() {
        block_on(async {
            let connection = ActiveConnection::default();
            let mut handle = connection.open().await;

            connection.send(vec![1]).await.unwrap();
            connection.send(vec![2]).await.unwrap();

            assert_eq!(handle.recv.next().await, Some(vec![1]));
            assert_eq!(handle.recv.next().await, Some(vec![2]));
        });
    }

    #[test]
    fn send_fails_without_a_connection_or_after_the_write_task_ended() {
        block_on(async {
            let connection = ActiveConnection::default();
            assert_eq!(connection.send(vec![1]).await, Err("Not connected".to_string()));

            drop(connection.open().await);
            assert!(connection.send(vec![1]).await.is_err());
        });
    }

    #[test]
    fn close_signals_the_write_task() {
        block_on(async {
            let connection = ActiveConnection::default();
            let mut handle = connection.open().await;
            assert!((&mut handle.closed).now_or_never().is_none());

            connection.close().await;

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
            assert!(connection.send(vec![1]).await.is_ok());
            assert!(connection.end(new.id).await);
        });
    }
}
