use crate::protocol::{CueSegment, WordSpan};
use futures_util::{SinkExt, StreamExt};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use tokio::net::TcpListener;
use tokio::sync::mpsc;
use tokio_tungstenite::accept_async;
use tokio_tungstenite::tungstenite::Message as WsMsg;
use uuid::Uuid;

#[allow(dead_code)]
#[derive(Debug, Clone, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum AkiraInboundCmd {
    Hello {
        #[serde(default)]
        token: String,
        #[serde(default, rename = "delegateBrain")]
        delegate_brain: bool,
    },
    State {
        #[serde(default, rename = "appState")]
        app_state: String,
        #[serde(default)]
        mode: String,
        #[serde(default)]
        emotion: String,
        #[serde(default)]
        action: String,
        #[serde(default = "default_intensity")]
        intensity: f32,
    },
    SpeakSync {
        #[serde(default)]
        text: String,
        #[serde(default)]
        emotion: String,
        #[serde(default)]
        action: String,
        #[serde(default = "default_intensity")]
        intensity: f32,
        #[serde(default, rename = "durationSec")]
        duration_sec: f32,
        #[serde(default)]
        segments: Vec<CueSegment>,
        #[serde(default, rename = "wordSpans")]
        word_spans: Vec<WordSpan>,
        #[serde(default)]
        envelope: Vec<f32>,
    },
    Speak {
        text: String,
        #[serde(default)]
        emotion: String,
        #[serde(default)]
        segments: Vec<CueSegment>,
    },
    Chat {
        role: String,
        text: String,
        #[serde(default)]
        emotion: String,
    },
    Stop,
    SetAvatar {
        path: String,
    },
    Ping,
}

fn default_intensity() -> f32 {
    0.45
}

#[derive(Debug, Clone, Serialize)]
pub struct BridgeRuntimeInfo {
    pub port: u16,
    pub ws_url: String,
    pub pid: u32,
    pub token: String,
}

#[derive(Clone)]
pub struct AkiraBridgeHandle {
    pub info: BridgeRuntimeInfo,
    pub delegate_brain: Arc<Mutex<bool>>,
    outbound_tx: Arc<Mutex<Vec<mpsc::UnboundedSender<String>>>>,
}

impl AkiraBridgeHandle {
    pub fn is_brain_delegated(&self) -> bool {
        self.delegate_brain.lock().map(|b| *b).unwrap_or(false)
    }

    pub fn send_event(&self, payload: &Value) -> bool {
        let text = payload.to_string();
        let Ok(mut list) = self.outbound_tx.lock() else {
            return false;
        };
        list.retain(|tx| tx.send(text.clone()).is_ok());
        !list.is_empty()
    }
}

pub fn write_runtime_file(root_dir: &Path, info: &BridgeRuntimeInfo) -> PathBuf {
    let p_dir = root_dir.join("profiles");
    let _ = fs::create_dir_all(&p_dir);
    let path = p_dir.join(".aura_runtime.json");
    if let Ok(txt) = serde_json::to_string_pretty(info) {
        let _ = fs::write(&path, txt);
    }
    path
}

/// Start localhost WebSocket server bridging AKIRA Core/HUD (Offline + Online) into AURA.
pub async fn start_akira_bridge<F>(
    root_dir: PathBuf,
    preferred_port: u16,
    token_opt: Option<String>,
    on_command: F,
) -> Result<AkiraBridgeHandle, String>
where
    F: Fn(AkiraInboundCmd) + Send + Sync + 'static,
{
    let token = token_opt.filter(|t| !t.trim().is_empty()).unwrap_or_else(|| {
        Uuid::new_v4().simple().to_string()
    });

    let mut listener = None;
    let ports = if preferred_port > 0 {
        vec![preferred_port, preferred_port + 1, preferred_port + 2, 0]
    } else {
        vec![18791, 18792, 0]
    };
    for p in ports {
        if let Ok(l) = TcpListener::bind(("127.0.0.1", p)).await {
            listener = Some(l);
            break;
        }
    }
    let listener = listener.ok_or_else(|| "Failed to bind AKIRA WS bridge on 127.0.0.1".to_string())?;
    let port = listener.local_addr().map_err(|e| e.to_string())?.port();

    let info = BridgeRuntimeInfo {
        port,
        ws_url: format!("ws://127.0.0.1:{port}"),
        pid: std::process::id(),
        token: token.clone(),
    };
    write_runtime_file(&root_dir, &info);

    let handle = AkiraBridgeHandle {
        info,
        delegate_brain: Arc::new(Mutex::new(false)),
        outbound_tx: Arc::new(Mutex::new(Vec::new())),
    };

    let handler = Arc::new(on_command);
    let delegate_flag = handle.delegate_brain.clone();
    let clients_ref = handle.outbound_tx.clone();

    tokio::spawn(async move {
        loop {
            let Ok((stream, _addr)) = listener.accept().await else {
                continue;
            };
            let tok_expected = token.clone();
            let h_c = handler.clone();
            let del_c = delegate_flag.clone();
            let cl_c = clients_ref.clone();

            tokio::spawn(async move {
                let Ok(ws) = accept_async(stream).await else {
                    return;
                };
                let (mut sink, mut stream_rx) = ws.split();
                let (tx, mut rx) = mpsc::unbounded_channel::<String>();
                if let Ok(mut list) = cl_c.lock() {
                    list.push(tx);
                }

                let writer = tokio::spawn(async move {
                    while let Some(msg) = rx.recv().await {
                        if sink.send(WsMsg::Text(msg.into())).await.is_err() {
                            break;
                        }
                    }
                });

                let mut authed = false;
                while let Some(Ok(msg)) = stream_rx.next().await {
                    let WsMsg::Text(txt) = msg else { continue };
                    let Ok(cmd) = serde_json::from_str::<AkiraInboundCmd>(&txt) else {
                        continue;
                    };
                    match &cmd {
                        AkiraInboundCmd::Hello { token: tk, delegate_brain } => {
                            if tk == &tok_expected {
                                authed = true;
                                if let Ok(mut d) = del_c.lock() {
                                    *d = *delegate_brain;
                                }
                            }
                            continue;
                        }
                        AkiraInboundCmd::Ping => {
                            let _ = cl_c.lock().map(|list| {
                                for c in list.iter() {
                                    let _ = c.send(json!({"type": "pong"}).to_string());
                                }
                            });
                            continue;
                        }
                        _ => {}
                    }
                    if authed {
                        h_c(cmd);
                    }
                }
                if let Ok(mut d) = del_c.lock() {
                    *d = false;
                }
                writer.abort();
            });
        }
    });

    Ok(handle)
}
