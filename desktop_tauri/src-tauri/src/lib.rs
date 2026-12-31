mod akira_bridge;
mod audio_priority;
mod bone_schema;
mod config;
mod emotion_director;
mod gemini_client;
mod motion_onnx;
mod protocol;
mod tts_engine;

use akira_bridge::{start_akira_bridge, AkiraBridgeHandle, AkiraInboundCmd};
use audio_priority::{
    enumerate_audio_devices, find_cpal_input, pcm16_rms, record_utterance_with_failover,
    AudioStateView, MicPriorityManager,
};
use base64::engine::general_purpose::STANDARD as B64;
use base64::Engine;
use bone_schema::{export_vrm_pose_json, export_vrma_file, import_vrm_pose_json, load_vrma_clip, parse_vrma_clip_from_bytes};
use config::{ApiInfo, AuraConfig, RigCalibration, StudioPrefs, VoiceStudioPrefs};
use cpal::traits::{DeviceTrait, StreamTrait};
use emotion_director::{classify_text_cue, normalize_action, normalize_emotion, EmotionOverride};
use gemini_client::GeminiClient;
use motion_onnx::MotionEngine;
use protocol::{pack_motion_binary_b64, CueEvent, CueSegment, LipSyncState, MotionFrameV2};
use serde::Serialize;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::fs;
use std::io::Cursor;
use std::path::{Component, Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Instant, SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Emitter, State};
use tiny_http::{Header, Response, Server};
use tts_engine::{start_cpal_playback, LipSyncEvaluator, PlaybackHandle, SpectralFrame};
use uuid::Uuid;

#[derive(Default)]
struct AssetRegistry {
    root_assets_dir: PathBuf,
    picked_dirs: HashMap<String, PathBuf>,
}

struct AssetServerHandle {
    base_url: String,
    token: String,
    registry: Arc<Mutex<AssetRegistry>>,
}

impl AssetServerHandle {
    fn start(root_dir: &Path) -> Result<Self, String> {
        let server = Server::http("127.0.0.1:0").map_err(|e| format!("Asset HTTP bind failed: {e}"))?;
        let port = server
            .server_addr()
            .to_ip()
            .map(|a| a.port())
            .ok_or_else(|| "Missing asset HTTP local port".to_string())?;
        let token = Uuid::new_v4().simple().to_string();
        let registry = Arc::new(Mutex::new(AssetRegistry {
            root_assets_dir: root_dir.join("assets").canonicalize().unwrap_or_else(|_| root_dir.join("assets")),
            picked_dirs: HashMap::new(),
        }));
        let reg_c = registry.clone();
        let tok_c = token.clone();

        std::thread::spawn(move || {
            for request in server.incoming_requests() {
                let raw_url = request.url().split('?').next().unwrap_or("/");
                let decoded = urlencoding::decode(raw_url)
                    .map(|c| c.into_owned())
                    .unwrap_or_else(|_| raw_url.to_string());
                let trimmed = decoded.trim_start_matches('/');
                let mut parts = trimmed.splitn(3, '/');
                let req_tok = parts.next().unwrap_or("");
                let kind = parts.next().unwrap_or("");
                let rest = parts.next().unwrap_or("");

                if req_tok != tok_c || rest.is_empty() {
                    let _ = request.respond(Response::from_string("Forbidden").with_status_code(403));
                    continue;
                }

                let file_path = match kind {
                    "assets" => resolve_safe_rel(&reg_c, None, rest),
                    "picked" => {
                        if let Some((id, rel)) = rest.split_once('/') {
                            resolve_safe_rel(&reg_c, Some(id), rel)
                        } else {
                            None
                        }
                    }
                    _ => None,
                };

                let Some(path) = file_path else {
                    let _ = request.respond(Response::from_string("Not found").with_status_code(404));
                    continue;
                };

                match fs::metadata(&path) {
                    Ok(meta) => {
                        let mtime = meta
                            .modified()
                            .ok()
                            .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                            .map(|d| d.as_nanos())
                            .unwrap_or(0);
                        let etag = format!("\"{}-{mtime}\"", meta.len());
                        let if_none_match = request
                            .headers()
                            .iter()
                            .find(|h| h.field.as_str().as_str().eq_ignore_ascii_case("if-none-match"))
                            .map(|h| h.value.as_str().to_string());
                        if if_none_match.as_deref() == Some(etag.as_str()) {
                            let mut resp = Response::empty(304);
                            if let Ok(h) = Header::from_bytes(&b"Access-Control-Allow-Origin"[..], &b"*"[..]) {
                                resp.add_header(h);
                            }
                            if let Ok(h) = Header::from_bytes(&b"ETag"[..], etag.as_bytes()) {
                                resp.add_header(h);
                            }
                            let _ = request.respond(resp);
                            continue;
                        }
                        match fs::File::open(&path) {
                            Ok(f) => {
                                let ctype = guess_mime(&path);
                                let mut resp = Response::from_file(f);
                                if let Ok(h) = Header::from_bytes(&b"Content-Type"[..], ctype.as_bytes()) {
                                    resp.add_header(h);
                                }
                                if let Ok(h) = Header::from_bytes(&b"Access-Control-Allow-Origin"[..], &b"*"[..]) {
                                    resp.add_header(h);
                                }
                                if let Ok(h) = Header::from_bytes(&b"ETag"[..], etag.as_bytes()) {
                                    resp.add_header(h);
                                }
                                if let Ok(h) = Header::from_bytes(&b"Cache-Control"[..], &b"public, max-age=60, must-revalidate"[..]) {
                                    resp.add_header(h);
                                }
                                let _ = request.respond(resp);
                            }
                            Err(_) => {
                                let _ = request.respond(Response::from_string("Read error").with_status_code(404));
                            }
                        }
                    }
                    Err(_) => {
                        let _ = request.respond(Response::from_string("Not found").with_status_code(404));
                    }
                }
            }
        });

        Ok(Self {
            base_url: format!("http://127.0.0.1:{port}/{token}"),
            token,
            registry,
        })
    }

    fn url_for_file(&self, file_path: &Path) -> String {
        let canon = file_path.canonicalize().unwrap_or_else(|_| file_path.to_path_buf());
        if let Ok(reg) = self.registry.lock() {
            if let Ok(rel) = canon.strip_prefix(&reg.root_assets_dir) {
                let norm: Vec<String> = rel
                    .components()
                    .map(|c| urlencoding::encode(&c.as_os_str().to_string_lossy()).into_owned())
                    .collect();
                return format!("{}/assets/{}", self.base_url, norm.join("/"));
            }
        }
        let id = Uuid::new_v4().simple().to_string()[..12].to_string();
        let dir = canon.parent().map(Path::to_path_buf).unwrap_or_else(|| PathBuf::from("."));
        let fname = canon
            .file_name()
            .and_then(|s| s.to_str())
            .unwrap_or("avatar.vrm")
            .to_string();
        if let Ok(mut reg) = self.registry.lock() {
            reg.picked_dirs.insert(id.clone(), dir);
        }
        let _ = &self.token;
        format!("{}/picked/{id}/{}", self.base_url, urlencoding::encode(&fname))
    }
}

fn resolve_safe_rel(reg_lock: &Arc<Mutex<AssetRegistry>>, picked_id: Option<&str>, rel: &str) -> Option<PathBuf> {
    let base = {
        let reg = reg_lock.lock().ok()?;
        match picked_id {
            None => reg.root_assets_dir.clone(),
            Some(id) => reg.picked_dirs.get(id)?.clone(),
        }
    };
    let mut joined = base.clone();
    for seg in rel.split(['/', '\\']) {
        if seg.is_empty() || seg == "." {
            continue;
        }
        if seg == ".." {
            return None;
        }
        let p = Path::new(seg);
        if matches!(p.components().next(), Some(Component::Prefix(_)) | Some(Component::RootDir)) {
            return None;
        }
        joined.push(seg);
    }
    let canon = joined.canonicalize().ok()?;
    let canon_base = base.canonicalize().unwrap_or(base);
    if canon.starts_with(&canon_base) && canon.is_file() {
        Some(canon)
    } else {
        None
    }
}

fn guess_mime(path: &Path) -> &'static str {
    let ext = path
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    match ext.as_str() {
        "vrm" | "glb" => "model/gltf-binary",
        "gltf" => "model/gltf+json",
        "json" => "application/json",
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "webp" => "image/webp",
        "gif" => "image/gif",
        "svg" => "image/svg+xml",
        _ => "application/octet-stream",
    }
}

struct ActiveSpeech {
    evaluator: LipSyncEvaluator,
    playback: Option<PlaybackHandle>,
    external_start: Instant,
    external_duration_sec: f32,
    stop_flag: Arc<AtomicBool>,
}

struct AuraRuntime {
    config: Mutex<AuraConfig>,
    audio_mgr: Mutex<MicPriorityManager>,
    gemini: tokio::sync::Mutex<GeminiClient>,
    prefs: Mutex<StudioPrefs>,
    emotion_override: Mutex<EmotionOverride>,
    motion: Mutex<MotionEngine>,
    asset_server: AssetServerHandle,
    active_speech: Mutex<Option<ActiveSpeech>>,
    speech_generation: Arc<AtomicU64>,
    app_state: Mutex<String>,
    mic_stop_flag: Arc<AtomicBool>,
    mic_active: Arc<AtomicBool>,
    meter_stop_flag: Arc<AtomicBool>,
    meter_active: Arc<AtomicBool>,
    mic_level: Mutex<f32>,
    bridge: Mutex<Option<AkiraBridgeHandle>>,
    smoke_test: bool,
    started_at: Instant,
}

impl AuraRuntime {
    fn set_app_state(&self, st: &str) {
        if let Ok(mut s) = self.app_state.lock() {
            *s = st.to_string();
        }
    }

    fn stop_active_speech(&self) -> u64 {
        let next_gen = self.speech_generation.fetch_add(1, Ordering::Relaxed) + 1;
        if let Ok(mut sp) = self.active_speech.lock() {
            if let Some(active) = sp.take() {
                active.stop_flag.store(true, Ordering::Relaxed);
            }
        }
        tts_engine::stop_offline_tts_if_busy();
        next_gen
    }
}

#[derive(Serialize)]
struct InitState {
    model_url: String,
    model_name: String,
    talking_pose: Value,
    talking_clip: Value,
    rig_calibration: RigCalibration,
    camera_mode: String,
    studio_prefs: StudioPrefs,
    api_info: ApiInfo,
    onnx_active: bool,
}

fn unix_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

async fn speak_text_internal(app: &AppHandle, state: &Arc<AuraRuntime>, text: String, segments: Vec<CueSegment>) {
    let my_gen = state.stop_active_speech();
    state.set_app_state("speaking");
    let _ = app.emit("aura://status", json!({ "speaking": true, "listening": false }));

    let (root_dir, backend, voice, rate, out_dev, voice_prefs) = {
        let cfg = state.config.lock().unwrap();
        let mgr = state.audio_mgr.lock().unwrap();
        let prefs = state.prefs.lock().unwrap();
        let b = if mgr.prefs.tts_backend.is_empty() {
            cfg.default_tts_backend()
        } else {
            mgr.prefs.tts_backend.clone()
        };
        let r = mgr.prefs.tts_rate.unwrap_or_else(|| cfg.default_tts_rate());
        (
            cfg.root_dir.clone(),
            b,
            cfg.edge_tts_voice(),
            r,
            mgr.prefs.output_device.clone(),
            prefs.voice_studio.clone(),
        )
    };

    let synth = match tts_engine::synthesize_speech_with_prefs(
        &root_dir,
        &text,
        &segments,
        &backend,
        &voice,
        rate,
        &voice_prefs,
        my_gen,
        &state.speech_generation,
    )
    .await
    {
        Ok(s) => s,
        Err(e) => {
            if state.speech_generation.load(Ordering::Relaxed) == my_gen {
                if e != "Speech stopped." {
                    eprintln!("[AURA speak error] {e}");
                }
                state.set_app_state("idle");
                let _ = app.emit("aura://status", json!({ "speaking": false }));
            }
            return;
        }
    };

    if state.speech_generation.load(Ordering::Relaxed) != my_gen {
        return;
    }

    let _ = app.emit(
        "aura://tts-status",
        tts_engine::probe_offline_capabilities(&root_dir, &synth.backend_used),
    );

    let stop_flag = Arc::new(AtomicBool::new(false));
    let evaluator = LipSyncEvaluator::from_synth(&synth);
    match start_cpal_playback(&synth.pcm16, synth.sample_rate, &out_dev, stop_flag.clone()) {
        Ok(handle) => {
            if state.speech_generation.load(Ordering::Relaxed) != my_gen {
                stop_flag.store(true, Ordering::Relaxed);
                return;
            }
            if let Ok(mut sp) = state.active_speech.lock() {
                *sp = Some(ActiveSpeech {
                    evaluator,
                    playback: Some(handle),
                    external_start: Instant::now(),
                    external_duration_sec: synth.duration_sec,
                    stop_flag,
                });
            }
            let _ = app.emit(
                "aura://status",
                json!({ "speaking": true, "tts_backend": synth.backend_used }),
            );
        }
        Err(e) => {
            eprintln!("[AURA playback error] {e}");
            state.set_app_state("idle");
            let _ = app.emit("aura://status", json!({ "speaking": false }));
            let _ = app.emit(
                "aura://chat-message",
                json!({ "role": "ai", "text": format!("Audio output unavailable: {e}"), "emotion": "neutral" }),
            );
        }
    }
}

fn build_akira_sync_speech(
    text: String,
    emotion: String,
    action: String,
    intensity: f32,
    duration_sec: f32,
    segments: Vec<CueSegment>,
    word_spans: Vec<protocol::WordSpan>,
    envelope: Vec<f32>,
) -> ActiveSpeech {
    let dur = duration_sec.max(0.25);
    let mut cues = if !segments.is_empty() {
        emotion_director::build_cue_timeline(&text, dur, &segments)
    } else if action.trim().is_empty() {
        let fb_em = if emotion.trim().is_empty() { "neutral" } else { emotion.trim() };
        let (cem, cact, cin) = classify_text_cue(&text, fb_em);
        let final_em = if emotion.trim().is_empty() { cem } else { normalize_emotion(&emotion, &cem) };
        let final_in = if intensity > 0.05 { intensity.clamp(0.25, 1.0) } else { cin };
        vec![CueEvent {
            start_sec: 0.0,
            end_sec: dur,
            emotion: final_em,
            action: cact,
            intensity: final_in,
            text: text.clone(),
        }]
    } else {
        vec![CueEvent {
            start_sec: 0.0,
            end_sec: dur,
            emotion: normalize_emotion(&emotion, "neutral"),
            action: normalize_action(&action, "talk_active"),
            intensity: intensity.clamp(0.25, 1.0),
            text: text.clone(),
        }]
    };
    if cues.is_empty() {
        cues.push(CueEvent {
            start_sec: 0.0,
            end_sec: dur,
            emotion: "neutral".into(),
            action: "talk_active".into(),
            intensity: 0.45,
            text: text.clone(),
        });
    }
    let spans = if word_spans.is_empty() {
        tts_engine::generate_proportional_word_spans(&text, dur)
    } else {
        word_spans
    };
    ActiveSpeech {
        evaluator: LipSyncEvaluator::from_external(spans, &envelope, dur, cues),
        playback: None,
        external_start: Instant::now(),
        external_duration_sec: dur,
        stop_flag: Arc::new(AtomicBool::new(false)),
    }
}

async fn run_chat_prompt(app: AppHandle, state: Arc<AuraRuntime>, text: String, wav_bytes: Option<Vec<u8>>) {
    let delegated = state
        .bridge
        .lock()
        .ok()
        .and_then(|b| b.as_ref().map(|h| h.is_brain_delegated()))
        .unwrap_or(false);

    if delegated {
        if let Ok(b_guard) = state.bridge.lock() {
            if let Some(h) = b_guard.as_ref() {
                let sent = h.send_event(&json!({
                    "type": "user_prompt",
                    "text": text,
                    "hasAudio": wav_bytes.is_some(),
                }));
                if sent {
                    state.set_app_state("thinking");
                    return;
                }
            }
        }
    }

    let start_gen = state.speech_generation.load(Ordering::Relaxed);
    state.set_app_state("thinking");
    let (api_key, model) = {
        let cfg = state.config.lock().unwrap();
        (cfg.api_key(), cfg.model_id())
    };

    let res = {
        let mut gem = state.gemini.lock().await;
        gem.ask(&api_key, &model, &text, wav_bytes.as_deref()).await
    };

    match res {
        Ok(dir) => {
            let _ = app.emit(
                "aura://chat-message",
                json!({
                    "role": "ai",
                    "text": dir.reply,
                    "emotion": dir.emotion,
                    "segments": dir.segments,
                }),
            );
            if state.speech_generation.load(Ordering::Relaxed) == start_gen {
                speak_text_internal(&app, &state, dir.reply, dir.segments).await;
            }
        }
        Err(err) => {
            state.set_app_state("idle");
            let _ = app.emit(
                "aura://chat-message",
                json!({
                    "role": "ai",
                    "text": format!("Error: {err}"),
                    "emotion": "neutral",
                }),
            );
        }
    }
}

#[tauri::command]
fn get_init_state(state: State<'_, Arc<AuraRuntime>>) -> InitState {
    let cfg = state.config.lock().unwrap();
    let mut prefs = state.prefs.lock().unwrap().clone();
    let model_path = cfg.resolve_model_path(&prefs.default_model_rel);
    let model_name = model_path
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("akira.vrm")
        .to_string();
    let vrma_path = cfg.talking_vrma_path();
    let parsed = load_vrma_clip(&vrma_path).unwrap_or_else(|_| json!({ "pose": {}, "clip": {} }));
    if let Some(obj) = prefs.theme_config.as_object_mut() {
        if let Some(img_path) = obj.get("customImagePath").and_then(|v| v.as_str()) {
            let p = PathBuf::from(img_path);
            let abs = if p.is_absolute() { p } else { cfg.root_dir.join(p) };
            if abs.is_file() {
                let url = state.asset_server.url_for_file(&abs);
                obj.insert("customImageUrl".to_string(), Value::String(url));
            }
        }
    }
    let rig_cal = cfg.load_rig_calibration(&model_name);
    let onnx_active = state.motion.lock().map(|m| m.onnx_active).unwrap_or(false);
    InitState {
        model_url: state.asset_server.url_for_file(&model_path),
        model_name: model_name.clone(),
        talking_pose: parsed["pose"].clone(),
        talking_clip: parsed["clip"].clone(),
        rig_calibration: rig_cal,
        camera_mode: cfg.camera_mode(),
        studio_prefs: prefs,
        api_info: cfg.api_info(),
        onnx_active,
    }
}

#[tauri::command]
fn set_emotion_override(override_state: EmotionOverride, state: State<'_, Arc<AuraRuntime>>) {
    if let Ok(mut ov) = state.emotion_override.lock() {
        *ov = override_state;
    }
}

#[tauri::command]
fn load_rig_calibration(model_name: String, state: State<'_, Arc<AuraRuntime>>) -> RigCalibration {
    state.config.lock().unwrap().load_rig_calibration(&model_name)
}

#[tauri::command]
fn save_rig_calibration(model_name: String, calibration: RigCalibration, state: State<'_, Arc<AuraRuntime>>) {
    state.config.lock().unwrap().save_rig_calibration(&model_name, &calibration);
}

#[tauri::command]
fn avatar_ready(meta: Value, state: State<'_, Arc<AuraRuntime>>) {
    println!("[AURA] Avatar ready: {meta}");
    if state.smoke_test {
        let rt_clone = state.inner().clone();
        std::thread::spawn(move || {
            let _ = rt_clone;
            std::thread::sleep(std::time::Duration::from_millis(650));
            println!("SMOKE_OK {meta}");
            std::process::exit(0);
        });
    }
}

#[tauri::command]
fn avatar_error(error: String, state: State<'_, Arc<AuraRuntime>>) {
    eprintln!("[AURA] Avatar error: {error}");
    if state.smoke_test {
        eprintln!("SMOKE_ERR {error}");
        std::process::exit(1);
    }
}

#[tauri::command]
fn send_chat_message(text: String, app: AppHandle, state: State<'_, Arc<AuraRuntime>>) {
    let clean = text.trim().to_string();
    if clean.is_empty() {
        return;
    }
    let st_c = state.inner().clone();
    tauri::async_runtime::spawn(async move {
        run_chat_prompt(app, st_c, clean, None).await;
    });
}

#[tauri::command]
fn clear_chat(state: State<'_, Arc<AuraRuntime>>) {
    state.stop_active_speech();
    state.set_app_state("idle");
    let st_c = state.inner().clone();
    tauri::async_runtime::spawn(async move {
        st_c.gemini.lock().await.clear_history();
    });
}

#[tauri::command]
fn speak_reply(text: String, segments: Option<Vec<CueSegment>>, app: AppHandle, state: State<'_, Arc<AuraRuntime>>) {
    let st_c = state.inner().clone();
    tauri::async_runtime::spawn(async move {
        speak_text_internal(&app, &st_c, text, segments.unwrap_or_default()).await;
    });
}

#[tauri::command]
fn speak_preview(text: String, app: AppHandle, state: State<'_, Arc<AuraRuntime>>) {
    let st_c = state.inner().clone();
    tauri::async_runtime::spawn(async move {
        speak_text_internal(&app, &st_c, text, Vec::new()).await;
    });
}

#[tauri::command]
fn speak_voice_studio_preview(
    text: String,
    voice_studio: Option<VoiceStudioPrefs>,
    backend: Option<String>,
    rate: Option<i32>,
    app: AppHandle,
    state: State<'_, Arc<AuraRuntime>>,
) {
    if let Some(mut vs) = voice_studio {
        vs.clamp_in_place();
        if let Ok(mut p) = state.prefs.lock() {
            p.voice_studio = vs.clone();
            let snapshot = p.clone();
            drop(p);
            state.config.lock().unwrap().save_studio_prefs(&snapshot);
        }
        tts_engine::set_tts_idle_ttl(vs.unload_ttl_sec);
    }
    if let Some(b) = backend {
        let mut mgr = state.audio_mgr.lock().unwrap();
        mgr.prefs.tts_backend = normalize_tts_backend(&b);
        if let Some(r) = rate {
            mgr.prefs.tts_rate = Some(r.clamp(-4, 6));
        }
        mgr.save();
    } else if let Some(r) = rate {
        let mut mgr = state.audio_mgr.lock().unwrap();
        mgr.prefs.tts_rate = Some(r.clamp(-4, 6));
        mgr.save();
    }
    let st_c = state.inner().clone();
    tauri::async_runtime::spawn(async move {
        speak_text_internal(&app, &st_c, text, Vec::new()).await;
    });
}

#[tauri::command]
fn get_tts_status(state: State<'_, Arc<AuraRuntime>>) -> tts_engine::TtsStatusInfo {
    let root = state.config.lock().unwrap().root_dir.clone();
    let backend = {
        let cfg = state.config.lock().unwrap();
        let mgr = state.audio_mgr.lock().unwrap();
        if mgr.prefs.tts_backend.is_empty() {
            cfg.default_tts_backend()
        } else {
            mgr.prefs.tts_backend.clone()
        }
    };
    tts_engine::get_tts_status(&root, &backend)
}

#[tauri::command]
fn unload_tts_models(kill_process: Option<bool>, state: State<'_, Arc<AuraRuntime>>) -> tts_engine::TtsStatusInfo {
    let root = state.config.lock().unwrap().root_dir.clone();
    let backend = {
        let cfg = state.config.lock().unwrap();
        let mgr = state.audio_mgr.lock().unwrap();
        if mgr.prefs.tts_backend.is_empty() {
            cfg.default_tts_backend()
        } else {
            mgr.prefs.tts_backend.clone()
        }
    };
    tts_engine::unload_tts_models(&root, kill_process.unwrap_or(true), &backend)
}

fn normalize_tts_backend(backend: &str) -> String {
    match backend.to_lowercase().as_str() {
        "edge" => "edge".to_string(),
        "sapi" => "sapi".to_string(),
        _ => "offline_neural".to_string(),
    }
}

#[tauri::command]
fn stop_all(app: AppHandle, state: State<'_, Arc<AuraRuntime>>) {
    state.stop_active_speech();
    state.mic_stop_flag.store(true, Ordering::Relaxed);
    state.mic_active.store(false, Ordering::Relaxed);
    state.meter_stop_flag.store(true, Ordering::Relaxed);
    state.meter_active.store(false, Ordering::Relaxed);
    state.set_app_state("idle");
    let _ = app.emit("aura://status", json!({ "listening": false, "speaking": false }));
    if let Ok(mut lvl) = state.mic_level.lock() {
        *lvl = 0.0;
    }
    let _ = app.emit("aura://mic-level", json!({ "level": 0.0 }));
}

#[tauri::command]
fn toggle_mic(app: AppHandle, state: State<'_, Arc<AuraRuntime>>) {
    if state.mic_active.load(Ordering::Relaxed) {
        state.mic_stop_flag.store(true, Ordering::Relaxed);
        return;
    }

    state.stop_active_speech();
    state.meter_stop_flag.store(true, Ordering::Relaxed);
    state.meter_active.store(false, Ordering::Relaxed);

    state.mic_stop_flag.store(false, Ordering::Relaxed);
    state.mic_active.store(true, Ordering::Relaxed);
    state.set_app_state("listening");
    let _ = app.emit("aura://status", json!({ "listening": true }));

    let cands = {
        let (inputs, _) = enumerate_audio_devices();
        let mut mgr = state.audio_mgr.lock().unwrap();
        mgr.sync_with_catalog(&inputs);
        mgr.ordered_candidates(&inputs)
    };

    let st_c = state.inner().clone();
    let app_c = app.clone();
    let stop_flag = state.mic_stop_flag.clone();

    tauri::async_runtime::spawn(async move {
        let app_lvl = app_c.clone();
        let st_lvl = st_c.clone();
        let rec = tokio::task::spawn_blocking(move || {
            record_utterance_with_failover(cands, 16000, 0.011, 1.35, stop_flag, move |lvl| {
                if let Ok(mut m) = st_lvl.mic_level.lock() {
                    *m = lvl;
                }
                let _ = app_lvl.emit("aura://mic-level", json!({ "level": lvl }));
            })
        })
        .await;

        st_c.mic_active.store(false, Ordering::Relaxed);
        let _ = app_c.emit("aura://status", json!({ "listening": false }));
        if let Ok(mut m) = st_c.mic_level.lock() {
            *m = 0.0;
        }
        let _ = app_c.emit("aura://mic-level", json!({ "level": 0.0 }));

        match rec {
            Ok(Ok(cap)) => {
                let note = format!("[Voice {:.1}s on {}]", cap.duration_sec, cap.device_name);
                let _ = app_c.emit("aura://chat-message", json!({ "role": "user", "text": note }));
                run_chat_prompt(app_c, st_c, String::new(), Some(cap.wav_bytes)).await;
            }
            Ok(Err(e)) => {
                st_c.set_app_state("idle");
                let _ = app_c.emit("aura://chat-message", json!({ "role": "ai", "text": e, "emotion": "neutral" }));
            }
            Err(e) => {
                st_c.set_app_state("idle");
                let _ = app_c.emit("aura://chat-message", json!({ "role": "ai", "text": format!("Mic error: {e}"), "emotion": "neutral" }));
            }
        }
    });
}

#[tauri::command]
fn get_audio_state(force_rescan: Option<bool>, state: State<'_, Arc<AuraRuntime>>) -> AudioStateView {
    let _ = force_rescan;
    let cfg = state.config.lock().unwrap();
    let mut mgr = state.audio_mgr.lock().unwrap();
    mgr.view_state(&cfg.default_tts_backend(), cfg.default_tts_rate())
}

#[tauri::command]
fn set_mic_enabled(name: String, enabled: bool, state: State<'_, Arc<AuraRuntime>>) {
    state.audio_mgr.lock().unwrap().set_enabled(&name, enabled);
}

#[tauri::command]
fn set_mic_pinned(name: String, state: State<'_, Arc<AuraRuntime>>) {
    let mut mgr = state.audio_mgr.lock().unwrap();
    mgr.prefs.pinned_input = name.trim().to_string();
    mgr.save();
}

#[tauri::command]
fn move_mic(name: String, delta: i32, state: State<'_, Arc<AuraRuntime>>) {
    state.audio_mgr.lock().unwrap().move_mic(&name, delta);
}

#[tauri::command]
fn set_speaker(name: String, state: State<'_, Arc<AuraRuntime>>) {
    let mut mgr = state.audio_mgr.lock().unwrap();
    mgr.prefs.output_device = name;
    mgr.save();
}

#[tauri::command]
fn set_tts_backend(backend: String, state: State<'_, Arc<AuraRuntime>>) {
    let mut mgr = state.audio_mgr.lock().unwrap();
    mgr.prefs.tts_backend = normalize_tts_backend(&backend);
    mgr.save();
}

#[tauri::command]
fn set_tts_rate(rate: i32, state: State<'_, Arc<AuraRuntime>>) {
    let mut mgr = state.audio_mgr.lock().unwrap();
    mgr.prefs.tts_rate = Some(rate.clamp(-4, 6));
    mgr.save();
}

#[tauri::command]
fn toggle_mic_meter(enable: bool, app: AppHandle, state: State<'_, Arc<AuraRuntime>>) {
    if !enable || state.meter_active.load(Ordering::Relaxed) {
        state.meter_stop_flag.store(true, Ordering::Relaxed);
        state.meter_active.store(false, Ordering::Relaxed);
        let _ = app.emit("aura://mic-level", json!({ "level": 0.0 }));
        return;
    }
    state.meter_stop_flag.store(false, Ordering::Relaxed);
    state.meter_active.store(true, Ordering::Relaxed);

    let cands = {
        let (inputs, _) = enumerate_audio_devices();
        let mgr = state.audio_mgr.lock().unwrap();
        mgr.ordered_candidates(&inputs)
    };
    let active_pref = cands.into_iter().next().flatten();
    let stop_flag = state.meter_stop_flag.clone();
    let active_flag = state.meter_active.clone();

    std::thread::spawn(move || {
        let Some(dev) = find_cpal_input(active_pref.as_deref()) else {
            active_flag.store(false, Ordering::Relaxed);
            return;
        };
        let Ok(cfg) = dev.default_input_config() else {
            active_flag.store(false, Ordering::Relaxed);
            return;
        };
        let ch = cfg.channels() as usize;
        let app_c = app.clone();
        let err_fn = |_| {};
        let stream = match cfg.sample_format() {
            cpal::SampleFormat::F32 => dev.build_input_stream(
                &cfg.into(),
                move |data: &[f32], _| {
                    let mono: Vec<i16> = data
                        .chunks(ch.max(1))
                        .map(|f| (f[0].clamp(-1.0, 1.0) * 32767.0) as i16)
                        .collect();
                    let lvl = (pcm16_rms(&mono) * 8.5).min(1.0);
                    let _ = app_c.emit("aura://mic-level", json!({ "level": lvl }));
                },
                err_fn,
                None,
            ),
            cpal::SampleFormat::I16 => dev.build_input_stream(
                &cfg.into(),
                move |data: &[i16], _| {
                    let mono: Vec<i16> = data.chunks(ch.max(1)).map(|f| f[0]).collect();
                    let lvl = (pcm16_rms(&mono) * 8.5).min(1.0);
                    let _ = app_c.emit("aura://mic-level", json!({ "level": lvl }));
                },
                err_fn,
                None,
            ),
            _ => {
                active_flag.store(false, Ordering::Relaxed);
                return;
            }
        };
        if let Ok(s) = stream {
            let _ = s.play();
            while !stop_flag.load(Ordering::Relaxed) {
                std::thread::sleep(std::time::Duration::from_millis(60));
            }
            drop(s);
        }
        active_flag.store(false, Ordering::Relaxed);
    });
}

#[tauri::command]
fn reload_env(state: State<'_, Arc<AuraRuntime>>) -> ApiInfo {
    let mut cfg = state.config.lock().unwrap();
    cfg.reload_env();
    cfg.api_info()
}

#[tauri::command]
fn save_studio_prefs(mut prefs: StudioPrefs, state: State<'_, Arc<AuraRuntime>>) {
    prefs.voice_studio.clamp_in_place();
    tts_engine::set_tts_idle_ttl(prefs.voice_studio.unload_ttl_sec);
    {
        let mut p = state.prefs.lock().unwrap();
        *p = prefs.clone();
    }
    let cfg = state.config.lock().unwrap();
    cfg.save_studio_prefs(&prefs);
}

#[tauri::command]
async fn import_pose_dialog(state: State<'_, Arc<AuraRuntime>>) -> Result<Value, String> {
    let root = state.config.lock().unwrap().root_dir.clone();
    let start_dir = if root.join("assets").join("poses").exists() {
        root.join("assets").join("poses")
    } else {
        root
    };
    let picked = tokio::task::spawn_blocking(move || {
        rfd::FileDialog::new()
            .set_title("Import VRM Pose (.vrma or .json)")
            .set_directory(start_dir)
            .add_filter("Poses", &["vrma", "json"])
            .pick_file()
    })
    .await
    .map_err(|e| e.to_string())?;

    let Some(path) = picked else {
        return Ok(Value::Null);
    };
    let name = path
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("pose")
        .to_string();
    if name.to_ascii_lowercase().ends_with(".vrma") {
        let parsed = load_vrma_clip(&path)?;
        Ok(json!({ "kind": "vrma", "name": name, "pose": parsed["pose"], "clip": parsed["clip"] }))
    } else {
        let txt = fs::read_to_string(&path).map_err(|e| e.to_string())?;
        let val: Value = serde_json::from_str(&txt).map_err(|e| e.to_string())?;
        let deg = import_vrm_pose_json(&val);
        Ok(json!({ "kind": "pose_deg", "name": name, "pose": deg }))
    }
}

#[tauri::command]
async fn export_pose_dialog(
    pose_deg: HashMap<String, [f32; 3]>,
    state: State<'_, Arc<AuraRuntime>>,
) -> Result<Value, String> {
    let root = state.config.lock().unwrap().root_dir.clone();
    let save_dir = root.join("assets").join("poses");
    let picked = tokio::task::spawn_blocking(move || {
        rfd::FileDialog::new()
            .set_title("Export VRM Pose JSON")
            .set_directory(save_dir)
            .set_file_name("akira_pose.json")
            .add_filter("VRM Pose JSON", &["json"])
            .save_file()
    })
    .await
    .map_err(|e| e.to_string())?;

    let Some(path) = picked else {
        return Ok(Value::Null);
    };
    export_vrm_pose_json(&pose_deg, &path)?;
    let name = path
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("pose.json")
        .to_string();
    Ok(json!({ "saved": name }))
}

#[tauri::command]
async fn export_vrma_dialog(
    frames: Vec<HashMap<String, [f32; 3]>>,
    frame_step_sec: Option<f32>,
    state: State<'_, Arc<AuraRuntime>>,
) -> Result<Value, String> {
    let root = state.config.lock().unwrap().root_dir.clone();
    let save_dir = root.join("assets").join("poses");
    let picked = tokio::task::spawn_blocking(move || {
        rfd::FileDialog::new()
            .set_title("Export VRM Animation (.vrma)")
            .set_directory(save_dir)
            .set_file_name("akira_pose_it.vrma")
            .add_filter("VRM Animation (.vrma)", &["vrma"])
            .save_file()
    })
    .await
    .map_err(|e| e.to_string())?;

    let Some(path) = picked else {
        return Ok(Value::Null);
    };
    export_vrma_file(&frames, frame_step_sec.unwrap_or(0.65), &path)?;
    let name = path
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("pose.vrma")
        .to_string();
    Ok(json!({ "saved": name }))
}

#[tauri::command]
async fn save_png_dialog(
    data_url_b64: String,
    default_name: Option<String>,
    state: State<'_, Arc<AuraRuntime>>,
) -> Result<Value, String> {
    let root = state.config.lock().unwrap().root_dir.clone();
    let save_dir = root.join("assets").join("poses");
    let fname = default_name.unwrap_or_else(|| "aura_snapshot.png".to_string());
    let picked = tokio::task::spawn_blocking(move || {
        rfd::FileDialog::new()
            .set_title("Save Avatar Snapshot PNG")
            .set_directory(save_dir)
            .set_file_name(&fname)
            .add_filter("PNG Image", &["png"])
            .save_file()
    })
    .await
    .map_err(|e| e.to_string())?;

    let Some(path) = picked else {
        return Ok(Value::Null);
    };
    let clean = data_url_b64.split(',').last().unwrap_or(&data_url_b64).trim();
    let raw = B64.decode(clean).map_err(|e| format!("Invalid PNG base64: {e}"))?;
    if let Some(p) = path.parent() {
        let _ = fs::create_dir_all(p);
    }
    fs::write(&path, raw).map_err(|e| e.to_string())?;
    let name = path
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("snapshot.png")
        .to_string();
    Ok(json!({ "saved": name }))
}

fn rel_under_root(root: &Path, path: &Path) -> String {
    let canon_root = root.canonicalize().unwrap_or_else(|_| root.to_path_buf());
    let canon_path = path.canonicalize().unwrap_or_else(|_| path.to_path_buf());
    canon_path
        .strip_prefix(&canon_root)
        .map(|p| p.to_string_lossy().replace('\\', "/"))
        .unwrap_or_else(|_| path.to_string_lossy().replace('\\', "/"))
}

fn sanitize_model_filename(raw: &str, fallback: &str) -> String {
    let clean: String = raw
        .chars()
        .map(|c| {
            if matches!(c, '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|') || c.is_control() {
                '_'
            } else {
                c
            }
        })
        .collect::<String>()
        .trim()
        .to_string();
    if clean.is_empty() || clean == "." || clean == ".." {
        fallback.to_string()
    } else {
        clean
    }
}

fn split_model_stem_ext(name: &str) -> (String, String) {
    let low = name.to_ascii_lowercase();
    for compound in [".model3.json", ".aura2d.json"] {
        if low.ends_with(compound) {
            let cut = name.len() - compound.len();
            return (name[..cut].to_string(), name[cut..].to_string());
        }
    }
    if let Some(idx) = name.rfind('.') {
        (name[..idx].to_string(), name[idx..].to_string())
    } else {
        (name.to_string(), String::new())
    }
}

fn unique_model_dest(models_dir: &Path, clean_name: &str) -> PathBuf {
    let first = models_dir.join(clean_name);
    if !first.exists() {
        return first;
    }
    let (stem, ext) = split_model_stem_ext(clean_name);
    for idx in 2..1000 {
        let cand = models_dir.join(format!("{stem}_{idx}{ext}"));
        if !cand.exists() {
            return cand;
        }
    }
    first
}

fn copy_dir_recursive(src: &Path, dst: &Path) -> std::io::Result<()> {
    fs::create_dir_all(dst)?;
    for entry in fs::read_dir(src)? {
        let entry = entry?;
        let p = entry.path();
        let target = dst.join(entry.file_name());
        if p.is_dir() {
            copy_dir_recursive(&p, &target)?;
        } else {
            fs::copy(&p, &target)?;
        }
    }
    Ok(())
}

fn persist_default_model(state: &Arc<AuraRuntime>, target: &Path) -> String {
    let root = state.config.lock().unwrap().root_dir.clone();
    let rel = rel_under_root(&root, target);
    let mut p = state.prefs.lock().unwrap();
    p.default_model_rel = rel.clone();
    let snapshot = p.clone();
    drop(p);
    let cfg = state.config.lock().unwrap();
    cfg.save_studio_prefs(&snapshot);
    rel
}

#[tauri::command]
fn list_assets(state: State<'_, Arc<AuraRuntime>>) -> Value {
    let (root, active_path, default_rel) = {
        let cfg = state.config.lock().unwrap();
        let prefs = state.prefs.lock().unwrap();
        let cur = cfg.resolve_model_path(&prefs.default_model_rel);
        (cfg.root_dir.clone(), cur, prefs.default_model_rel.clone())
    };
    let models_dir = root.join("assets").join("models");
    let _ = fs::create_dir_all(&models_dir);
    let active_rel = rel_under_root(&root, &active_path);
    let effective_default = if default_rel.trim().is_empty() {
        active_rel
    } else {
        default_rel.replace('\\', "/")
    };

    let mut models = Vec::new();
    collect_model_files(&root, &models_dir, &effective_default, &state.asset_server, &mut models, 0);
    models.sort_by(|a, b| {
        let an = a["name"].as_str().unwrap_or("").to_ascii_lowercase();
        let bn = b["name"].as_str().unwrap_or("").to_ascii_lowercase();
        an.cmp(&bn)
    });
    json!({ "models": models, "defaultRelPath": effective_default })
}

fn collect_model_files(
    root: &Path,
    dir: &Path,
    default_rel: &str,
    server: &AssetServerHandle,
    out: &mut Vec<Value>,
    depth: usize,
) {
    if depth > 2 {
        return;
    }
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    for ent in entries.flatten() {
        let p = ent.path();
        if p.is_dir() {
            collect_model_files(root, &p, default_rel, server, out, depth + 1);
            continue;
        }
        let name = p.file_name().and_then(|s| s.to_str()).unwrap_or("").to_string();
        let low = name.to_ascii_lowercase();
        let kind = if low.ends_with(".vrm") {
            "VRM"
        } else if low.ends_with(".glb") || low.ends_with(".gltf") {
            "GLB"
        } else if low.ends_with(".model3.json") {
            "Live2D"
        } else if low.ends_with(".aura2d.json") || (depth == 0 && (low.ends_with(".png") || low.ends_with(".webp") || low.ends_with(".jpg") || low.ends_with(".jpeg"))) {
            "2D"
        } else {
            continue;
        };
        let rel = rel_under_root(root, &p);
        let is_default = rel.eq_ignore_ascii_case(default_rel);
        let can_delete = !rel.eq_ignore_ascii_case("assets/models/akira.vrm");
        out.push(json!({
            "name": name,
            "kind": kind,
            "url": server.url_for_file(&p),
            "relPath": rel,
            "isDefault": is_default,
            "canDelete": can_delete,
        }));
    }
}

#[tauri::command]
async fn pick_avatar_file(state: State<'_, Arc<AuraRuntime>>) -> Result<Value, String> {
    let root = state.config.lock().unwrap().root_dir.clone();
    let models_dir = root.join("assets").join("models");
    let _ = fs::create_dir_all(&models_dir);
    let start_dir = models_dir.clone();
    let picked = tokio::task::spawn_blocking(move || {
        rfd::FileDialog::new()
            .set_title("Select Avatar Model (.vrm, .glb, Live2D .model3.json, PNG)")
            .set_directory(start_dir)
            .add_filter("Avatars", &["vrm", "glb", "gltf", "json", "png", "jpg", "jpeg", "webp"])
            .pick_file()
    })
    .await
    .map_err(|e| e.to_string())?;

    let Some(src_path) = picked else {
        return Ok(Value::Null);
    };

    let src_canon = src_path.canonicalize().unwrap_or_else(|_| src_path.clone());
    let models_canon = models_dir.canonicalize().unwrap_or_else(|_| models_dir.clone());
    let raw_name = src_path
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("avatar.vrm");
    let clean_name = sanitize_model_filename(raw_name, "avatar.vrm");

    let target = if src_canon.starts_with(&models_canon) {
        src_canon
    } else if clean_name.to_ascii_lowercase().ends_with(".model3.json") {
        let src_dir = src_path.parent().unwrap_or(src_path.as_path());
        let folder_name = sanitize_model_filename(
            src_dir.file_name().and_then(|s| s.to_str()).unwrap_or("live2d_model"),
            "live2d_model",
        );
        let dst_dir = unique_model_dest(&models_dir, &folder_name);
        copy_dir_recursive(src_dir, &dst_dir).map_err(|e| format!("Failed copying Live2D folder: {e}"))?;
        dst_dir.join(&clean_name)
    } else {
        let dst = unique_model_dest(&models_dir, &clean_name);
        fs::copy(&src_path, &dst).map_err(|e| format!("Failed copying model to assets/models: {e}"))?;
        dst
    };

    let name = target
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("avatar")
        .to_string();
    let rel_path = persist_default_model(&state, &target);
    let url = state.asset_server.url_for_file(&target);
    Ok(json!({ "url": url, "name": name, "relPath": rel_path, "isDefault": true }))
}

#[tauri::command]
fn save_avatar_bytes(name: String, bytes: Vec<u8>, state: State<'_, Arc<AuraRuntime>>) -> Result<Value, String> {
    if bytes.len() > 160 * 1024 * 1024 {
        return Err("Avatar file exceeds 160 MB limit".to_string());
    }
    let root = state.config.lock().unwrap().root_dir.clone();
    let models_dir = root.join("assets").join("models");
    fs::create_dir_all(&models_dir).map_err(|e| e.to_string())?;
    let clean_name = sanitize_model_filename(&name, "avatar.vrm");
    let dst = unique_model_dest(&models_dir, &clean_name);
    fs::write(&dst, &bytes).map_err(|e| format!("Failed saving model copy: {e}"))?;
    let final_name = dst
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("avatar.vrm")
        .to_string();
    let rel_path = persist_default_model(&state, &dst);
    let url = state.asset_server.url_for_file(&dst);
    Ok(json!({ "url": url, "name": final_name, "relPath": rel_path, "isDefault": true }))
}

#[tauri::command]
fn set_default_model(rel_path: String, state: State<'_, Arc<AuraRuntime>>) -> Result<Value, String> {
    let root = state.config.lock().unwrap().root_dir.clone();
    let models_dir = root.join("assets").join("models");
    let models_canon = models_dir.canonicalize().unwrap_or(models_dir);
    let rel = rel_path.trim().replace('\\', "/");
    if rel.is_empty() || rel.contains("..") {
        return Err("Invalid model path".to_string());
    }
    let target = root.join(&rel);
    let canon = target.canonicalize().map_err(|_| "Model file not found".to_string())?;
    if !canon.starts_with(&models_canon) || !canon.is_file() {
        return Err("Model path is outside assets/models".to_string());
    }
    let saved_rel = persist_default_model(&state, &canon);
    let name = canon
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("avatar")
        .to_string();
    let url = state.asset_server.url_for_file(&canon);
    Ok(json!({ "defaultRelPath": saved_rel, "url": url, "name": name }))
}

#[tauri::command]
fn delete_model_file(rel_path: String, state: State<'_, Arc<AuraRuntime>>) -> Result<Value, String> {
    let root = state.config.lock().unwrap().root_dir.clone();
    let models_dir = root.join("assets").join("models");
    let models_canon = models_dir.canonicalize().unwrap_or_else(|_| models_dir.clone());
    let rel = rel_path.trim().replace('\\', "/");
    if rel.is_empty() || rel.contains("..") {
        return Err("Invalid model path".to_string());
    }
    if rel.eq_ignore_ascii_case("assets/models/akira.vrm") {
        return Err("akira.vrm is the built-in fallback model and cannot be deleted".to_string());
    }
    let target = root.join(&rel);
    let canon = target.canonicalize().map_err(|_| "Model file not found".to_string())?;
    if !canon.starts_with(&models_canon) || !canon.is_file() {
        return Err("Refusing to delete file outside assets/models".to_string());
    }
    let parent = canon.parent().map(Path::to_path_buf);
    fs::remove_file(&canon).map_err(|e| format!("Delete failed: {e}"))?;
    if let Some(par) = parent {
        if par != models_canon {
            if fs::read_dir(&par).map(|mut it| it.next().is_none()).unwrap_or(false) {
                let _ = fs::remove_dir(&par);
            }
        }
    }

    let was_default = {
        let mut prefs = state.prefs.lock().unwrap();
        let cur = prefs.default_model_rel.replace('\\', "/");
        if cur.eq_ignore_ascii_case(&rel) || !root.join(&cur).is_file() {
            prefs.default_model_rel.clear();
            let snapshot = prefs.clone();
            drop(prefs);
            state.config.lock().unwrap().save_studio_prefs(&snapshot);
            true
        } else {
            false
        }
    };

    let (fallback_url, fallback_name, next_default_rel) = {
        let cfg = state.config.lock().unwrap();
        let prefs = state.prefs.lock().unwrap();
        let fb = cfg.resolve_model_path(&prefs.default_model_rel);
        let name = fb.file_name().and_then(|s| s.to_str()).unwrap_or("akira.vrm").to_string();
        let url = state.asset_server.url_for_file(&fb);
        let nrel = rel_under_root(&root, &fb);
        (url, name, nrel)
    };

    Ok(json!({
        "deleted": true,
        "wasDefault": was_default,
        "fallbackUrl": fallback_url,
        "fallbackName": fallback_name,
        "defaultRelPath": next_default_rel,
    }))
}

#[tauri::command]
async fn pick_backdrop_file(state: State<'_, Arc<AuraRuntime>>) -> Result<Value, String> {
    let root = state.config.lock().unwrap().root_dir.clone();
    let start_dir = if root.join("assets").exists() { root.join("assets") } else { root.clone() };
    let picked = tokio::task::spawn_blocking(move || {
        rfd::FileDialog::new()
            .set_title("Select Stage Backdrop Image (.png, .jpg, .webp)")
            .set_directory(start_dir)
            .add_filter("Images", &["png", "jpg", "jpeg", "webp", "gif", "svg"])
            .pick_file()
    })
    .await
    .map_err(|e| e.to_string())?;

    let Some(src_path) = picked else {
        return Ok(Value::Null);
    };
    let name = src_path
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("backdrop.png")
        .to_string();
    let safe_name: String = name
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.') { c } else { '_' })
        .collect();
    let dst_dir = root.join("profiles").join("backdrops");
    let _ = fs::create_dir_all(&dst_dir);
    let dst_path = dst_dir.join(&safe_name);
    let target = if fs::copy(&src_path, &dst_path).is_ok() { dst_path } else { src_path };
    let rel_path = target
        .strip_prefix(&root)
        .map(|p| p.to_string_lossy().replace('\\', "/"))
        .unwrap_or_else(|_| target.to_string_lossy().into_owned());
    let url = state.asset_server.url_for_file(&target);
    Ok(json!({ "url": url, "name": name, "path": rel_path }))
}

#[tauri::command]
fn save_backdrop_bytes(name: String, bytes: Vec<u8>, state: State<'_, Arc<AuraRuntime>>) -> Result<Value, String> {
    if bytes.len() > 24 * 1024 * 1024 {
        return Err("Backdrop image exceeds 24 MB limit".to_string());
    }
    let root = state.config.lock().unwrap().root_dir.clone();
    let safe_name: String = name
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.') { c } else { '_' })
        .collect();
    let clean = if safe_name.is_empty() { "backdrop.png".to_string() } else { safe_name };
    let dst_dir = root.join("profiles").join("backdrops");
    fs::create_dir_all(&dst_dir).map_err(|e| e.to_string())?;
    let dst_path = dst_dir.join(&clean);
    fs::write(&dst_path, &bytes).map_err(|e| e.to_string())?;
    let rel_path = dst_path
        .strip_prefix(&root)
        .map(|p| p.to_string_lossy().replace('\\', "/"))
        .unwrap_or_else(|_| dst_path.to_string_lossy().into_owned());
    let url = state.asset_server.url_for_file(&dst_path);
    Ok(json!({ "url": url, "name": name, "path": rel_path }))
}

#[tauri::command]
fn parse_vrma_bytes(name: String, bytes: Vec<u8>) -> Result<Value, String> {
    let _ = Cursor::new(&bytes);
    let parsed = parse_vrma_clip_from_bytes(&bytes)?;
    Ok(json!({ "kind": "vrma", "name": name, "pose": parsed["pose"], "clip": parsed["clip"] }))
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let cfg = AuraConfig::discover();
    let smoke_test = std::env::args().any(|a| a == "--smoke-test");
    let asset_server = AssetServerHandle::start(&cfg.root_dir).expect("AURA asset HTTP server");

    let prefs = cfg.load_studio_prefs();
    let mic_mgr = MicPriorityManager::load(cfg.mic_priority_file(), Some(&cfg.root_dir.join("mic_priority.json")));
    let motion = MotionEngine::discover(&cfg.root_dir);
    let root_dir = cfg.root_dir.clone();
    let bridge_port: u16 = cfg.get_str("AKIRA_AURA_PORT", "18791").parse().unwrap_or(18791);
    let bridge_token = {
        let t = cfg.get_str("AURA_BRIDGE_TOKEN", "");
        if t.is_empty() { None } else { Some(t) }
    };

    let runtime = Arc::new(AuraRuntime {
        config: Mutex::new(cfg),
        audio_mgr: Mutex::new(mic_mgr),
        gemini: tokio::sync::Mutex::new(GeminiClient::new()),
        prefs: Mutex::new(prefs),
        emotion_override: Mutex::new(EmotionOverride::default()),
        motion: Mutex::new(motion),
        asset_server,
        active_speech: Mutex::new(None),
        speech_generation: Arc::new(AtomicU64::new(0)),
        app_state: Mutex::new("idle".to_string()),
        mic_stop_flag: Arc::new(AtomicBool::new(false)),
        mic_active: Arc::new(AtomicBool::new(false)),
        meter_stop_flag: Arc::new(AtomicBool::new(false)),
        meter_active: Arc::new(AtomicBool::new(false)),
        mic_level: Mutex::new(0.0),
        bridge: Mutex::new(None),
        smoke_test,
        started_at: Instant::now(),
    });

    let rt_setup = runtime.clone();
    tauri::Builder::default()
        .manage(runtime)
        .setup(move |app| {
            let app_handle = app.handle().clone();
            let rt_loop = rt_setup.clone();

            // 30 Hz zero-GC binary motion emitter + delta cue emitter
            tauri::async_runtime::spawn(async move {
                let mut interval = tokio::time::interval(std::time::Duration::from_millis(33));
                let mut prev_cue_sig = (String::new(), String::new(), String::new(), String::new(), String::new());
                loop {
                    interval.tick().await;
                    let t_sec = rt_loop.started_at.elapsed().as_secs_f32();
                    let mut speaking = false;
                    let mut lip = LipSyncState::default();
                    let mut spec = SpectralFrame::default();
                    let mut cue: Option<CueEvent> = None;

                    {
                        if let Ok(mut sp_guard) = rt_loop.active_speech.lock() {
                            if let Some(active) = sp_guard.as_mut() {
                                let (elapsed, done) = if let Some(ref pb) = active.playback {
                                    let el = pb.elapsed_sec();
                                    let stop = pb.stop_flag.load(Ordering::Relaxed);
                                    let fin = pb.finished.load(Ordering::Relaxed);
                                    (el, stop || fin)
                                } else {
                                    let el = active.external_start.elapsed().as_secs_f32();
                                    let stop = active.stop_flag.load(Ordering::Relaxed);
                                    (el, stop || el >= active.external_duration_sec)
                                };

                                if done {
                                    *sp_guard = None;
                                    rt_loop.set_app_state("idle");
                                    let _ = app_handle.emit("aura://status", json!({ "speaking": false }));
                                } else {
                                    speaking = true;
                                    let (l, s) = active.evaluator.sample_at(elapsed, true);
                                    lip = l;
                                    spec = s;
                                    cue = active.evaluator.active_cue(elapsed).cloned();
                                }
                            }
                        }
                    }

                    let app_st = rt_loop.app_state.lock().map(|s| s.clone()).unwrap_or_else(|_| "idle".into());
                    let prefs = rt_loop.prefs.lock().map(|p| p.clone()).unwrap_or_default();
                    let ov = rt_loop.emotion_override.lock().map(|o| o.clone()).unwrap_or_default();
                    let mic_lvl = rt_loop.mic_level.lock().map(|m| *m).unwrap_or(0.0);

                    let (expr, pose, affect, mut tuning, bone_deltas, micro_face, onnx_on) = {
                        let mut m = rt_loop.motion.lock().unwrap();
                        let (ex, ps, af, tu) = m.build_expression_and_pose(
                            t_sec,
                            &app_st,
                            speaking,
                            &lip,
                            &spec,
                            cue.as_ref(),
                            &prefs,
                            Some(&ov),
                        );
                        (ex, ps, af, tu, m.last_bone_deltas, m.last_micro_face, m.onnx_active)
                    };
                    tuning.mic_level = mic_lvl;

                    let sig = (
                        app_st.clone(),
                        expr.emotion.clone(),
                        pose.action.clone(),
                        lip.word.clone(),
                        lip.cue_text.clone(),
                    );
                    if sig != prev_cue_sig {
                        prev_cue_sig = sig;
                        let _ = app_handle.emit(
                            "aura://motion-cues",
                            json!({
                                "appState": app_st,
                                "emotion": expr.emotion,
                                "action": pose.action,
                                "word": lip.word,
                                "phoneme": lip.phoneme,
                                "cueText": lip.cue_text,
                            }),
                        );
                    }

                    let frame = MotionFrameV2 {
                        v: 2,
                        t_ms: unix_ms(),
                        app_state: app_st,
                        speaking,
                        lip_sync: lip,
                        expression: expr,
                        affect,
                        pose,
                        tuning,
                    };
                    let bin_b64 = pack_motion_binary_b64(
                        &frame,
                        &bone_deltas,
                        &micro_face,
                        onnx_on,
                        if spec.word_onset { 1.0 } else { 0.0 },
                    );
                    let _ = app_handle.emit("aura://motion-bin", &bin_b64);
                }
            });

            // AKIRA Secondary OS local WebSocket bridge (works in both Offline and Online modes)
            let app_ws = app.handle().clone();
            let rt_ws = rt_setup.clone();
            let root_ws = root_dir.clone();
            tauri::async_runtime::spawn(async move {
                let app_cmd = app_ws.clone();
                let rt_cmd = rt_ws.clone();
                match start_akira_bridge(root_ws, bridge_port, bridge_token, move |cmd| {
                    let app_i = app_cmd.clone();
                    let rt_i = rt_cmd.clone();
                    match cmd {
                        AkiraInboundCmd::Hello { .. } | AkiraInboundCmd::Ping => {}
                        AkiraInboundCmd::State { app_state, action, .. } => {
                            let target = if action.eq_ignore_ascii_case("focused") || action.eq_ignore_ascii_case("working") {
                                "focused"
                            } else if !app_state.is_empty() {
                                app_state.as_str()
                            } else {
                                ""
                            };
                            if !target.is_empty() {
                                rt_i.set_app_state(target);
                            }
                        }
                        AkiraInboundCmd::SpeakSync {
                            text,
                            emotion,
                            action,
                            intensity,
                            duration_sec,
                            segments,
                            word_spans,
                            envelope,
                        } => {
                            rt_i.stop_active_speech();
                            rt_i.set_app_state("speaking");
                            let speech = build_akira_sync_speech(
                                text, emotion, action, intensity, duration_sec, segments, word_spans, envelope,
                            );
                            if let Ok(mut sp) = rt_i.active_speech.lock() {
                                *sp = Some(speech);
                            }
                        }
                        AkiraInboundCmd::Speak { text, emotion, segments } => {
                            let _ = emotion;
                            let app_s = app_i.clone();
                            let rt_s = rt_i.clone();
                            tauri::async_runtime::spawn(async move {
                                speak_text_internal(&app_s, &rt_s, text, segments).await;
                            });
                        }
                        AkiraInboundCmd::Chat { role, text, emotion } => {
                            let _ = app_i.emit("aura://chat-message", json!({ "role": role, "text": text, "emotion": emotion }));
                        }
                        AkiraInboundCmd::Stop => {
                            rt_i.stop_active_speech();
                            rt_i.mic_stop_flag.store(true, Ordering::Relaxed);
                            rt_i.mic_active.store(false, Ordering::Relaxed);
                            rt_i.set_app_state("idle");
                            let _ = app_i.emit("aura://status", json!({ "listening": false, "speaking": false }));
                        }
                        AkiraInboundCmd::SetAvatar { path } => {
                            let p = PathBuf::from(&path);
                            if p.exists() {
                                let url = rt_i.asset_server.url_for_file(&p);
                                let name = p.file_name().and_then(|s| s.to_str()).unwrap_or("avatar").to_string();
                                let _ = app_i.emit("aura://model-changed", json!({ "url": url, "name": name }));
                            }
                        }
                    }
                })
                .await
                {
                    Ok(handle) => {
                        println!("[AURA] AKIRA IPC WS listening on {}", handle.info.ws_url);
                        if let Ok(mut b) = rt_ws.bridge.lock() {
                            *b = Some(handle);
                        }
                    }
                    Err(e) => eprintln!("[AURA] AKIRA IPC WS skipped: {e}"),
                }
            });

            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            get_init_state,
            avatar_ready,
            avatar_error,
            send_chat_message,
            clear_chat,
            speak_reply,
            speak_preview,
            speak_voice_studio_preview,
            get_tts_status,
            unload_tts_models,
            toggle_mic,
            stop_all,
            get_audio_state,
            set_mic_enabled,
            set_mic_pinned,
            move_mic,
            set_speaker,
            set_tts_backend,
            set_tts_rate,
            toggle_mic_meter,
            reload_env,
            save_studio_prefs,
            import_pose_dialog,
            export_pose_dialog,
            export_vrma_dialog,
            save_png_dialog,
            list_assets,
            pick_avatar_file,
            save_avatar_bytes,
            set_default_model,
            delete_model_file,
            pick_backdrop_file,
            save_backdrop_bytes,
            parse_vrma_bytes,
            set_emotion_override,
            load_rig_calibration,
            save_rig_calibration,
        ])
        .run(tauri::generate_context!())
        .expect("error while running AURA Tauri application");
}
