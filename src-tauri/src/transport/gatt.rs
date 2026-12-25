use async_std::future::timeout;
use futures::channel::oneshot;
use futures::future::{ready, select};
use futures::FutureExt;
use futures::{StreamExt, TryFutureExt};

use std::future::Future;
use std::time::Duration;
use uuid::Uuid;

use bluest::{Adapter, Characteristic, ConnectionEvent, Device, DeviceId};

use tauri::{command, AppHandle, State};

use super::commands::{attempt, emit_data, end_connection, ActiveConnection, ConnectionHandle, ScopedTask};

const SVC_UUID: Uuid = Uuid::from_u128(0x00000000_0196_6107_c967_c5cfb1c2482a);
const RPC_CHRC_UUID: Uuid = Uuid::from_u128(0x00000001_0196_6107_c967_c5cfb1c2482a);

// The smallest value every link carries
const MIN_PART_LEN: usize = 20;
// The largest value that fits the L2CAP buffers of a ZMK keyboard. A longer one would need prepared writes, which it refuses
const MAX_PART_LEN: usize = 62;

fn max_part_len(reported: Option<usize>) -> usize {
    reported.unwrap_or(MIN_PART_LEN).clamp(MIN_PART_LEN, MAX_PART_LEN)
}

// Write the parts one after the other and stop at the first failure
async fn write_chunks<'d, F, Fut, E>(data: &'d [u8], max: usize, mut write: F) -> Result<(), E>
where
    F: FnMut(&'d [u8]) -> Fut,
    Fut: Future<Output = Result<(), E>>,
{
    for part in data.chunks(max) {
        write(part).await?;
    }

    Ok(())
}

// Leave time for the pairing dialog of the system
const CONNECT_TIMEOUT: Duration = Duration::from_secs(30);

// A subscribed keyboard. The adapter must live as long as the connection
struct Subscribed {
    adapter: Adapter,
    device: Device,
    characteristic: Characteristic,
    notify_task: ScopedTask,
}

#[command]
pub async fn gatt_connect(
    id: String,
    app_handle: AppHandle,
    state: State<'_, ActiveConnection>,
) -> Result<u64, String> {
    let device_id = id;
    let ConnectionHandle { id, mut recv, mut closed } = state.open().await;

    let subscribed = attempt(&mut closed, CONNECT_TIMEOUT, subscribe(&device_id, id, &app_handle)).await;
    let Subscribed { adapter, device, characteristic, notify_task } = match subscribed {
        Ok(s) => s,
        Err(e) => {
            state.end(id).await;
            return Err(e);
        }
    };

    let ah = app_handle.clone();
    let disconnect_task = ScopedTask::spawn(async move {
        // Need to keep adapter from being dropped while active/connected
        let a = adapter;

        if let Ok(mut events) = a.device_connection_events(&device).await {
            while let Some(ev) = events.next().await {
                if ev == ConnectionEvent::Disconnected {
                    end_connection(&ah, id).await;
                }
            }
        };
    });

    tauri::async_runtime::spawn(async move {
        // End these tasks together with this one
        let _tasks = (notify_task, disconnect_task);
        let max = max_part_len(characteristic.max_write_len().ok());

        let write_all = async {
            while let Some(data) = recv.next().await {
                if let Err(e) = write_chunks(&data, max, |part| characteristic.write(part)).await {
                    println!("Failed to write to the RPC characteristic: {}", e.message());
                    break;
                }
            }
        };

        futures::pin_mut!(write_all);
        select(write_all, closed).await;

        end_connection(&app_handle, id).await;
    });

    Ok(id)
}

// Connect to the keyboard and wait for the subscription, or the answer to the first request can be lost
async fn subscribe(device_id: &str, id: u64, app_handle: &AppHandle) -> Result<Subscribed, String> {
    let adapter = Adapter::default().await.ok_or("Failed to access the BT adapter".to_string())?;

    adapter.wait_available().await.map_err(|e| format!("Failed to wait for the BT adapter access: {}", e.message()))?;

    let device_id: DeviceId = serde_json::from_str(device_id).map_err(|e| format!("Unknown device: {}", e))?;
    let device = adapter.open_device(&device_id).await.map_err(|e| format!("Failed to open the device: {}", e.message()))?;

    if !device.is_connected().await {
        adapter.connect_device(&device).await.map_err(|e| format!("Failed to connect to the device: {}", e.message()))?;
    }

    let service = device
        .discover_services_with_uuid(SVC_UUID)
        .await
        .map_err(|e| format!("Failed to find the device services: {}", e.message()))?
        .get(0)
        .cloned()
        .ok_or("Failed to connect: Unable to locate the required studio GATT service".to_string())?;

    let characteristic = service
        .discover_characteristics_with_uuid(RPC_CHRC_UUID)
        .await
        .map_err(|e| format!("Failed to find the studio service characteristics: {}", e.message()))?
        .get(0)
        .cloned()
        .ok_or("Failed to connect: Unable to locate the required studio GATT characteristic".to_string())?;

    let (subscribed_tx, subscribed_rx) = oneshot::channel();
    let c = characteristic.clone();
    let ah = app_handle.clone();
    let notify_task = ScopedTask::spawn(async move {
        let mut n = match c.notify().await {
            Ok(n) => n,
            Err(e) => {
                let _ = subscribed_tx.send(Err(format!("Failed to subscribe to the device: {}", e.message())));
                return;
            }
        };
        let _ = subscribed_tx.send(Ok(()));

        while let Some(item) = n.next().await {
            match item {
                Ok(vn) => emit_data(&ah, id, &vn),
                Err(e) => {
                    println!("RPC notification stream failed: {}", e.message());
                    break;
                }
            }
        }

        // End the connection, since no answer can arrive anymore
        end_connection(&ah, id).await;
    });

    subscribed_rx.await.unwrap_or(Err("Failed to subscribe to the device".to_string()))?;

    Ok(Subscribed { adapter, device, characteristic, notify_task })
}

#[cfg(target_os = "macos")]
async fn check_connected(adapter: &Adapter, device: &Device) -> bool {
    if let Ok(()) = adapter.connect_device(&device).await {
        true
    } else {
        false
    }
}

#[cfg(not(target_os = "macos"))]
async fn check_connected(_: &Adapter, device: &Device) -> bool {
    device.is_connected().await
}

const ADAPTER_TIMEOUT: Duration = Duration::from_secs(2);

#[command]
pub async fn gatt_list_devices() -> Result<Vec<super::commands::AvailableDevice>, ()> {
    let adapter = Adapter::default()
        .map(|a| a.ok_or(()))
        .and_then(|a| async {
            timeout(ADAPTER_TIMEOUT, a.wait_available())
                .await
                .map_err(|_| ())
                .map(|_| a)
        })
        .await;

    let mut ret = vec![];

    if let Ok(a) = adapter {
        let devices = a
            .discover_devices(&[SVC_UUID])
            .await
            .expect("GET DEVICES!")
            .take_until(async_std::task::sleep(Duration::from_secs(2)))
            .filter_map(|d| ready(d.ok()));

        futures::pin_mut!(devices);

        while let Some(device) = devices.next().await {
            if check_connected(&a, &device).await {
                let label = device.name_async().await.unwrap_or("Unknown".to_string());
                let id = serde_json::to_string(&device.id()).unwrap();

                ret.push(super::commands::AvailableDevice { label, id });
            } else {
                println!("Device isn't connected: {:?}", device);
            }
        }
    }

    Ok(ret)
}

#[cfg(test)]
mod tests {
    use super::*;
    use futures::executor::block_on;

    fn written_parts(data: &[u8], max: usize) -> Vec<Vec<u8>> {
        let mut parts = vec![];
        let result: Result<(), ()> = block_on(write_chunks(data, max, |part| {
            parts.push(part.to_vec());
            ready(Ok(()))
        }));

        assert_eq!(result, Ok(()));
        parts
    }

    #[test]
    fn splits_in_order_without_loss() {
        let data: Vec<u8> = (0..130).collect();
        let parts = written_parts(&data, 62);

        assert_eq!(parts.iter().map(Vec::len).collect::<Vec<_>>(), vec![62, 62, 6]);
        assert_eq!(parts.concat(), data);
    }

    #[test]
    fn writes_an_exact_fit_once_and_empty_data_never() {
        assert_eq!(written_parts(&[7; 20], 20).len(), 1);
        assert_eq!(written_parts(&[], 20).len(), 0);
    }

    #[test]
    fn stops_at_the_first_failed_part() {
        let mut calls = 0;
        let result = block_on(write_chunks(&[0; 60], 20, |_| {
            calls += 1;
            ready(if calls == 2 { Err("lost") } else { Ok(()) })
        }));

        assert_eq!((result, calls), (Err("lost"), 2));
    }

    #[test]
    fn clamps_the_reported_size() {
        assert_eq!(max_part_len(Some(512)), 62);
        assert_eq!(max_part_len(Some(40)), 40);
        assert_eq!(max_part_len(Some(5)), 20);
        assert_eq!(max_part_len(None), 20);
    }
}
