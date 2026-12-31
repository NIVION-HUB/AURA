use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};
use hound::{SampleFormat, WavSpec, WavWriter};
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::fs;
use std::io::Cursor;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::Instant;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MicPriorityEntry {
    pub name: String,
    pub enabled: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct MicPriorityPrefs {
    #[serde(default)]
    pub mic_priority: Vec<MicPriorityEntry>,
    #[serde(default)]
    pub pinned_input: String,
    #[serde(default)]
    pub output_device: String,
    #[serde(default)]
    pub tts_backend: String,
    #[serde(default)]
    pub tts_rate: Option<i32>,
    #[serde(default)]
    pub offline_neural_migrated: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct MicViewRow {
    pub rank: usize,
    pub name: String,
    pub label: String,
    pub hostapi: String,
    pub enabled: bool,
    pub connected: bool,
    pub pinned: bool,
    pub active: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct OutputViewRow {
    pub name: String,
    pub label: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct AudioStateView {
    pub mics: Vec<MicViewRow>,
    pub outputs: Vec<OutputViewRow>,
    pub output_device: String,
    pub tts_backend: String,
    pub tts_rate: i32,
}

#[derive(Debug, Clone)]
pub struct LiveDeviceInfo {
    pub name: String,
    pub label: String,
    pub hostapi: String,
}

pub fn resample_pcm16(samples: &[i16], src_rate: u32, dst_rate: u32) -> Vec<i16> {
    if samples.is_empty() || src_rate == 0 || dst_rate == 0 || src_rate == dst_rate {
        return samples.to_vec();
    }
    let n_in = samples.len();
    if n_in < 2 {
        return samples.to_vec();
    }
    let n_out = ((n_in as f64) * (dst_rate as f64) / (src_rate as f64)).round().max(1.0) as usize;
    let ratio = if n_out > 1 { (n_in - 1) as f64 / (n_out - 1) as f64 } else { 0.0 };
    let mut out = Vec::with_capacity(n_out);
    for i in 0..n_out {
        let pos = i as f64 * ratio;
        let idx = pos as usize;
        let frac = pos - idx as f64;
        let s0 = samples[idx] as f64;
        let s1 = samples.get(idx + 1).copied().unwrap_or(samples[idx]) as f64;
        out.push((s0 + (s1 - s0) * frac).round().clamp(-32768.0, 32767.0) as i16);
    }
    out
}

pub fn pcm16_rms(samples: &[i16]) -> f32 {
    if samples.is_empty() {
        return 0.0;
    }
    let sum: f64 = samples.iter().map(|&s| (s as f64) * (s as f64)).sum();
    ((sum / samples.len() as f64).sqrt() / 32768.0).min(1.0) as f32
}

pub fn encode_wav_bytes(samples: &[i16], sample_rate: u32) -> Vec<u8> {
    let mut buf = Cursor::new(Vec::new());
    let spec = WavSpec {
        channels: 1,
        sample_rate,
        bits_per_sample: 16,
        sample_format: SampleFormat::Int,
    };
    if let Ok(mut w) = WavWriter::new(&mut buf, spec) {
        for &s in samples {
            let _ = w.write_sample(s);
        }
        let _ = w.finalize();
    }
    buf.into_inner()
}

pub fn enumerate_audio_devices() -> (Vec<LiveDeviceInfo>, Vec<LiveDeviceInfo>) {
    let host = cpal::default_host();
    let host_name = format!("{:?}", host.id());

    let mut inputs = Vec::new();
    if let Ok(devs) = host.input_devices() {
        let mut seen = HashSet::new();
        for d in devs {
            if let Ok(name) = d.name() {
                let clean = name.trim().to_string();
                let key = clean.to_lowercase();
                if !clean.is_empty() && seen.insert(key) {
                    inputs.push(LiveDeviceInfo {
                        label: format!("{clean} ({host_name})"),
                        name: clean,
                        hostapi: host_name.clone(),
                    });
                }
            }
        }
    }

    let mut outputs = Vec::new();
    if let Ok(devs) = host.output_devices() {
        let mut seen = HashSet::new();
        for d in devs {
            if let Ok(name) = d.name() {
                let clean = name.trim().to_string();
                let key = clean.to_lowercase();
                if !clean.is_empty() && seen.insert(key) {
                    outputs.push(LiveDeviceInfo {
                        label: format!("{clean} ({host_name})"),
                        name: clean,
                        hostapi: host_name.clone(),
                    });
                }
            }
        }
    }
    (inputs, outputs)
}

fn match_live_name(saved: &str, live: &[LiveDeviceInfo]) -> Option<LiveDeviceInfo> {
    let t = saved.trim().to_lowercase();
    if t.is_empty() {
        return None;
    }
    if let Some(d) = live.iter().find(|d| d.name.to_lowercase() == t || d.label.to_lowercase() == t) {
        return Some(d.clone());
    }
    live.iter().find(|d| {
        let dn = d.name.to_lowercase();
        dn.contains(&t) || t.contains(&dn)
    }).cloned()
}

pub struct MicPriorityManager {
    pub prefs_file: PathBuf,
    pub prefs: MicPriorityPrefs,
}

impl MicPriorityManager {
    pub fn load(prefs_file: PathBuf, fallback_legacy: Option<&Path>) -> Self {
        let mut prefs = MicPriorityPrefs::default();
        let candidates = std::iter::once(prefs_file.as_path()).chain(fallback_legacy.into_iter());
        for p in candidates {
            if let Ok(raw) = fs::read_to_string(p) {
                if let Ok(parsed) = serde_json::from_str::<MicPriorityPrefs>(&raw) {
                    prefs = parsed;
                    break;
                }
            }
        }
        let mut mgr = Self { prefs_file, prefs };
        if !mgr.prefs.offline_neural_migrated {
            mgr.prefs.offline_neural_migrated = true;
            if mgr.prefs.tts_backend.is_empty()
                || mgr.prefs.tts_backend.eq_ignore_ascii_case("edge")
                || mgr.prefs.tts_backend.eq_ignore_ascii_case("sapi")
            {
                mgr.prefs.tts_backend = "offline_neural".to_string();
            }
            mgr.save();
        }
        mgr
    }

    pub fn save(&self) {
        if let Some(p) = self.prefs_file.parent() {
            let _ = fs::create_dir_all(p);
        }
        if let Ok(txt) = serde_json::to_string_pretty(&self.prefs) {
            let _ = fs::write(&self.prefs_file, txt);
        }
    }

    pub fn sync_with_catalog(&mut self, inputs: &[LiveDeviceInfo]) {
        let mut changed = false;
        for dev in inputs {
            let exists = self.prefs.mic_priority.iter().any(|e| {
                let a = e.name.to_lowercase();
                let b = dev.name.to_lowercase();
                a == b || a.contains(&b) || b.contains(&a)
            });
            if !exists {
                self.prefs.mic_priority.push(MicPriorityEntry { name: dev.name.clone(), enabled: true });
                changed = true;
            }
        }
        if changed {
            self.save();
        }
    }

    pub fn move_mic(&mut self, name: &str, delta: i32) {
        let target = name.trim().to_lowercase();
        if let Some(idx) = self.prefs.mic_priority.iter().position(|e| e.name.to_lowercase() == target) {
            if delta < 0 && idx > 0 {
                self.prefs.mic_priority.swap(idx, idx - 1);
                self.save();
            } else if delta > 0 && idx + 1 < self.prefs.mic_priority.len() {
                self.prefs.mic_priority.swap(idx, idx + 1);
                self.save();
            }
        }
    }

    pub fn set_enabled(&mut self, name: &str, enabled: bool) {
        let target = name.trim().to_lowercase();
        if let Some(e) = self.prefs.mic_priority.iter_mut().find(|e| e.name.to_lowercase() == target) {
            e.enabled = enabled;
            self.save();
        }
    }

    pub fn ordered_candidates(&self, inputs: &[LiveDeviceInfo]) -> Vec<Option<String>> {
        let mut out: Vec<Option<String>> = Vec::new();
        let mut seen = HashSet::new();
        if !self.prefs.pinned_input.is_empty() {
            if let Some(d) = match_live_name(&self.prefs.pinned_input, inputs) {
                seen.insert(d.name.to_lowercase());
                out.push(Some(d.name));
            }
        }
        for e in &self.prefs.mic_priority {
            if !e.enabled {
                continue;
            }
            if let Some(d) = match_live_name(&e.name, inputs) {
                let k = d.name.to_lowercase();
                if seen.insert(k) {
                    out.push(Some(d.name));
                }
            }
        }
        if out.is_empty() {
            out.push(None);
        }
        out
    }

    pub fn view_state(&mut self, default_backend: &str, default_rate: i32) -> AudioStateView {
        let (inputs, outputs) = enumerate_audio_devices();
        self.sync_with_catalog(&inputs);
        let cands = self.ordered_candidates(&inputs);
        let active_name = cands.first().and_then(|c| c.clone()).unwrap_or_default().to_lowercase();

        let mics = self.prefs.mic_priority.iter().enumerate().map(|(i, e)| {
            let live = match_live_name(&e.name, &inputs);
            let connected = live.is_some();
            let is_active = connected && live.as_ref().map(|d| d.name.to_lowercase() == active_name).unwrap_or(false);
            let is_pinned = !self.prefs.pinned_input.is_empty() && self.prefs.pinned_input.to_lowercase() == e.name.to_lowercase();
            MicViewRow {
                rank: i + 1,
                name: e.name.clone(),
                label: live.as_ref().map(|d| d.label.clone()).unwrap_or_else(|| format!("{} (Disconnected)", e.name)),
                hostapi: live.as_ref().map(|d| d.hostapi.clone()).unwrap_or_else(|| "Offline".into()),
                enabled: e.enabled,
                connected,
                pinned: is_pinned,
                active: is_active,
            }
        }).collect();

        let out_rows = outputs.into_iter().map(|d| OutputViewRow { name: d.name, label: d.label }).collect();
        AudioStateView {
            mics,
            outputs: out_rows,
            output_device: self.prefs.output_device.clone(),
            tts_backend: if self.prefs.tts_backend.is_empty() { default_backend.into() } else { self.prefs.tts_backend.clone() },
            tts_rate: self.prefs.tts_rate.unwrap_or(default_rate),
        }
    }
}

pub fn find_cpal_input(preferred_name: Option<&str>) -> Option<cpal::Device> {
    let host = cpal::default_host();
    if let Some(target) = preferred_name {
        let low = target.to_lowercase();
        if let Ok(devs) = host.input_devices() {
            for d in devs {
                if let Ok(nm) = d.name() {
                    if nm.to_lowercase() == low || nm.to_lowercase().contains(&low) {
                        return Some(d);
                    }
                }
            }
        }
    }
    host.default_input_device()
}

pub fn find_cpal_output(preferred_name: &str) -> Option<cpal::Device> {
    let host = cpal::default_host();
    let target = preferred_name.trim().to_lowercase();
    if !target.is_empty() {
        if let Ok(devs) = host.output_devices() {
            for d in devs {
                if let Ok(nm) = d.name() {
                    if nm.to_lowercase() == target || nm.to_lowercase().contains(&target) {
                        return Some(d);
                    }
                }
            }
        }
    }
    host.default_output_device()
}

#[allow(dead_code)]
#[derive(Debug, Clone)]
pub struct CaptureResult {
    pub wav_bytes: Vec<u8>,
    pub duration_sec: f32,
    pub device_name: String,
    pub used_fallback: bool,
}

/// Record one spoken utterance trying prioritized microphones in order until one captures cleanly.
pub fn record_utterance_with_failover<F>(
    candidates: Vec<Option<String>>,
    target_rate: u32,
    silence_rms: f32,
    silence_stop_sec: f32,
    stop_flag: Arc<AtomicBool>,
    on_level: F,
) -> Result<CaptureResult, String>
where
    F: FnMut(f32) + Send + 'static,
{
    let mut errors = Vec::new();
    let cb_level = Arc::new(std::sync::Mutex::new(on_level));

    for (rank, cand) in candidates.into_iter().enumerate() {
        let dev = match find_cpal_input(cand.as_deref()) {
            Some(d) => d,
            None => {
                errors.push(format!("{}: not available", cand.unwrap_or_else(|| "Default".into())));
                continue;
            }
        };
        let dev_name = dev.name().unwrap_or_else(|_| "Microphone".into());
        let cfg = match dev.default_input_config() {
            Ok(c) => c,
            Err(e) => {
                errors.push(format!("{dev_name}: {e}"));
                continue;
            }
        };
        let capture_rate = cfg.sample_rate().0;
        let channels = cfg.channels() as usize;
        let captured = Arc::new(std::sync::Mutex::new(Vec::<i16>::new()));
        let speech_seen = Arc::new(AtomicBool::new(false));
        let last_voice = Arc::new(std::sync::Mutex::new(Instant::now()));

        let cap_c = captured.clone();
        let ss_c = speech_seen.clone();
        let lv_c = last_voice.clone();
        let lvl_cb = cb_level.clone();

        let err_fn = |err| {
            eprintln!("cpal input error: {err}");
        };

        let stream_res = match cfg.sample_format() {
            cpal::SampleFormat::F32 => dev.build_input_stream(
                &cfg.into(),
                move |data: &[f32], _| {
                    let mut mono = Vec::with_capacity(data.len() / channels.max(1));
                    for frame in data.chunks(channels.max(1)) {
                        mono.push((frame[0].clamp(-1.0, 1.0) * 32767.0) as i16);
                    }
                    let rms = pcm16_rms(&mono);
                    if rms >= silence_rms {
                        ss_c.store(true, Ordering::Relaxed);
                        if let Ok(mut t) = lv_c.lock() { *t = Instant::now(); }
                    }
                    if let Ok(mut buf) = cap_c.lock() { buf.extend_from_slice(&mono); }
                    if let Ok(mut cb) = lvl_cb.lock() { cb((rms * 8.5).min(1.0)); }
                },
                err_fn,
                None,
            ),
            cpal::SampleFormat::I16 => dev.build_input_stream(
                &cfg.into(),
                move |data: &[i16], _| {
                    let mut mono = Vec::with_capacity(data.len() / channels.max(1));
                    for frame in data.chunks(channels.max(1)) {
                        mono.push(frame[0]);
                    }
                    let rms = pcm16_rms(&mono);
                    if rms >= silence_rms {
                        ss_c.store(true, Ordering::Relaxed);
                        if let Ok(mut t) = lv_c.lock() { *t = Instant::now(); }
                    }
                    if let Ok(mut buf) = cap_c.lock() { buf.extend_from_slice(&mono); }
                    if let Ok(mut cb) = lvl_cb.lock() { cb((rms * 8.5).min(1.0)); }
                },
                err_fn,
                None,
            ),
            fmt => {
                errors.push(format!("{dev_name}: unsupported format {fmt:?}"));
                continue;
            }
        };

        let stream = match stream_res {
            Ok(s) => s,
            Err(e) => {
                errors.push(format!("{dev_name}: {e}"));
                continue;
            }
        };
        if let Err(e) = stream.play() {
            errors.push(format!("{dev_name} start failed: {e}"));
            continue;
        }

        let started = Instant::now();
        while !stop_flag.load(Ordering::Relaxed) {
            std::thread::sleep(std::time::Duration::from_millis(50));
            let elapsed = started.elapsed().as_secs_f32();
            if elapsed >= 14.0 {
                break;
            }
            if speech_seen.load(Ordering::Relaxed) {
                let sil = last_voice.lock().map(|t| t.elapsed().as_secs_f32()).unwrap_or(0.0);
                if sil >= silence_stop_sec {
                    break;
                }
            } else if elapsed >= 6.5 {
                break;
            }
        }
        drop(stream);

        if !speech_seen.load(Ordering::Relaxed) {
            return Err("No speech detected.".to_string());
        }
        let raw_samples = captured.lock().map(|b| b.clone()).unwrap_or_default();
        if raw_samples.is_empty() {
            return Err("Empty capture buffer.".to_string());
        }
        let pcm = resample_pcm16(&raw_samples, capture_rate, target_rate);
        let dur = (pcm.len() as f32 / target_rate as f32 * 100.0).round() / 100.0;
        let wav_bytes = encode_wav_bytes(&pcm, target_rate);
        return Ok(CaptureResult {
            wav_bytes,
            duration_sec: dur,
            device_name: dev_name,
            used_fallback: rank > 0,
        });
    }

    Err(format!("All microphones failed: {}", errors.join(" | ")))
}
