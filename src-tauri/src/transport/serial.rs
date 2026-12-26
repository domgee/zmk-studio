use blocking::unblock;
use futures::future::select;
use futures::StreamExt;

use std::time::Duration;

use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio_serial::{available_ports, SerialPortBuilderExt, SerialPortType, SerialStream};

use tauri::{command, AppHandle, State};
use tauri_plugin_cli::CliExt;

use super::commands::{attempt, emit_data, end_connection, ActiveConnection, ConnectionHandle, ScopedTask};

const READ_BUF_SIZE: usize = 1024;

// Opening a port is quick, unless its driver hangs
const OPEN_TIMEOUT: Duration = Duration::from_secs(10);

#[command]
pub async fn serial_connect(
    id: String,
    app_handle: AppHandle,
    state: State<'_, ActiveConnection>,
) -> Result<u64, String> {
    let port_name = id;
    let ConnectionHandle { id, mut recv, mut closed } = state.open().await;

    let port = match attempt(&mut closed, OPEN_TIMEOUT, open_port(port_name)).await {
        Ok(port) => port,
        Err(e) => {
            state.end(id).await;
            return Err(e);
        }
    };

    let (mut reader, mut writer) = tokio::io::split(port);

    let ah = app_handle.clone();
    let read_task = ScopedTask::spawn(async move {
        let mut buffer = vec![0; READ_BUF_SIZE];
        while let Ok(size) = reader.read(&mut buffer).await {
            if size > 0 {
                emit_data(&ah, id, &buffer[..size]);
            } else {
                break;
            }
        }

        end_connection(&ah, id).await;
    });

    tauri::async_runtime::spawn(async move {
        // End the read task together with this one
        let _read_task = read_task;

        let write_all = async {
            while let Some(data) = recv.next().await {
                // Write everything, since a plain write may take only a part
                if let Err(e) = writer.write_all(&data).await {
                    println!("Failed to write to the serial port: {}", e);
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

async fn open_port(name: String) -> Result<SerialStream, String> {
    let open = move || {
        #[allow(unused_mut)]
        let mut port = tokio_serial::new(name, 9600)
            .open_native_async()
            .map_err(|e| format!("Failed to open the serial port: {}", e.description))?;

        #[cfg(unix)]
        port.set_exclusive(false)
            .map_err(|e| format!("Failed to share the serial port: {}", e.description))?;

        Ok(port)
    };

    // Open on another thread, since the call blocks and the attempt must still be able to end
    tauri::async_runtime::spawn_blocking(open)
        .await
        .map_err(|e| format!("Failed to open the serial port: {}", e))?
}

#[command]
pub async fn serial_list_devices(app_handle: AppHandle) -> Result<Vec<super::commands::AvailableDevice>, ()> {
    let ports = unblock(|| available_ports()).await.unwrap();

    let mut candidates = ports
        .into_iter()
        // Skip the second name macOS gives each port
        .filter(|pi| !cfg!(target_os = "macos") || !pi.port_name.starts_with("/dev/tty."))
        .filter_map(|pi| {
            if let SerialPortType::UsbPort(u) = pi.port_type {
                Some(super::commands::AvailableDevice {
                    id: pi.port_name,
                    label: u.product.unwrap_or("Unnamed device".to_string()),
                })
            } else {
                None
            }
        })
        .collect::<Vec<_>>();

    match app_handle.cli().matches() {
        Ok(m) => {
            if let Some(p) = m.args.get("serial-port") {
                if let serde_json::Value::String(path) = &p.value {
                    candidates.push(super::commands::AvailableDevice {
                        id: path.to_string(),
                        label: format!("CLI Port: {path}").to_string(),
                    })
                }
            }
        },
        Err(_) => {},
    }

    Ok(candidates)
}
