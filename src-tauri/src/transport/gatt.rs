use async_std::future::timeout;
use futures::channel::oneshot;
use futures::future::{ready, select};
use futures::FutureExt;
use futures::{StreamExt, TryFutureExt};

use std::time::Duration;
use uuid::Uuid;

use bluest::{Adapter, ConnectionEvent, Device, DeviceId};

use tauri::{command, AppHandle, State};

const SVC_UUID: Uuid = Uuid::from_u128(0x00000000_0196_6107_c967_c5cfb1c2482a);
const RPC_CHRC_UUID: Uuid = Uuid::from_u128(0x00000001_0196_6107_c967_c5cfb1c2482a);

#[command]
pub async fn gatt_connect(
    id: String,
    app_handle: AppHandle,
    state: State<'_, super::commands::ActiveConnection>,
) -> Result<bool, String> {
    let adapter = Adapter::default().await.ok_or("Failed to access the BT adapter".to_string())?;

    adapter.wait_available().await.map_err(|e| format!("Failed to wait for the BT adapter access: {}", e.message()))?;

    let device_id: DeviceId = serde_json::from_str(&id).unwrap();
    let d = adapter.open_device(&device_id).await.map_err(|e| format!("Failed to open the device: {}", e.message()))?;

    if !d.is_connected().await {
        adapter.connect_device(&d).await.map_err(|e| format!("Failed to connect to the device: {}", e.message()))?;
    }

    let service = d
        .discover_services_with_uuid(SVC_UUID)
        .await
        .map_err(|e| format!("Failed to find the device services: {}", e.message()))?
        .get(0)
        .cloned();

    if let Some(s) = service {
        let char = s
            .discover_characteristics_with_uuid(RPC_CHRC_UUID)
            .await
            .map_err(|e| format!("Failed to find the studio service characteristics: {}", e.message()))?
            .get(0)
            .cloned();

        if let Some(c) = char {
            use tauri::Emitter;

            let super::commands::WriteHandle { id, mut recv, closed } = state.open().await;

            let (subscribed_tx, subscribed_rx) = oneshot::channel();

            let c2 = c.clone();
            let ah1 = app_handle.clone();
            let notify_handle = tauri::async_runtime::spawn(async move {
                let mut n = match c2.notify().await {
                    Ok(n) => n,
                    Err(e) => {
                        let _ = subscribed_tx.send(Err(format!("Failed to subscribe to the device: {}", e.message())));
                        return;
                    }
                };
                let _ = subscribed_tx.send(Ok(()));

                while let Some(item) = n.next().await {
                    match item {
                        Ok(vn) => {
                            if let Err(e) = ah1.emit("connection_data", vn) {
                                println!("Failed to hand RPC data to the frontend: {}", e);
                            }
                        }
                        Err(e) => {
                            println!("RPC notification stream failed: {}", e.message());
                            break;
                        }
                    }
                }

                // End the connection, since no answer can arrive anymore
                super::commands::end_connection(&ah1, id).await;
            });

            // Wait for the subscription, or the answer to the first request can be lost
            if let Err(e) = subscribed_rx.await.unwrap_or(Err("Failed to subscribe to the device".to_string())) {
                state.end(id).await;
                return Err(e);
            }

            let ah2 = app_handle.clone();
            let disconnect_handle = tauri::async_runtime::spawn(async move {
                // Need to keep adapter from being dropped while active/connected
                let a = adapter;

                if let Ok(mut events) = a.device_connection_events(&d).await {
                    while let Some(ev) = events.next().await {
                        if ev == ConnectionEvent::Disconnected {
                            super::commands::end_connection(&ah2, id).await;
                        }
                    }
                };
            });

            tauri::async_runtime::spawn(async move {
                let write_all = async {
                    while let Some(data) = recv.next().await {
                        if let Err(e) = c.write(&data).await {
                            println!("Failed to write to the RPC characteristic: {}", e.message());
                            break;
                        }
                    }
                };

                futures::pin_mut!(write_all);
                select(write_all, closed).await;

                disconnect_handle.abort();
                notify_handle.abort();
                super::commands::end_connection(&app_handle, id).await;
            });

            Ok(true)
        } else {
            Err("Failed to connect: Unable to locate the required studio GATT characteristic".to_string())
        }
    } else {
        Err("Failed to connect: Unable to locate the required studio GATT service".to_string())
    }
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
