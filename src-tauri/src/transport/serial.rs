use blocking::unblock;
use futures::future::select;
use futures::StreamExt;

use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio_serial::{available_ports, SerialPortBuilderExt, SerialPortType};

use tauri::{command, AppHandle, State};
use tauri_plugin_cli::CliExt;

const READ_BUF_SIZE: usize = 1024;

#[command]
pub async fn serial_connect(
    id: String,
    app_handle: AppHandle,
    state: State<'_, super::commands::ActiveConnection>,
) -> Result<bool, String> {
    match tokio_serial::new(id, 9600).open_native_async() {
        Ok(mut port) => {
            #[cfg(unix)]
            port.set_exclusive(false)
                .expect("Unable to set serial port exclusive to false");

            let (mut reader, mut writer) = tokio::io::split(port);

            let ahc = app_handle.clone();
            let super::commands::WriteHandle { id, mut recv, closed } = state.open().await;

            let read_process = tauri::async_runtime::spawn(async move {
                use tauri::Emitter;

                let mut buffer = vec![0; READ_BUF_SIZE];
                while let Ok(size) = reader.read(&mut buffer).await {
                    if size > 0 {
                        if let Err(e) = app_handle.emit("connection_data", &buffer[..size]) {
                            println!("Failed to hand RPC data to the frontend: {}", e);
                        }
                    } else {
                        break;
                    }
                }

                super::commands::end_connection(&app_handle, id).await;
            });

            tauri::async_runtime::spawn(async move {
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

                read_process.abort();
                super::commands::end_connection(&ahc, id).await;
            });

            Ok(true)
        }
        Err(e) => {
            Err(format!("Failed to open the serial port: {}", e.description))
        }
    }
}

#[command]
pub async fn serial_list_devices(app_handle: AppHandle) -> Result<Vec<super::commands::AvailableDevice>, ()> {
    let ports = unblock(|| available_ports()).await.unwrap();

    let mut candidates = ports
        .into_iter()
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
