
use crate::audio_priority::{find_cpal_output, resample_pcm16};
use crate::config::VoiceStudioPrefs;
use crate::emotion_director::{build_cue_timeline, classify_text_cue, sanitize_spoken_text};
use crate::protocol::{CueEvent, CueSegment, LipSyncState, VisemeSpan, WordSpan};
use base64::{engine::general_purpose::STANDARD, Engine as _};
use cpal::traits::{DeviceTrait, StreamTrait};
use futures_util::{SinkExt, StreamExt};
use rustfft::{num_complex::Complex, FftPlanner};
use serde::Serialize;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::io::{BufRead, BufReader, Cursor, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, ChildStdout, Command, Stdio};
use std::sync::atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Instant, SystemTime, UNIX_EPOCH};
use symphonia::core::audio::{AudioBufferRef, Signal};
use symphonia::core::codecs::DecoderOptions;
use symphonia::core::errors::Error as SymphoniaError;
use symphonia::core::formats::FormatOptions;
use symphonia::core::io::MediaSourceStream;
use symphonia::core::meta::MetadataOptions;
use symphonia::core::probe::Hint;
use tokio_tungstenite::tungstenite::client::IntoClientRequest;
use tokio_tungstenite::tungstenite::Message as WsMessage;
use uuid::Uuid;

#[allow(dead_code)]
#[derive(Debug, Clone)]
pub struct SpectralFrame {
    pub t_sec: f32,
    pub amp: f32,
    pub aa: f32,
    pub ih: f32,
    pub ou: f32,
    pub ee: f32,
    pub oh: f32,
    pub flux: f32,
    pub d_rms: f32,
    pub f0_norm: f32,
    pub bands20: [f32; 20],
    pub word_onset: bool,
}

impl Default for SpectralFrame {
    fn default() -> Self {
        Self {
            t_sec: 0.0,
            amp: 0.0,
            aa: 0.0,
            ih: 0.0,
            ou: 0.0,
            ee: 0.0,
            oh: 0.0,
            flux: 0.0,
            d_rms: 0.0,
            f0_norm: 0.0,
            bands20: [0.0; 20],
            word_onset: false,
        }
    }
}

#[allow(dead_code)]
#[derive(Debug, Clone)]
pub struct SynthResult {
    pub pcm16: Vec<i16>,
    pub sample_rate: u32,
    pub duration_sec: f32,
    pub word_spans: Vec<WordSpan>,
    pub viseme_spans: Vec<VisemeSpan>,
    pub spectral: Vec<SpectralFrame>,
    pub cues: Vec<CueEvent>,
    pub backend_used: String,
    pub reply_text: String,
}

/// Map Win32 SAPI native Viseme ID (0..21) into VRM 5-vowel mouth weights (aa, ih, ou, ee, oh).
pub fn sapi_viseme_to_vowels(viseme_id: u32) -> (f32, f32, f32, f32, f32) {
    match viseme_id {
        0 | 21 => (0.0, 0.0, 0.0, 0.0, 0.0), // silence / p,b,m closure
        1 => (0.72, 0.10, 0.0, 0.12, 0.04),
        2 => (0.94, 0.04, 0.0, 0.08, 0.14),
        3 => (0.25, 0.0, 0.18, 0.0, 0.86),
        4 => (0.20, 0.15, 0.0, 0.82, 0.0),
        5 => (0.14, 0.05, 0.40, 0.05, 0.34),
        6 => (0.04, 0.88, 0.0, 0.32, 0.0),
        7 => (0.04, 0.0, 0.92, 0.0, 0.22),
        8 => (0.12, 0.0, 0.30, 0.0, 0.90),
        9 => (0.64, 0.0, 0.56, 0.0, 0.20),
        10 => (0.12, 0.46, 0.10, 0.10, 0.62),
        11 => (0.78, 0.42, 0.0, 0.14, 0.0),
        12 => (0.26, 0.12, 0.08, 0.22, 0.08),
        13 => (0.10, 0.08, 0.48, 0.06, 0.28),
        14 => (0.22, 0.42, 0.04, 0.20, 0.04),
        15 => (0.04, 0.55, 0.04, 0.35, 0.04),
        16 => (0.06, 0.48, 0.28, 0.16, 0.08),
        17 => (0.08, 0.35, 0.04, 0.26, 0.04),
        18 => (0.06, 0.30, 0.12, 0.18, 0.04),
        19 => (0.14, 0.34, 0.04, 0.24, 0.04),
        20 => (0.25, 0.14, 0.12, 0.12, 0.22),
        _ => (0.20, 0.16, 0.08, 0.16, 0.08),
    }
}

/// Phonetic rule mapper producing VRM 5-vowel blendshape weights (aa, ih, ou, ee, oh) + label.
pub fn word_to_visemes(word: &str) -> Vec<(f32, f32, f32, f32, f32, &'static str)> {
    let clean: String = word
        .chars()
        .filter(|c| c.is_ascii_alphabetic())
        .map(|c| c.to_ascii_lowercase())
        .collect();
    if clean.is_empty() {
        let deva_seq = hindi_word_to_visemes(word);
        if !deva_seq.is_empty() {
            return deva_seq;
        }
        return vec![(0.08, 0.0, 0.0, 0.0, 0.0, "rest")];
    }

    let bytes = clean.as_bytes();
    let mut seq: Vec<(f32, f32, f32, f32, f32, &'static str)> = Vec::new();
    let mut i = 0;
    while i < bytes.len() {
        let two = if i + 1 < bytes.len() {
            std::str::from_utf8(&bytes[i..i + 2]).unwrap_or("")
        } else {
            ""
        };
        let ch = bytes[i] as char;

        if matches!(two, "oo" | "ou" | "ow") {
            seq.push((0.15, 0.0, 0.85, 0.0, 0.40, "U/OU"));
            i += 2;
        } else if matches!(two, "ee" | "ea" | "ey") {
            seq.push((0.05, 0.25, 0.0, 0.88, 0.0, "E/EE"));
            i += 2;
        } else if matches!(two, "oa" | "oh" | "aw" | "au" | "oi" | "oy") {
            seq.push((0.35, 0.0, 0.20, 0.0, 0.88, "O/OH"));
            i += 2;
        } else if matches!(two, "ai" | "ay" | "ae") {
            seq.push((0.75, 0.15, 0.0, 0.45, 0.0, "A/AA"));
            i += 2;
        } else if matches!(two, "ch" | "sh" | "th" | "zh" | "ph") {
            seq.push((0.05, 0.45, 0.18, 0.22, 0.0, "C/SH"));
            i += 2;
        } else if ch == 'a' {
            seq.push((0.92, 0.05, 0.0, 0.18, 0.05, "A"));
            i += 1;
        } else if matches!(ch, 'i' | 'y') {
            seq.push((0.08, 0.86, 0.0, 0.28, 0.0, "I"));
            i += 1;
        } else if matches!(ch, 'u' | 'w') {
            seq.push((0.08, 0.0, 0.88, 0.0, 0.22, "U"));
            i += 1;
        } else if ch == 'e' {
            seq.push((0.18, 0.22, 0.0, 0.84, 0.0, "E"));
            i += 1;
        } else if ch == 'o' {
            seq.push((0.25, 0.0, 0.22, 0.0, 0.90, "O"));
            i += 1;
        } else if matches!(ch, 'm' | 'b' | 'p') {
            seq.push((0.0, 0.0, 0.02, 0.0, 0.0, "M/B/P"));
            i += 1;
        } else if matches!(ch, 'f' | 'v') {
            seq.push((0.06, 0.28, 0.08, 0.14, 0.04, "F/V"));
            i += 1;
        } else if matches!(ch, 'r' | 'q') {
            seq.push((0.10, 0.08, 0.48, 0.05, 0.25, "R/O"));
            i += 1;
        } else {
            seq.push((0.22, 0.28, 0.08, 0.25, 0.08, "C"));
            i += 1;
        }
    }
    if seq.is_empty() {
        seq.push((0.18, 0.12, 0.08, 0.12, 0.10, "C"));
    }
    seq
}

/// Extract 20 ms hop FFT band energies + 20 log-mel bands + F0 pitch proxy matching CausalMotionNet.
pub fn compute_spectral_timeline(pcm16: &[i16], sample_rate: u32) -> Vec<SpectralFrame> {
    if pcm16.is_empty() || sample_rate == 0 {
        return Vec::new();
    }
    let hop = (sample_rate as usize / 50).max(64);
    let fft_len = 512usize;
    let mut planner = FftPlanner::<f32>::new();
    let fft = planner.plan_fft_forward(fft_len);
    let bin_hz = sample_rate as f32 / fft_len as f32;

    let hann: Vec<f32> = (0..fft_len)
        .map(|i| {
            let phase = 2.0 * std::f32::consts::PI * (i as f32) / ((fft_len - 1) as f32);
            0.5 * (1.0 - phase.cos())
        })
        .collect();

    // 22 log-spaced filter edges matching extract_audio_features_27d (120..7600 Hz)
    let f_min = 120.0f32;
    let f_max = (sample_rate as f32 * 0.48).min(7600.0).max(400.0);
    let ratio = (f_max / f_min).powf(1.0 / 21.0);
    let mut edges = [0.0f32; 22];
    for (k, e) in edges.iter_mut().enumerate() {
        *e = f_min * ratio.powi(k as i32);
    }

    let mut raw_rms: Vec<f32> = Vec::new();
    let mut raw_meta: Vec<(f32, f32, f32, f32, f32, f32, [f32; 20])> = Vec::new();
    let mut prev_energy = 0.0f32;

    let mut pos = 0usize;
    while pos < pcm16.len() {
        let end = (pos + fft_len).min(pcm16.len());
        let slice = &pcm16[pos..end];
        let hop_end = (pos + hop).min(pcm16.len());
        let hop_slice = &pcm16[pos..hop_end];

        let mut rms_acc = 0.0f64;
        for &s in hop_slice {
            let v = s as f64 / 32768.0;
            rms_acc += v * v;
        }
        let rms = (rms_acc / hop_slice.len().max(1) as f64).sqrt() as f32;
        raw_rms.push(rms);

        let mut buf: Vec<Complex<f32>> = vec![Complex::new(0.0, 0.0); fft_len];
        for (i, &s) in slice.iter().enumerate() {
            buf[i] = Complex::new((s as f32 / 32768.0) * hann[i], 0.0);
        }
        fft.process(&mut buf);

        let mut b_low = 0.0f32;
        let mut b_midl = 0.0f32;
        let mut b_midh = 0.0f32;
        let mut b_high = 0.0f32;
        let mut total_e = 1e-6f32;
        let mut voiced_num = 0.0f32;
        let mut voiced_den = 1e-6f32;

        let mut band_acc = [0.0f32; 20];
        let mut band_cnt = [0usize; 20];

        for (bin, c) in buf.iter().enumerate().take(fft_len / 2).skip(1) {
            let hz = bin as f32 * bin_hz;
            let mag = (c.re * c.re + c.im * c.im).sqrt();
            if (85.0..=420.0).contains(&hz) {
                voiced_num += hz * mag;
                voiced_den += mag;
            }
            for b in 0..20 {
                if hz >= edges[b] && hz <= edges[b + 2] {
                    band_acc[b] += mag;
                    band_cnt[b] += 1;
                }
            }
            if hz < 160.0 || hz > 5400.0 {
                continue;
            }
            total_e += mag;
            if hz < 540.0 {
                b_low += mag;
            } else if hz < 1150.0 {
                b_midl += mag;
            } else if hz < 2600.0 {
                b_midh += mag;
            } else {
                b_high += mag;
            }
        }

        let f0_norm = if voiced_den > 1e-4 {
            ((voiced_num / voiced_den - 85.0) / 335.0).clamp(0.0, 1.0)
        } else {
            0.0
        };
        let mut bands20 = [0.0f32; 20];
        for b in 0..20 {
            let mean = if band_cnt[b] > 0 { band_acc[b] / band_cnt[b] as f32 } else { 0.0 };
            bands20[b] = ((1.0 + mean * 4.0).ln() * 0.25).clamp(0.0, 1.5);
        }

        let flux = ((total_e - prev_energy).max(0.0) / total_e.max(0.01)).clamp(0.0, 1.0);
        prev_energy = total_e;
        raw_meta.push((b_low / total_e, b_midl / total_e, b_midh / total_e, b_high / total_e, flux, f0_norm, bands20));
        pos += hop;
    }

    let mut sorted_rms = raw_rms.clone();
    sorted_rms.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
    let p95_idx = ((sorted_rms.len() as f32) * 0.94) as usize;
    let peak_ref = sorted_rms
        .get(p95_idx.min(sorted_rms.len().saturating_sub(1)))
        .copied()
        .unwrap_or(0.08)
        .max(0.025);

    let step_sec = hop as f32 / sample_rate as f32;
    let mut frames = Vec::with_capacity(raw_rms.len());
    let mut prev_amp = 0.0f32;
    for (i, (&rms, &(r_low, r_midl, r_midh, r_high, flux, f0_norm, bands20))) in raw_rms.iter().zip(raw_meta.iter()).enumerate() {
        let amp = (rms / peak_ref).clamp(0.0, 1.0).powf(0.78);
        let d_rms = ((amp - prev_amp) * 4.0).clamp(-1.0, 1.0);
        prev_amp = amp;
        let aa = (r_midl * 2.1 + r_low * 0.35).clamp(0.0, 1.0) * amp;
        let oh = (r_low * 1.85 + r_midl * 0.25).clamp(0.0, 1.0) * amp;
        let ou = (r_low * 1.55).clamp(0.0, 1.0) * amp;
        let ee = (r_midh * 2.0 + r_high * 0.55).clamp(0.0, 1.0) * amp;
        let ih = (r_high * 1.9 + r_midh * 0.85).clamp(0.0, 1.0) * amp;
        frames.push(SpectralFrame {
            t_sec: i as f32 * step_sec,
            amp,
            aa,
            ih,
            ou,
            ee,
            oh,
            flux,
            d_rms,
            f0_norm,
            bands20,
            word_onset: false,
        });
    }
    frames
}

pub fn generate_proportional_word_spans(text: &str, duration_sec: f32) -> Vec<WordSpan> {
    let words: Vec<&str> = text.split_whitespace().collect();
    if words.is_empty() || duration_sec <= 0.02 {
        return Vec::new();
    }
    let weights: Vec<f32> = words
        .iter()
        .map(|w| {
            let alnum = w.chars().filter(|c| c.is_alphanumeric()).count() as f32;
            let vowels = w
                .chars()
                .filter(|c| matches!(c.to_ascii_lowercase(), 'a' | 'e' | 'i' | 'o' | 'u'))
                .count() as f32;
            let pause = if w.ends_with(['.', '!', '?']) {
                3.2
            } else if w.ends_with([',', ';', ':']) {
                1.6
            } else {
                0.0
            };
            (alnum + vowels * 0.65 + pause).max(1.5)
        })
        .collect();
    let total_w: f32 = weights.iter().sum::<f32>().max(1.0);
    let dur_ms = (duration_sec * 1000.0).max(50.0);

    let mut out = Vec::with_capacity(words.len());
    let mut cursor_ms = 0.0f32;
    for (w, wt) in words.iter().zip(weights.iter()) {
        let span_ms = dur_ms * (wt / total_w);
        let end_ms = (cursor_ms + span_ms).min(dur_ms);
        let stressed = w.len() >= 5 || w.ends_with(['!', '?']);
        out.push(WordSpan {
            start_ms: cursor_ms.round() as u64,
            end_ms: end_ms.round() as u64,
            word: (*w).to_string(),
            stressed,
        });
        cursor_ms = end_ms;
    }
    out
}

pub struct LipSyncEvaluator {
    word_spans: Vec<WordSpan>,
    viseme_spans: Vec<VisemeSpan>,
    spectral: Vec<SpectralFrame>,
    cues: Vec<CueEvent>,
    smooth: [f32; 6], // amp, aa, ih, ou, ee, oh
    last_word_idx: usize,
}

impl LipSyncEvaluator {
    pub fn from_synth(synth: &SynthResult) -> Self {
        Self {
            word_spans: synth.word_spans.clone(),
            viseme_spans: synth.viseme_spans.clone(),
            spectral: synth.spectral.clone(),
            cues: synth.cues.clone(),
            smooth: [0.0; 6],
            last_word_idx: usize::MAX,
        }
    }

    pub fn from_external(word_spans: Vec<WordSpan>, envelope: &[f32], duration_sec: f32, cues: Vec<CueEvent>) -> Self {
        let n = envelope.len().max(1);
        let dt = (duration_sec.max(0.1)) / (n as f32);
        let spectral = envelope
            .iter()
            .enumerate()
            .map(|(i, &e)| {
                let amp = e.clamp(0.0, 1.0);
                SpectralFrame {
                    t_sec: i as f32 * dt,
                    amp,
                    aa: amp * 0.75,
                    ih: amp * 0.35,
                    ou: amp * 0.28,
                    ee: amp * 0.42,
                    oh: amp * 0.38,
                    flux: if i > 0 { (amp - envelope[i - 1]).max(0.0) } else { 0.0 },
                    d_rms: if i > 0 { ((amp - envelope[i - 1]) * 4.0).clamp(-1.0, 1.0) } else { 0.0 },
                    f0_norm: 0.45 * amp,
                    bands20: [amp * 0.35; 20],
                    word_onset: false,
                }
            })
            .collect();
        Self {
            word_spans,
            viseme_spans: Vec::new(),
            spectral,
            cues,
            smooth: [0.0; 6],
            last_word_idx: usize::MAX,
        }
    }

    pub fn active_cue(&self, elapsed_sec: f32) -> Option<&CueEvent> {
        self.cues
            .iter()
            .find(|c| elapsed_sec >= c.start_sec && elapsed_sec <= c.end_sec)
            .or_else(|| self.cues.last())
    }

    pub fn sample_at(&mut self, elapsed_sec: f32, active: bool) -> (LipSyncState, SpectralFrame) {
        if !active {
            for s in &mut self.smooth {
                *s *= 0.62;
                if *s < 0.005 {
                    *s = 0.0;
                }
            }
            let st = LipSyncState {
                amp: self.smooth[0],
                aa: self.smooth[1],
                ih: self.smooth[2],
                ou: self.smooth[3],
                ee: self.smooth[4],
                oh: self.smooth[5],
                word: String::new(),
                phoneme: String::new(),
                cue_text: String::new(),
            };
            return (st, SpectralFrame::default());
        }

        // Look ahead +30 ms on phonetic/SAPI viseme shapes for crisp pre-articulation
        let look_ms = ((elapsed_sec + 0.030).max(0.0) * 1000.0) as u64;
        let spec_idx = if self.spectral.is_empty() {
            0
        } else {
            ((elapsed_sec.max(0.0) / 0.020) as usize).min(self.spectral.len() - 1)
        };
        let mut sp = self.spectral.get(spec_idx).cloned().unwrap_or_default();

        let mut target = [sp.amp, sp.aa, sp.ih, sp.ou, sp.ee, sp.oh];
        let mut word_now = String::new();
        let mut ph_now = String::new();

        // Check exact native SAPI viseme span first if available
        let sapi_v = self
            .viseme_spans
            .iter()
            .find(|v| look_ms >= v.start_ms && look_ms <= v.end_ms + 25)
            .map(|v| sapi_viseme_to_vowels(v.viseme_id));

        if let Some((w_idx, ws)) = self
            .word_spans
            .iter()
            .enumerate()
            .find(|(_, w)| look_ms >= w.start_ms && look_ms <= w.end_ms + 35)
        {
            if w_idx != self.last_word_idx {
                self.last_word_idx = w_idx;
                sp.word_onset = true;
            }
            word_now = ws.word.clone();
            let visemes = word_to_visemes(&ws.word);
            let span = (ws.end_ms.saturating_sub(ws.start_ms)).max(25) as f32;
            let frac = ((look_ms.saturating_sub(ws.start_ms)) as f32 / span).clamp(0.0, 0.999);
            let v_idx = ((frac * (visemes.len() as f32)) as usize).min(visemes.len() - 1);
            let (mut vaa, mut vih, mut vou, mut vee, mut voh, label) = visemes[v_idx];
            ph_now = label.to_string();

            if let Some((saa, sih, sou, see, soh)) = sapi_v {
                vaa = saa * 0.65 + vaa * 0.35;
                vih = sih * 0.65 + vih * 0.35;
                vou = sou * 0.65 + vou * 0.35;
                vee = see * 0.65 + vee * 0.35;
                voh = soh * 0.65 + voh * 0.35;
            }

            let env = if self.spectral.is_empty() { 0.72 } else { sp.amp.max(0.18) };
            let p_weight = 0.66f32;
            let s_weight = 0.34f32;
            target[0] = env;
            target[1] = vaa * env * p_weight + sp.aa * s_weight;
            target[2] = vih * env * p_weight + sp.ih * s_weight;
            target[3] = vou * env * p_weight + sp.ou * s_weight;
            target[4] = vee * env * p_weight + sp.ee * s_weight;
            target[5] = voh * env * p_weight + sp.oh * s_weight;
        }

        for i in 0..6 {
            let alpha = if target[i] > self.smooth[i] { 0.60 } else { 0.36 };
            self.smooth[i] = self.smooth[i] * (1.0 - alpha) + target[i] * alpha;
        }

        let cue_text = self.active_cue(elapsed_sec).map(|c| c.text.clone()).unwrap_or_default();
        let st = LipSyncState {
            amp: self.smooth[0].clamp(0.0, 1.0),
            aa: self.smooth[1].clamp(0.0, 1.0),
            ih: self.smooth[2].clamp(0.0, 1.0),
            ou: self.smooth[3].clamp(0.0, 1.0),
            ee: self.smooth[4].clamp(0.0, 1.0),
            oh: self.smooth[5].clamp(0.0, 1.0),
            word: word_now,
            phoneme: ph_now,
            cue_text,
        };
        (st, sp)
    }
}

fn compute_edge_sec_ms_gec() -> String {
    const TRUSTED_CLIENT_TOKEN: &str = "6A5AA1D4EAFF4E9FB37E23D68491D6F4";
    const WIN_EPOCH: u64 = 11_644_473_600;
    let unix_secs = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    let win_secs = unix_secs + WIN_EPOCH;
    let rounded = win_secs - (win_secs % 300);
    let ticks = rounded * 10_000_000;
    let raw = format!("{ticks}{TRUSTED_CLIENT_TOKEN}");
    let digest = Sha256::digest(raw.as_bytes());
    digest.iter().map(|b| format!("{b:02X}")).collect()
}

fn escape_xml(s: &str) -> String {
    s.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
        .replace('\'', "&apos;")
}

fn decode_mp3_to_pcm16(mp3_bytes: &[u8]) -> Result<(Vec<i16>, u32), String> {
    let cursor = Cursor::new(mp3_bytes.to_vec());
    let mss = MediaSourceStream::new(Box::new(cursor), Default::default());
    let mut hint = Hint::new();
    hint.with_extension("mp3");

    let probed = symphonia::default::get_probe()
        .format(&hint, mss, &FormatOptions::default(), &MetadataOptions::default())
        .map_err(|e| format!("MP3 probe failed: {e}"))?;

    let mut format = probed.format;
    let track = format
        .default_track()
        .ok_or_else(|| "No audio track in MP3".to_string())?;
    let track_id = track.id;
    let sample_rate = track.codec_params.sample_rate.unwrap_or(24000);

    let mut decoder = symphonia::default::get_codecs()
        .make(&track.codec_params, &DecoderOptions::default())
        .map_err(|e| format!("MP3 decoder init failed: {e}"))?;

    let mut pcm = Vec::<i16>::new();
    loop {
        let packet = match format.next_packet() {
            Ok(p) => p,
            Err(SymphoniaError::IoError(ref err)) if err.kind() == std::io::ErrorKind::UnexpectedEof => break,
            Err(SymphoniaError::ResetRequired) => continue,
            Err(_) => break,
        };
        if packet.track_id() != track_id {
            continue;
        }
        let decoded = match decoder.decode(&packet) {
            Ok(d) => d,
            Err(SymphoniaError::DecodeError(_)) => continue,
            Err(_) => break,
        };
        match decoded {
            AudioBufferRef::F32(buf) => {
                let chans = buf.spec().channels.count().max(1);
                let frames = buf.frames();
                for f in 0..frames {
                    let mut sum = 0.0f32;
                    for c in 0..chans {
                        sum += buf.chan(c)[f];
                    }
                    let avg = (sum / chans as f32).clamp(-1.0, 1.0);
                    pcm.push((avg * 32767.0) as i16);
                }
            }
            AudioBufferRef::S16(buf) => {
                let chans = buf.spec().channels.count().max(1);
                let frames = buf.frames();
                for f in 0..frames {
                    let mut sum = 0i32;
                    for c in 0..chans {
                        sum += buf.chan(c)[f] as i32;
                    }
                    pcm.push((sum / chans as i32).clamp(-32768, 32767) as i16);
                }
            }
            AudioBufferRef::S32(buf) => {
                let chans = buf.spec().channels.count().max(1);
                let frames = buf.frames();
                for f in 0..frames {
                    let mut sum = 0i64;
                    for c in 0..chans {
                        sum += buf.chan(c)[f] as i64;
                    }
                    pcm.push(((sum / chans as i64) >> 16).clamp(-32768, 32767) as i16);
                }
            }
            _ => {}
        }
    }

    if pcm.is_empty() {
        return Err("Decoded MP3 produced 0 samples.".to_string());
    }
    Ok((pcm, sample_rate))
}

async fn synthesize_edge_online_prosody(
    text: &str,
    voice: &str,
    rate: i32,
    pitch_pct: i32,
) -> Result<(Vec<i16>, u32, Vec<WordSpan>, Vec<VisemeSpan>), String> {
    let gec = compute_edge_sec_ms_gec();
    let conn_id = Uuid::new_v4().simple().to_string();
    let url = format!(
        "wss://speech.platform.bing.com/consumer/speech/synthesize/readaloud/edge/v1?TrustedClientToken=6A5AA1D4EAFF4E9FB37E23D68491D6F4&Sec-MS-GEC={gec}&Sec-MS-GEC-Version=1-131.0.2903.51&ConnectionId={conn_id}"
    );
    let mut req = url.into_client_request().map_err(|e| format!("Edge URL invalid: {e}"))?;
    let hdr = req.headers_mut();
    hdr.insert("Pragma", "no-cache".parse().unwrap());
    hdr.insert("Cache-Control", "no-cache".parse().unwrap());
    hdr.insert("Origin", "chrome-extension://jdiccldimpdaibmpdkjnbmckianbfold".parse().unwrap());
    hdr.insert(
        "User-Agent",
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.2903.51"
            .parse()
            .unwrap(),
    );

    let (mut ws, _) = tokio::time::timeout(
        std::time::Duration::from_secs(6),
        tokio_tungstenite::connect_async(req),
    )
    .await
    .map_err(|_| "Edge-TTS connection timed out".to_string())?
    .map_err(|e| format!("Edge-TTS handshake failed: {e}"))?;

    let cfg_msg = "Content-Type:application/json; charset=utf-8\r\nPath:speech.config\r\n\r\n\
                   {\"context\":{\"synthesis\":{\"audio\":{\"metadataoptions\":{\"sentenceBoundaryEnabled\":\"false\",\"wordBoundaryEnabled\":\"true\"},\"outputFormat\":\"audio-24khz-48kbitrate-mono-mp3\"}}}}";
    ws.send(WsMessage::Text(cfg_msg.into()))
        .await
        .map_err(|e| format!("Edge config send failed: {e}"))?;

    let pct = (rate * 8).clamp(-45, 70);
    let rate_str = if pct >= 0 { format!("+{pct}%") } else { format!("{pct}%") };
    let pitch_clamped = pitch_pct.clamp(-30, 35);
    let pitch_str = if pitch_clamped >= 0 {
        format!("+{pitch_clamped}%")
    } else {
        format!("{pitch_clamped}%")
    };
    let xml_lang = if voice.starts_with("hi-IN") {
        "hi-IN"
    } else if voice.starts_with("en-GB") {
        "en-GB"
    } else {
        "en-US"
    };
    let req_id = Uuid::new_v4().simple().to_string();
    let ssml = format!(
        "X-RequestId:{req_id}\r\nContent-Type:application/ssml+xml\r\nPath:ssml\r\n\r\n\
         <speak version='1.0' xmlns='http://www.w3.org/2001/10/synthesis' xml:lang='{xml_lang}'>\
         <voice name='{}'><prosody pitch='{pitch_str}' rate='{rate_str}'>{}</prosody></voice></speak>",
        escape_xml(voice),
        escape_xml(text)
    );
    ws.send(WsMessage::Text(ssml.into()))
        .await
        .map_err(|e| format!("Edge SSML send failed: {e}"))?;

    let mut mp3_bytes = Vec::<u8>::new();
    let mut word_spans = Vec::<WordSpan>::new();

    let deadline = tokio::time::Instant::now() + std::time::Duration::from_secs(18);
    while tokio::time::Instant::now() < deadline {
        let next = tokio::time::timeout(std::time::Duration::from_secs(5), ws.next()).await;
        let msg = match next {
            Ok(Some(Ok(m))) => m,
            _ => break,
        };
        match msg {
            WsMessage::Binary(bin) => {
                if bin.len() >= 2 {
                    let hlen = u16::from_be_bytes([bin[0], bin[1]]) as usize;
                    if 2 + hlen <= bin.len() {
                        let header = String::from_utf8_lossy(&bin[2..2 + hlen]);
                        if header.contains("Path:audio") {
                            mp3_bytes.extend_from_slice(&bin[2 + hlen..]);
                        }
                    }
                }
            }
            WsMessage::Text(txt) => {
                let s = txt.to_string();
                if s.contains("Path:turn.end") {
                    break;
                }
                if s.contains("Path:audio.metadata") {
                    if let Some((_, body)) = s.split_once("\r\n\r\n") {
                        if let Ok(val) = serde_json::from_str::<Value>(body) {
                            if let Some(arr) = val["Metadata"].as_array() {
                                for item in arr {
                                    if item["Type"].as_str() == Some("WordBoundary") {
                                        let off_ticks = item["Data"]["Offset"].as_u64().unwrap_or(0);
                                        let dur_ticks = item["Data"]["Duration"].as_u64().unwrap_or(1_200_000);
                                        let w = item["Data"]["text"]["Text"].as_str().unwrap_or("").trim();
                                        if !w.is_empty() {
                                            let start_ms = off_ticks / 10_000;
                                            let dur_ms = (dur_ticks / 10_000).max(35);
                                            word_spans.push(WordSpan {
                                                start_ms,
                                                end_ms: start_ms + dur_ms,
                                                word: w.to_string(),
                                                stressed: w.len() >= 5 || w.ends_with(['!', '?']),
                                            });
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
            }
            WsMessage::Close(_) => break,
            _ => {}
        }
    }

    if mp3_bytes.is_empty() {
        return Err("Edge-TTS returned empty audio.".to_string());
    }
    let (pcm16, sample_rate) = decode_mp3_to_pcm16(&mp3_bytes)?;
    Ok((pcm16, sample_rate, word_spans, Vec::new()))
}

#[cfg(windows)]
#[allow(dead_code)]
fn synthesize_sapi_offline_blocking(text: &str, rate: i32) -> Result<(Vec<i16>, u32, Vec<WordSpan>, Vec<VisemeSpan>), String> {
    synthesize_sapi_offline_with_prefs(text, rate, true, 0)
}

#[cfg(windows)]
fn synthesize_sapi_offline_with_prefs(
    text: &str,
    rate: i32,
    prefer_female: bool,
    pitch_steps: i32,
) -> Result<(Vec<i16>, u32, Vec<WordSpan>, Vec<VisemeSpan>), String> {
    use windows::core::{Interface, GUID, HSTRING, PCWSTR};
    use windows::Win32::Foundation::HGLOBAL;
    use windows::Win32::Media::Audio::{WAVEFORMATEX, WAVE_FORMAT_PCM};
    use windows::Win32::Media::Speech::{
        ISpEventSource, ISpStream, ISpVoice, SpStream, SpVoice, SPEVENT, SPEI_VISEME,
        SPEI_WORD_BOUNDARY, SPF_DEFAULT,
    };
    use windows::Win32::System::Com::StructuredStorage::CreateStreamOnHGlobal;
    use windows::Win32::System::Com::{
        CoCreateInstance, CoInitializeEx, CoUninitialize, CLSCTX_ALL, COINIT_APARTMENTTHREADED,
        STATFLAG_NONAME, STATSTG, STREAM_SEEK_SET,
    };

    struct ComGuard;
    impl Drop for ComGuard {
        fn drop(&mut self) {
            unsafe { CoUninitialize() };
        }
    }

    unsafe {
        CoInitializeEx(None, COINIT_APARTMENTTHREADED)
            .ok()
            .map_err(|e| format!("CoInitializeEx failed: {e}"))?;
        let _guard = ComGuard;

        let voice: ISpVoice = CoCreateInstance(&SpVoice, None, CLSCTX_ALL)
            .map_err(|e| format!("CoCreateInstance SpVoice failed: {e}"))?;
        let sp_stream: ISpStream = CoCreateInstance(&SpStream, None, CLSCTX_ALL)
            .map_err(|e| format!("CoCreateInstance SpStream failed: {e}"))?;
        let mem_stream = CreateStreamOnHGlobal(HGLOBAL::default(), true)
            .map_err(|e| format!("CreateStreamOnHGlobal failed: {e}"))?;

        let sample_rate = 22050u32;
        let bytes_per_sec = (sample_rate * 2) as u64;
        let wfx = WAVEFORMATEX {
            wFormatTag: WAVE_FORMAT_PCM as u16,
            nChannels: 1,
            nSamplesPerSec: sample_rate,
            nAvgBytesPerSec: sample_rate * 2,
            nBlockAlign: 2,
            wBitsPerSample: 16,
            cbSize: 0,
        };
        let fmt_guid: GUID = GUID::from_u128(0xc31adbae_527f_4ff5_a230_f62bb61ff70c);
        sp_stream
            .SetBaseStream(&mem_stream, &fmt_guid, &wfx)
            .map_err(|e| format!("ISpStream::SetBaseStream failed: {e}"))?;

        // Subscribe to Win32 SAPI native word boundaries & visemes (with SPFEI_FLAGCHECK bits 30 & 33)
        let evt_source_opt = voice.cast::<ISpEventSource>().ok();
        if let Some(ref src) = evt_source_opt {
            const SPFEI_FLAGCHECK: u64 = (1u64 << 30) | (1u64 << 33);
            let mask = (1u64 << SPEI_WORD_BOUNDARY.0 as u64) | (1u64 << SPEI_VISEME.0 as u64) | SPFEI_FLAGCHECK;
            let _ = src.SetInterest(mask, mask);
        }

        let unk = sp_stream
            .cast::<windows::core::IUnknown>()
            .map_err(|e| format!("Cast IUnknown failed: {e}"))?;
        voice
            .SetOutput(&unk, true)
            .map_err(|e| format!("ISpVoice::SetOutput failed: {e}"))?;
        let _ = voice.SetRate((rate * 2).clamp(-10, 10));

        let gender = if prefer_female { "Female" } else { "Male" };
        let p_step = pitch_steps.clamp(-8, 8);
        let xml_payload = format!(
            "<speak version='1.0' xml:lang='en-US'><voice required='Gender={gender}'><pitch absmiddle='{p_step}'>{}</pitch></voice></speak>",
            escape_xml(text)
        );
        let wide_xml = HSTRING::from(xml_payload.as_str());
        let wide_units: Vec<u16> = if voice.Speak(PCWSTR(wide_xml.as_ptr()), (SPF_DEFAULT.0 | 8) as u32, None).is_ok() {
            xml_payload.encode_utf16().collect()
        } else {
            let wide_plain = HSTRING::from(text);
            voice
                .Speak(PCWSTR(wide_plain.as_ptr()), SPF_DEFAULT.0 as u32, None)
                .map_err(|e| format!("ISpVoice::Speak failed: {e}"))?;
            text.encode_utf16().collect()
        };
        let _ = voice.WaitUntilDone(25_000);
        let _ = voice.SetOutput(None, false);

        // Drain exact sample-accurate SAPI WordBoundary & Viseme events
        let mut word_spans = Vec::<WordSpan>::new();
        let mut raw_visemes = Vec::<(u64, u32, u64)>::new();
        if let Some(ref src) = evt_source_opt {
            let mut buf = vec![SPEVENT::default(); 256];
            loop {
                let mut fetched = 0u32;
                if src.GetEvents(buf.len() as u32, buf.as_mut_ptr(), &mut fetched).is_err() || fetched == 0 {
                    break;
                }
                for ev in &buf[..fetched as usize] {
                    let ms = ev.ullAudioStreamOffset.saturating_mul(1000) / bytes_per_sec.max(1);
                    let ev_id = (ev._bitfield & 0xFFFF) as i32;
                    if ev_id == SPEI_WORD_BOUNDARY.0 {
                        let off = ev.lParam.0 as usize;
                        let len = ev.wParam.0 as usize;
                        let w_str = if off < wide_units.len() {
                            let end = (off + len).min(wide_units.len());
                            String::from_utf16_lossy(&wide_units[off..end])
                                .trim_matches(|c: char| c == '<' || c == '>' || c.is_whitespace())
                                .to_string()
                        } else {
                            String::new()
                        };
                        if !w_str.is_empty() {
                            let stressed = w_str.len() >= 5 || w_str.ends_with(['!', '?']);
                            word_spans.push(WordSpan { start_ms: ms, end_ms: ms + 120, word: w_str, stressed });
                        }
                    } else if ev_id == SPEI_VISEME.0 {
                        let vis_id = (ev.lParam.0 & 0xFFFF) as u32;
                        let dur_ms = ((ev.wParam.0 >> 16) as u64).clamp(35, 320);
                        raw_visemes.push((ms, vis_id, dur_ms));
                    }
                }
            }
        }

        mem_stream
            .Seek(0, STREAM_SEEK_SET, None)
            .map_err(|e| format!("IStream::Seek failed: {e}"))?;
        let mut stat = STATSTG::default();
        mem_stream
            .Stat(&mut stat, STATFLAG_NONAME)
            .map_err(|e| format!("IStream::Stat failed: {e}"))?;
        let byte_len = stat.cbSize as usize;
        if byte_len < 4 {
            return Err("SAPI produced empty audio buffer.".to_string());
        }
        let mut raw_bytes = vec![0u8; byte_len];
        let mut bytes_read = 0u32;
        mem_stream
            .Read(raw_bytes.as_mut_ptr() as *mut _, byte_len as u32, Some(&mut bytes_read))
            .ok()
            .map_err(|e| format!("IStream::Read failed: {e}"))?;

        let valid_len = (bytes_read as usize) & !1;
        let mut pcm16 = Vec::with_capacity(valid_len / 2);
        for chunk in raw_bytes[..valid_len].chunks_exact(2) {
            pcm16.push(i16::from_le_bytes([chunk[0], chunk[1]]));
        }
        if pcm16.is_empty() {
            return Err("SAPI output contained 0 samples.".to_string());
        }

        let dur_ms = ((pcm16.len() as u64) * 1000 / sample_rate as u64).max(50);
        for i in 0..word_spans.len() {
            let next_start = word_spans.get(i + 1).map(|w| w.start_ms).unwrap_or(dur_ms);
            word_spans[i].end_ms = next_start.max(word_spans[i].start_ms + 40);
        }
        if word_spans.is_empty() {
            word_spans = generate_proportional_word_spans(text, dur_ms as f32 / 1000.0);
        }

        let mut viseme_spans = Vec::with_capacity(raw_visemes.len());
        for (i, &(start_ms, vis_id, dur_hint)) in raw_visemes.iter().enumerate() {
            let next_start = raw_visemes.get(i + 1).map(|v| v.0).unwrap_or(start_ms + dur_hint);
            viseme_spans.push(VisemeSpan {
                start_ms,
                end_ms: next_start.max(start_ms + 25),
                viseme_id: vis_id,
            });
        }
        Ok((pcm16, sample_rate, word_spans, viseme_spans))
    }
}

#[cfg(not(windows))]
fn synthesize_sapi_offline_blocking(_text: &str, _rate: i32) -> Result<(Vec<i16>, u32, Vec<WordSpan>, Vec<VisemeSpan>), String> {
    Err("SAPI TTS is only available on Windows.".to_string())
}

#[cfg(not(windows))]
fn synthesize_sapi_offline_with_prefs(
    _text: &str,
    _rate: i32,
    _prefer_female: bool,
    _pitch_steps: i32,
) -> Result<(Vec<i16>, u32, Vec<WordSpan>, Vec<VisemeSpan>), String> {
    Err("SAPI TTS is only available on Windows.".to_string())
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TtsStatusInfo {
    pub active_engine: String,
    pub rss_mb: f32,
    pub worker_running: bool,
    pub has_kokoro: bool,
    pub has_piper_hi: bool,
    pub models_dir: String,
    pub python_available: bool,
    pub last_backend: String,
}

impl Default for TtsStatusInfo {
    fn default() -> Self {
        Self {
            active_engine: "unloaded".to_string(),
            rss_mb: 0.0,
            worker_running: false,
            has_kokoro: false,
            has_piper_hi: false,
            models_dir: String::new(),
            python_available: false,
            last_backend: "offline_neural".to_string(),
        }
    }
}

struct WorkerIo {
    stdin: ChildStdin,
    stdout: BufReader<ChildStdout>,
}

static WORKER_IO: OnceLock<Mutex<Option<WorkerIo>>> = OnceLock::new();
static WORKER_CHILD: OnceLock<Mutex<Option<Child>>> = OnceLock::new();
static WORKER_IN_FLIGHT: AtomicBool = AtomicBool::new(false);
static TTS_STATUS_CACHE: OnceLock<Mutex<TtsStatusInfo>> = OnceLock::new();

fn worker_io_lock() -> &'static Mutex<Option<WorkerIo>> {
    WORKER_IO.get_or_init(|| Mutex::new(None))
}

fn worker_child_lock() -> &'static Mutex<Option<Child>> {
    WORKER_CHILD.get_or_init(|| Mutex::new(None))
}

fn tts_status_lock() -> &'static Mutex<TtsStatusInfo> {
    TTS_STATUS_CACHE.get_or_init(|| Mutex::new(TtsStatusInfo::default()))
}

pub fn contains_devanagari(text: &str) -> bool {
    text.chars().any(|c| ('\u{0900}'..='\u{097F}').contains(&c))
}

fn hindi_word_to_visemes(word: &str) -> Vec<(f32, f32, f32, f32, f32, &'static str)> {
    let mut seq = Vec::new();
    for ch in word.chars() {
        if !('\u{0900}'..='\u{097F}').contains(&ch) {
            continue;
        }
        match ch {
            'आ' | 'अ' | 'ा' => seq.push((0.90, 0.05, 0.0, 0.14, 0.06, "A")),
            'इ' | 'ई' | 'ि' | 'ी' => seq.push((0.08, 0.85, 0.0, 0.30, 0.0, "I")),
            'उ' | 'ऊ' | 'ु' | 'ू' => seq.push((0.08, 0.0, 0.86, 0.0, 0.24, "U")),
            'ए' | 'ऐ' | 'े' | 'ै' => seq.push((0.20, 0.22, 0.0, 0.84, 0.0, "E")),
            'ओ' | 'औ' | 'ो' | 'ौ' | 'ऑ' | 'ॉ' => seq.push((0.26, 0.0, 0.22, 0.0, 0.88, "O")),
            'प' | 'फ' | 'ब' | 'भ' | 'म' => seq.push((0.0, 0.0, 0.02, 0.0, 0.0, "M/P")),
            '्' | 'ं' | 'ः' | 'ँ' => {}
            _ => seq.push((0.42, 0.18, 0.08, 0.16, 0.12, "HI")),
        }
    }
    seq
}

pub fn find_tts_models_dir(root_dir: &Path) -> Option<PathBuf> {
    let mut cands = vec![
        root_dir.join("models_tts"),
        root_dir.join("tts_models"),
        root_dir.join("assets").join("tts_models"),
    ];
    if let Some(parent) = root_dir.parent() {
        cands.push(parent.join("akira").join("runtime").join("tts_models"));
    }
    cands.into_iter().find(|d| {
        d.is_dir()
            && (d.join("piper-hi.onnx").is_file()
                || d.join("kokoro-v0_19.onnx").is_file()
                || d.join("kokoro-v1.0.int8.onnx").is_file()
                || d.join("kokoro-v0_19.int8.onnx").is_file())
    })
}

fn find_tts_worker_script(root_dir: &Path) -> Option<PathBuf> {
    let mut cands = vec![root_dir.join("tts_worker.py")];
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            cands.push(dir.join("tts_worker.py"));
            if let Some(p1) = dir.parent() {
                cands.push(p1.join("tts_worker.py"));
                if let Some(p2) = p1.parent() {
                    cands.push(p2.join("tts_worker.py"));
                }
            }
        }
    }
    cands.into_iter().find(|p| p.is_file())
}

fn find_python_exe(root_dir: &Path) -> Option<PathBuf> {
    let mut cands = Vec::new();
    if let Ok(custom) = std::env::var("AURA_PYTHON") {
        if !custom.trim().is_empty() {
            cands.push(PathBuf::from(custom.trim()));
        }
    }
    cands.push(root_dir.join(".venv").join("Scripts").join("python.exe"));
    if let Some(parent) = root_dir.parent() {
        cands.push(parent.join("akira").join(".venv").join("Scripts").join("python.exe"));
    }
    cands.into_iter().find(|p| p.is_file())
}

/// Immediately terminate an active Python synthesis worker process when user triggers Stop.
pub fn stop_offline_tts_if_busy() {
    if !WORKER_IN_FLIGHT.load(Ordering::Relaxed) {
        return;
    }
    if let Ok(mut guard) = worker_child_lock().lock() {
        if let Some(mut child) = guard.take() {
            let _ = child.kill();
            let _ = child.wait();
        }
    }
    if let Ok(mut st) = tts_status_lock().lock() {
        st.active_engine = "unloaded".to_string();
        st.rss_mb = 0.0;
        st.worker_running = false;
    }
}

pub fn probe_offline_capabilities(root_dir: &Path, last_backend: &str) -> TtsStatusInfo {
    let models_dir = find_tts_models_dir(root_dir);
    let has_kokoro = models_dir.as_ref().is_some_and(|d| {
        d.join("kokoro-v1.0.int8.onnx").is_file()
            || d.join("kokoro-v0_19.int8.onnx").is_file()
            || d.join("kokoro-v0_19.onnx").is_file()
    });
    let has_piper_hi = models_dir
        .as_ref()
        .is_some_and(|d| d.join("piper-hi.onnx").is_file());
    let python_available =
        find_python_exe(root_dir).is_some() && find_tts_worker_script(root_dir).is_some();

    let worker_alive = worker_child_lock()
        .lock()
        .ok()
        .and_then(|mut g| g.as_mut().map(|c| matches!(c.try_wait(), Ok(None))))
        .unwrap_or(false);

    let mut info = tts_status_lock().lock().unwrap().clone();
    if !worker_alive {
        info.active_engine = "unloaded".to_string();
        info.rss_mb = 0.0;
    }
    info.worker_running = worker_alive;
    info.has_kokoro = has_kokoro;
    info.has_piper_hi = has_piper_hi;
    info.models_dir = models_dir
        .map(|d| d.display().to_string())
        .unwrap_or_default();
    info.python_available = python_available;
    info.last_backend = last_backend.to_string();
    *tts_status_lock().lock().unwrap() = info.clone();
    info
}

pub fn get_tts_status(root_dir: &Path, last_backend: &str) -> TtsStatusInfo {
    let mut info = probe_offline_capabilities(root_dir, last_backend);
    if info.worker_running && !WORKER_IN_FLIGHT.load(Ordering::Relaxed) {
        if let Ok(resp) = send_worker_command_if_running(&json!({ "cmd": "status" })) {
            if resp["ok"].as_bool() == Some(true) {
                info.active_engine = resp["engine"].as_str().unwrap_or("unloaded").to_string();
                info.rss_mb = resp["rss_mb"].as_f64().unwrap_or(0.0) as f32;
                *tts_status_lock().lock().unwrap() = info.clone();
            }
        }
    }
    info
}

pub fn set_tts_idle_ttl(ttl_sec: u32) {
    let worker_alive = worker_child_lock()
        .lock()
        .ok()
        .and_then(|mut g| g.as_mut().map(|c| matches!(c.try_wait(), Ok(None))))
        .unwrap_or(false);
    if worker_alive && !WORKER_IN_FLIGHT.load(Ordering::Relaxed) {
        let _ = send_worker_command_if_running(&json!({ "cmd": "set_ttl", "ttl_sec": ttl_sec }));
    }
}

pub fn unload_tts_models(root_dir: &Path, kill_process: bool, last_backend: &str) -> TtsStatusInfo {
    if kill_process {
        if let Ok(mut io_guard) = worker_io_lock().try_lock() {
            if let Some(mut io) = io_guard.take() {
                let _ = io.stdin.write_all(b"{\"cmd\":\"quit\"}\n");
                let _ = io.stdin.flush();
            }
        }
        if let Ok(mut c_guard) = worker_child_lock().lock() {
            if let Some(mut child) = c_guard.take() {
                let _ = child.kill();
                let _ = child.wait();
            }
        }
        if let Ok(mut st) = tts_status_lock().lock() {
            st.active_engine = "unloaded".to_string();
            st.rss_mb = 0.0;
            st.worker_running = false;
        }
    } else if !WORKER_IN_FLIGHT.load(Ordering::Relaxed) {
        if let Ok(resp) = send_worker_command_if_running(&json!({ "cmd": "unload" })) {
            if let Ok(mut st) = tts_status_lock().lock() {
                st.active_engine = resp["engine"].as_str().unwrap_or("unloaded").to_string();
                st.rss_mb = resp["rss_mb"].as_f64().unwrap_or(0.0) as f32;
            }
        }
    }
    probe_offline_capabilities(root_dir, last_backend)
}

fn send_worker_command_if_running(req: &Value) -> Result<Value, String> {
    let mut io_guard = worker_io_lock()
        .lock()
        .map_err(|_| "TTS worker IO lock poisoned".to_string())?;
    let Some(io) = io_guard.as_mut() else {
        return Err("TTS worker not running".to_string());
    };
    let line = serde_json::to_string(req).map_err(|e| format!("JSON encode error: {e}"))?;
    if io.stdin.write_all(line.as_bytes()).is_err()
        || io.stdin.write_all(b"\n").is_err()
        || io.stdin.flush().is_err()
    {
        *io_guard = None;
        return Err("Failed writing to TTS worker".to_string());
    }
    let mut resp_line = String::new();
    match io.stdout.read_line(&mut resp_line) {
        Ok(0) | Err(_) => {
            *io_guard = None;
            Err("TTS worker closed stdout".to_string())
        }
        Ok(_) => serde_json::from_str::<Value>(resp_line.trim())
            .map_err(|e| format!("Invalid worker JSON: {e}")),
    }
}

fn ensure_and_call_worker(
    root_dir: &Path,
    ttl_sec: u32,
    req: &Value,
) -> Result<Value, String> {
    let python = find_python_exe(root_dir).ok_or_else(|| "Python venv not found for offline neural TTS".to_string())?;
    let script = find_tts_worker_script(root_dir).ok_or_else(|| "tts_worker.py not found".to_string())?;
    let models_dir = find_tts_models_dir(root_dir).ok_or_else(|| "No offline TTS models found".to_string())?;

    let mut io_guard = worker_io_lock()
        .lock()
        .map_err(|_| "TTS worker lock poisoned".to_string())?;

    let need_spawn = {
        let mut child_guard = worker_child_lock().lock().unwrap();
        let alive = child_guard
            .as_mut()
            .is_some_and(|c| matches!(c.try_wait(), Ok(None)));
        if !alive || io_guard.is_none() {
            *child_guard = None;
            *io_guard = None;
            true
        } else {
            false
        }
    };

    if need_spawn {
        let mut cmd = Command::new(&python);
        cmd.arg(&script)
            .arg(&models_dir)
            .env("AURA_TTS_IDLE_TTL", ttl_sec.to_string())
            .env("PYTHONIOENCODING", "utf-8")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null());
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            cmd.creation_flags(0x08000000);
        }
        let mut child = cmd
            .spawn()
            .map_err(|e| format!("Failed spawning tts_worker.py: {e}"))?;
        let stdin = child.stdin.take().ok_or("Missing worker stdin")?;
        let stdout = child.stdout.take().ok_or("Missing worker stdout")?;
        *io_guard = Some(WorkerIo {
            stdin,
            stdout: BufReader::new(stdout),
        });
        *worker_child_lock().lock().unwrap() = Some(child);
    }

    WORKER_IN_FLIGHT.store(true, Ordering::Relaxed);
    let call_res = (|| -> Result<Value, String> {
        let io = io_guard.as_mut().ok_or("Worker IO unavailable")?;
        let line = serde_json::to_string(req).map_err(|e| format!("JSON encode error: {e}"))?;
        io.stdin
            .write_all(line.as_bytes())
            .and_then(|_| io.stdin.write_all(b"\n"))
            .and_then(|_| io.stdin.flush())
            .map_err(|e| format!("Worker write failed: {e}"))?;

        let mut resp_line = String::new();
        let n = io
            .stdout
            .read_line(&mut resp_line)
            .map_err(|e| format!("Worker read failed: {e}"))?;
        if n == 0 {
            return Err("Worker interrupted/closed".to_string());
        }
        serde_json::from_str::<Value>(resp_line.trim())
            .map_err(|e| format!("Worker returned bad JSON: {e}"))
    })();
    WORKER_IN_FLIGHT.store(false, Ordering::Relaxed);

    match call_res {
        Ok(val) => {
            if let Ok(mut st) = tts_status_lock().lock() {
                if let Some(eng) = val["engine"].as_str() {
                    st.active_engine = eng.to_string();
                }
                if let Some(rss) = val["rss_mb"].as_f64() {
                    st.rss_mb = rss as f32;
                }
                st.worker_running = true;
            }
            Ok(val)
        }
        Err(e) => {
            *io_guard = None;
            if let Ok(mut cg) = worker_child_lock().lock() {
                if let Some(mut c) = cg.take() {
                    let _ = c.kill();
                    let _ = c.wait();
                }
            }
            if let Ok(mut st) = tts_status_lock().lock() {
                st.active_engine = "unloaded".to_string();
                st.rss_mb = 0.0;
                st.worker_running = false;
            }
            Err(e)
        }
    }
}

pub fn split_bilingual_clauses(text: &str, lang_mode: &str) -> Vec<(String, String, u32)> {
    let mut raw_clauses: Vec<(String, u32)> = Vec::new();
    let mut cur = String::new();
    for ch in text.chars() {
        if matches!(ch, '।' | '.' | '!' | '?' | '\n') {
            cur.push(ch);
            let t = cur.trim().to_string();
            if !t.is_empty() {
                raw_clauses.push((t, 230));
            }
            cur.clear();
        } else if matches!(ch, ',' | ';' | ':') && cur.chars().count() >= 18 {
            cur.push(ch);
            let t = cur.trim().to_string();
            if !t.is_empty() {
                raw_clauses.push((t, 120));
            }
            cur.clear();
        } else {
            cur.push(ch);
        }
    }
    let tail = cur.trim().to_string();
    if !tail.is_empty() {
        raw_clauses.push((tail, 160));
    }
    if raw_clauses.is_empty() {
        return Vec::new();
    }

    let forced = match lang_mode.to_lowercase().as_str() {
        "en" => Some("en"),
        "hi" => Some("hi"),
        _ => None,
    };

    let mut out = Vec::new();
    for (clause, pause_ms) in raw_clauses {
        if let Some(fl) = forced {
            out.push((clause, fl.to_string(), pause_ms));
            continue;
        }
        let has_deva = contains_devanagari(&clause);
        let latin_runs = clause
            .split_whitespace()
            .filter(|w| w.chars().filter(|c| c.is_ascii_alphabetic()).count() >= 2)
            .count();

        if !has_deva {
            out.push((clause, "en".to_string(), pause_ms));
        } else if latin_runs == 0 {
            out.push((clause, "hi".to_string(), pause_ms));
        } else {
            // Split mixed Hinglish clause seamlessly across script boundaries
            let words: Vec<&str> = clause.split_whitespace().collect();
            let mut seg_words: Vec<&str> = Vec::new();
            let mut seg_lang: Option<&str> = None;
            for (idx, w) in words.iter().enumerate() {
                let w_is_deva = contains_devanagari(w);
                let w_is_latin = w.chars().any(|c| c.is_ascii_alphabetic());
                let w_lang = if w_is_deva {
                    "hi"
                } else if w_is_latin {
                    "en"
                } else {
                    seg_lang.unwrap_or("en")
                };
                if let Some(cur_l) = seg_lang {
                    if cur_l != w_lang && !seg_words.is_empty() {
                        out.push((seg_words.join(" "), cur_l.to_string(), 35));
                        seg_words.clear();
                    }
                }
                seg_lang = Some(w_lang);
                seg_words.push(w);
                if idx + 1 == words.len() && !seg_words.is_empty() {
                    out.push((seg_words.join(" "), seg_lang.unwrap_or("en").to_string(), pause_ms));
                }
            }
        }
    }
    out
}

fn emotion_pitch_and_gain(emotion: &str, emo_str: f32) -> (f32, f32) {
    let s = emo_str.clamp(0.0, 1.5);
    let (base_st, base_gain) = match emotion {
        "joy" => (0.75, 1.05),
        "fun" => (0.60, 1.04),
        "surprised" => (0.95, 1.07),
        "shy" => (0.35, 0.91),
        "sorrow" => (-0.65, 0.89),
        "angry" => (-0.30, 1.10),
        "think" => (-0.20, 0.96),
        "relaxed" => (-0.15, 0.97),
        _ => (0.0, 1.0),
    };
    (base_st * s, 1.0 + (base_gain - 1.0) * s.min(1.0))
}

/// Duration-preserving OLA pitch shifter + amplitude scaling + anti-click edge fades.
pub fn pitch_shift_ola(pcm16: &[i16], sr: u32, semitones: f32, gain: f32) -> Vec<i16> {
    if pcm16.is_empty() {
        return Vec::new();
    }
    let st = semitones.clamp(-5.0, 5.0);
    if st.abs() < 0.05 && (gain - 1.0).abs() < 0.02 {
        let mut out = pcm16.to_vec();
        apply_edge_fades(&mut out, sr);
        return out;
    }
    if st.abs() < 0.05 {
        let mut out: Vec<i16> = pcm16
            .iter()
            .map(|&s| ((s as f32 * gain).clamp(-32767.0, 32767.0)) as i16)
            .collect();
        apply_edge_fades(&mut out, sr);
        return out;
    }

    let win_len = ((sr as f32 * 0.028) as usize).clamp(256, 1536);
    let hop = (win_len / 4).max(64);
    let ratio = 2.0f32.powf(st / 12.0);
    let n = pcm16.len();

    let hann: Vec<f32> = (0..win_len)
        .map(|i| {
            let ph = 2.0 * std::f32::consts::PI * (i as f32) / ((win_len - 1) as f32);
            0.5 * (1.0 - ph.cos())
        })
        .collect();

    let mut out_acc = vec![0.0f32; n];
    let mut norm_acc = vec![0.0f32; n];

    let mut out_pos = 0usize;
    while out_pos < n {
        let read_start = out_pos as f32;
        for j in 0..win_len {
            let dst = out_pos + j;
            if dst >= n {
                break;
            }
            let src_f = (read_start + (j as f32) * ratio).min((n - 1) as f32);
            let i0 = src_f.floor() as usize;
            let i1 = (i0 + 1).min(n - 1);
            let frac = src_f - i0 as f32;
            let sample = pcm16[i0] as f32 * (1.0 - frac) + pcm16[i1] as f32 * frac;
            let w = hann[j];
            out_acc[dst] += sample * w * w;
            norm_acc[dst] += w * w;
        }
        out_pos += hop;
    }

    let mut out = Vec::with_capacity(n);
    for i in 0..n {
        let v = if norm_acc[i] > 1e-4 {
            out_acc[i] / norm_acc[i]
        } else {
            pcm16[i] as f32
        };
        out.push(((v * gain).clamp(-32767.0, 32767.0)) as i16);
    }
    apply_edge_fades(&mut out, sr);
    out
}

fn apply_edge_fades(pcm: &mut [i16], sr: u32) {
    let fade = ((sr as f32 * 0.008) as usize).min(pcm.len() / 2);
    if fade == 0 {
        return;
    }
    for i in 0..fade {
        let w = i as f32 / fade as f32;
        pcm[i] = (pcm[i] as f32 * w) as i16;
        let ri = pcm.len() - 1 - i;
        pcm[ri] = (pcm[ri] as f32 * w) as i16;
    }
}

fn resample_linear_mono(pcm: &[i16], from_sr: u32, to_sr: u32) -> Vec<i16> {
    if from_sr == 0 || to_sr == 0 || from_sr == to_sr || pcm.is_empty() {
        return pcm.to_vec();
    }
    let out_len = ((pcm.len() as f64) * (to_sr as f64 / from_sr as f64)).round().max(1.0) as usize;
    let ratio = (pcm.len().saturating_sub(1)) as f64 / (out_len.saturating_sub(1).max(1)) as f64;
    let mut out = Vec::with_capacity(out_len);
    for i in 0..out_len {
        let pos = i as f64 * ratio;
        let i0 = (pos.floor() as usize).min(pcm.len() - 1);
        let i1 = (i0 + 1).min(pcm.len() - 1);
        let f = (pos - i0 as f64) as f32;
        let v = pcm[i0] as f32 * (1.0 - f) + pcm[i1] as f32 * f;
        out.push(v.clamp(-32767.0, 32767.0) as i16);
    }
    out
}

fn resolve_clause_emotion(clause: &str, segments: &[CueSegment], prefs: &VoiceStudioPrefs) -> String {
    let ov = prefs.voice_emotion.trim().to_lowercase();
    if !ov.is_empty() && ov != "auto" {
        return ov;
    }
    let c_low = clause.to_lowercase();
    for seg in segments {
        let s_low = seg.text.to_lowercase();
        if !s_low.is_empty() && (c_low.contains(&s_low) || s_low.contains(&c_low)) {
            if !seg.emotion.trim().is_empty() {
                return seg.emotion.trim().to_lowercase();
            }
        }
    }
    let (em, _, _) = classify_text_cue(clause, "neutral");
    em
}

fn edge_voice_for_clause(lang: &str, edge_default: &str, prefs: &VoiceStudioPrefs) -> String {
    if lang == "hi" {
        let hi = prefs.edge_hi_voice.trim();
        return if hi.is_empty() {
            "hi-IN-SwaraNeural".to_string()
        } else {
            hi.to_string()
        };
    }
    match prefs.en_voice.as_str() {
        "bf_emma" => "en-GB-SoniaNeural".to_string(),
        "bf_isabella" => "en-GB-LibbyNeural".to_string(),
        "bm_george" => "en-GB-RyanNeural".to_string(),
        "bm_lewis" => "en-GB-ThomasNeural".to_string(),
        "am_adam" | "am_michael" => "en-US-GuyNeural".to_string(),
        "af_nicole" => "en-US-JennyNeural".to_string(),
        "af_sarah" | "af_sky" => "en-US-AriaNeural".to_string(),
        _ => {
            if edge_default.trim().is_empty() {
                "en-US-AvaNeural".to_string()
            } else {
                edge_default.to_string()
            }
        }
    }
}

pub fn decode_b64_pcm16(b64: &str) -> Result<Vec<i16>, String> {
    let raw = STANDARD.decode(b64).map_err(|e| format!("PCM base64 decode error: {e}"))?;
    let valid = raw.len() & !1;
    let mut pcm = Vec::with_capacity(valid / 2);
    for ch in raw[..valid].chunks_exact(2) {
        pcm.push(i16::from_le_bytes([ch[0], ch[1]]));
    }
    Ok(pcm)
}

async fn try_offline_neural_clauses(
    root_dir: &Path,
    clean: &str,
    clauses: &[(String, String, u32)],
    segments: &[CueSegment],
    speed: f32,
    vp: &VoiceStudioPrefs,
    gen_id: u64,
    current_gen: &Arc<AtomicU64>,
) -> Result<Option<SynthResult>, String> {
    let mut combined_pcm = Vec::<i16>::new();
    let target_sr = 24000u32;
    let mut last_engine = String::new();

    for (clause, c_lang, pause_ms) in clauses {
        if current_gen.load(Ordering::Relaxed) != gen_id {
            return Err("Speech stopped.".to_string());
        }
        let c_emo = resolve_clause_emotion(clause, segments, vp);
        let req = json!({
            "cmd": "synth",
            "text": clause,
            "lang": c_lang,
            "emotion": c_emo,
            "emotion_strength": vp.emotion_strength,
            "en_voice": vp.en_voice,
            "en_blend_voice": vp.en_blend_voice,
            "en_blend_mix": vp.en_blend_mix,
            "hi_voice": vp.hi_voice,
            "speed": speed,
        });
        let root_c = root_dir.to_path_buf();
        let ttl = vp.unload_ttl_sec;
        let resp_res = tokio::task::spawn_blocking(move || ensure_and_call_worker(&root_c, ttl, &req))
            .await
            .map_err(|e| format!("TTS worker task panic: {e}"))?;

        if current_gen.load(Ordering::Relaxed) != gen_id {
            return Err("Speech stopped.".to_string());
        }

        match resp_res {
            Ok(resp) if resp["ok"].as_bool() == Some(true) => {
                let b64 = resp["pcm16_b64"].as_str().ok_or("Missing pcm16_b64")?;
                let sr = resp["sample_rate"].as_u64().unwrap_or(24000) as u32;
                let raw_pcm = decode_b64_pcm16(b64)?;
                let (emo_st, emo_gain) = emotion_pitch_and_gain(&c_emo, vp.emotion_strength);
                let total_st = (vp.pitch_semitones + emo_st * 0.72).clamp(-4.5, 4.5);
                let shaped = pitch_shift_ola(&raw_pcm, sr, total_st, emo_gain);
                let resampled = resample_linear_mono(&shaped, sr, target_sr);
                combined_pcm.extend_from_slice(&resampled);

                let gap_ms = ((*pause_ms as f32) * vp.pause_scale).round() as usize;
                let sil = (target_sr as usize * gap_ms) / 1000;
                combined_pcm.resize(combined_pcm.len() + sil, 0);
                last_engine = resp["engine"].as_str().unwrap_or("offline_neural").to_string();
            }
            Ok(resp) => {
                eprintln!("[AURA Offline TTS] clause failed: {}", resp["error"]);
                return Ok(None);
            }
            Err(e) => {
                eprintln!("[AURA Offline TTS] unavailable ({e}), checking fallback.");
                return Ok(None);
            }
        }
    }

    if combined_pcm.is_empty() {
        return Ok(None);
    }
    if current_gen.load(Ordering::Relaxed) != gen_id {
        return Err("Speech stopped.".to_string());
    }
    let duration_sec = (combined_pcm.len() as f32 / target_sr as f32).max(0.1);
    let word_spans = generate_proportional_word_spans(clean, duration_sec);
    let spectral = compute_spectral_timeline(&combined_pcm, target_sr);
    let cues = build_cue_timeline(clean, duration_sec, segments);
    Ok(Some(SynthResult {
        pcm16: combined_pcm,
        sample_rate: target_sr,
        duration_sec,
        word_spans,
        viseme_spans: Vec::new(),
        spectral,
        cues,
        backend_used: if last_engine.is_empty() {
            "offline_neural".to_string()
        } else {
            last_engine
        },
        reply_text: clean.to_string(),
    }))
}

pub async fn synthesize_speech_with_prefs(
    root_dir: &Path,
    text: &str,
    segments: &[CueSegment],
    backend: &str,
    voice: &str,
    rate: i32,
    voice_prefs: &VoiceStudioPrefs,
    gen_id: u64,
    current_gen: &Arc<AtomicU64>,
) -> Result<SynthResult, String> {
    let clean = sanitize_spoken_text(text);
    if clean.is_empty() {
        return Err("Nothing to speak.".to_string());
    }
    if current_gen.load(Ordering::Relaxed) != gen_id {
        return Err("Speech stopped.".to_string());
    }

    let clauses = split_bilingual_clauses(&clean, &voice_prefs.language);
    let mut vp = voice_prefs.clone();
    vp.clamp_in_place();
    let speed = (1.0 + (rate as f32) * 0.08).clamp(0.68, 1.45);

    if backend.eq_ignore_ascii_case("offline_neural") {
        if let Some(res) = try_offline_neural_clauses(
            root_dir, &clean, &clauses, segments, speed, &vp, gen_id, current_gen,
        )
        .await?
        {
            return Ok(res);
        }
    }

    if backend.eq_ignore_ascii_case("edge") {
        let mut combined_pcm = Vec::<i16>::new();
        let target_sr = 24000u32;
        let mut edge_failed = false;

        for (clause, c_lang, pause_ms) in &clauses {
            if current_gen.load(Ordering::Relaxed) != gen_id {
                return Err("Speech stopped.".to_string());
            }
            let c_emo = resolve_clause_emotion(clause, segments, &vp);
            let (emo_st, emo_gain) = emotion_pitch_and_gain(&c_emo, vp.emotion_strength);
            let pitch_pct = ((vp.pitch_semitones + emo_st) * 6.0).round() as i32;
            let e_voice = edge_voice_for_clause(c_lang, voice, &vp);
            match synthesize_edge_online_prosody(clause, &e_voice, rate, pitch_pct).await {
                Ok((raw_pcm, sr, _, _)) => {
                    let gained = pitch_shift_ola(&raw_pcm, sr, 0.0, emo_gain);
                    let resampled = resample_linear_mono(&gained, sr, target_sr);
                    combined_pcm.extend_from_slice(&resampled);
                    let gap_ms = ((*pause_ms as f32) * vp.pause_scale).round() as usize;
                    let sil = (target_sr as usize * gap_ms) / 1000;
                    combined_pcm.resize(combined_pcm.len() + sil, 0);
                }
                Err(err) => {
                    eprintln!("[AURA TTS] Edge-TTS unavailable ({err}), switching to Offline Neural / SAPI.");
                    edge_failed = true;
                    break;
                }
            }
        }

        if !edge_failed && !combined_pcm.is_empty() {
            if current_gen.load(Ordering::Relaxed) != gen_id {
                return Err("Speech stopped.".to_string());
            }
            let duration_sec = (combined_pcm.len() as f32 / target_sr as f32).max(0.1);
            let word_spans = generate_proportional_word_spans(&clean, duration_sec);
            let spectral = compute_spectral_timeline(&combined_pcm, target_sr);
            let cues = build_cue_timeline(&clean, duration_sec, segments);
            return Ok(SynthResult {
                pcm16: combined_pcm,
                sample_rate: target_sr,
                duration_sec,
                word_spans,
                viseme_spans: Vec::new(),
                spectral,
                cues,
                backend_used: "edge".to_string(),
                reply_text: clean,
            });
        }

        // Edge failed -> seamlessly use Offline Neural (Kokoro/Piper) before falling back to SAPI!
        if let Some(res) = try_offline_neural_clauses(
            root_dir, &clean, &clauses, segments, speed, &vp, gen_id, current_gen,
        )
        .await?
        {
            return Ok(res);
        }
    }

    if current_gen.load(Ordering::Relaxed) != gen_id {
        return Err("Speech stopped.".to_string());
    }
    let clean_c = clean.clone();
    let main_emo = resolve_clause_emotion(&clean, segments, &vp);
    let (emo_st, emo_gain) = emotion_pitch_and_gain(&main_emo, vp.emotion_strength);
    let prefer_female = !vp.en_voice.starts_with("am_")
        && !vp.en_voice.starts_with("bm_")
        && !vp.hi_voice.contains("Madhur");
    let xml_pitch = ((vp.pitch_semitones + emo_st) * 1.5).round() as i32;
    let (raw_pcm, sr, mut word_spans, viseme_spans) =
        tokio::task::spawn_blocking(move || {
            synthesize_sapi_offline_with_prefs(&clean_c, rate, prefer_female, xml_pitch)
        })
        .await
        .map_err(|e| format!("SAPI task panic: {e}"))??;
    if current_gen.load(Ordering::Relaxed) != gen_id {
        return Err("Speech stopped.".to_string());
    }
    let total_st = (vp.pitch_semitones + emo_st * 0.65).clamp(-4.5, 4.5);
    let pcm16 = pitch_shift_ola(&raw_pcm, sr, total_st, emo_gain);

    let duration_sec = (pcm16.len() as f32 / sr.max(1) as f32).max(0.1);
    if word_spans.is_empty() {
        word_spans = generate_proportional_word_spans(&clean, duration_sec);
    }
    let spectral = compute_spectral_timeline(&pcm16, sr);
    let cues = build_cue_timeline(&clean, duration_sec, segments);

    Ok(SynthResult {
        pcm16,
        sample_rate: sr,
        duration_sec,
        word_spans,
        viseme_spans,
        spectral,
        cues,
        backend_used: "sapi".to_string(),
        reply_text: clean,
    })
}

#[allow(dead_code)]
pub async fn synthesize_speech(
    text: &str,
    segments: &[CueSegment],
    backend: &str,
    voice: &str,
    rate: i32,
) -> Result<SynthResult, String> {
    let gen = Arc::new(AtomicU64::new(1));
    synthesize_speech_with_prefs(
        Path::new("."),
        text,
        segments,
        backend,
        voice,
        rate,
        &VoiceStudioPrefs::default(),
        1,
        &gen,
    )
    .await
}

pub struct PlaybackHandle {
    pub frames_played: Arc<AtomicUsize>,
    pub out_rate: u32,
    pub stop_flag: Arc<AtomicBool>,
    pub finished: Arc<AtomicBool>,
    pub started_at: Instant,
}

impl PlaybackHandle {
    pub fn elapsed_sec(&self) -> f32 {
        if self.out_rate > 0 {
            let played = self.frames_played.load(Ordering::Relaxed);
            if played > 0 {
                return played as f32 / self.out_rate as f32;
            }
        }
        self.started_at.elapsed().as_secs_f32()
    }
}

/// Start asynchronous soundcard playback returning a sample-locked PlaybackHandle.
pub fn start_cpal_playback(
    pcm16: &[i16],
    src_rate: u32,
    output_device_name: &str,
    stop_flag: Arc<AtomicBool>,
) -> Result<PlaybackHandle, String> {
    let dev = find_cpal_output(output_device_name)
        .ok_or_else(|| "No audio output device found.".to_string())?;
    let cfg = dev
        .default_output_config()
        .map_err(|e| format!("Output config failed: {e}"))?;
    let out_rate = cfg.sample_rate().0;
    let channels = cfg.channels() as usize;
    let mono = Arc::new(resample_pcm16(pcm16, src_rate, out_rate));
    let total_frames = mono.len();
    let cursor = Arc::new(AtomicUsize::new(0));
    let finished = Arc::new(AtomicBool::new(false));

    let cur_c = cursor.clone();
    let stop_c = stop_flag.clone();
    let mono_c = mono.clone();
    let sample_fmt = cfg.sample_format();
    let stream_cfg: cpal::StreamConfig = cfg.into();

    let handle = PlaybackHandle {
        frames_played: cursor.clone(),
        out_rate,
        stop_flag: stop_flag.clone(),
        finished: finished.clone(),
        started_at: Instant::now(),
    };

    let fin_thread = finished.clone();
    std::thread::spawn(move || {
        let err_fn = |e| eprintln!("[AURA cpal out error] {e}");
        let res = match sample_fmt {
            cpal::SampleFormat::F32 => {
                let fin_c = fin_thread.clone();
                dev.build_output_stream(
                    &stream_cfg,
                    move |data: &mut [f32], _| {
                        let stopped = stop_c.load(Ordering::Relaxed);
                        for frame in data.chunks_mut(channels.max(1)) {
                            let idx = cur_c.load(Ordering::Relaxed);
                            let val = if !stopped && idx < total_frames {
                                cur_c.store(idx + 1, Ordering::Relaxed);
                                mono_c[idx] as f32 / 32768.0
                            } else {
                                if idx >= total_frames {
                                    fin_c.store(true, Ordering::Relaxed);
                                }
                                0.0
                            };
                            for ch in frame.iter_mut() {
                                *ch = val;
                            }
                        }
                    },
                    err_fn,
                    None,
                )
            }
            cpal::SampleFormat::I16 => {
                let fin_c = fin_thread.clone();
                dev.build_output_stream(
                    &stream_cfg,
                    move |data: &mut [i16], _| {
                        let stopped = stop_c.load(Ordering::Relaxed);
                        for frame in data.chunks_mut(channels.max(1)) {
                            let idx = cur_c.load(Ordering::Relaxed);
                            let val = if !stopped && idx < total_frames {
                                cur_c.store(idx + 1, Ordering::Relaxed);
                                mono_c[idx]
                            } else {
                                if idx >= total_frames {
                                    fin_c.store(true, Ordering::Relaxed);
                                }
                                0
                            };
                            for ch in frame.iter_mut() {
                                *ch = val;
                            }
                        }
                    },
                    err_fn,
                    None,
                )
            }
            cpal::SampleFormat::U16 => {
                let fin_c = fin_thread.clone();
                dev.build_output_stream(
                    &stream_cfg,
                    move |data: &mut [u16], _| {
                        let stopped = stop_c.load(Ordering::Relaxed);
                        for frame in data.chunks_mut(channels.max(1)) {
                            let idx = cur_c.load(Ordering::Relaxed);
                            let val = if !stopped && idx < total_frames {
                                cur_c.store(idx + 1, Ordering::Relaxed);
                                ((mono_c[idx] as i32) + 32768) as u16
                            } else {
                                if idx >= total_frames {
                                    fin_c.store(true, Ordering::Relaxed);
                                }
                                32768
                            };
                            for ch in frame.iter_mut() {
                                *ch = val;
                            }
                        }
                    },
                    err_fn,
                    None,
                )
            }
            _ => {
                fin_thread.store(true, Ordering::Relaxed);
                return;
            }
        };

        let Ok(stream) = res else {
            fin_thread.store(true, Ordering::Relaxed);
            return;
        };
        if stream.play().is_err() {
            fin_thread.store(true, Ordering::Relaxed);
            return;
        }
        while !stop_flag.load(Ordering::Relaxed) && !fin_thread.load(Ordering::Relaxed) {
            std::thread::sleep(std::time::Duration::from_millis(25));
        }
        std::thread::sleep(std::time::Duration::from_millis(45));
        drop(stream);
    });

    Ok(handle)
}

#[allow(dead_code)]
pub fn _verify_sync_lock(_m: &Arc<Mutex<Option<PlaybackHandle>>>) {}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_visemes_and_spectral_timeline() {
        let vis = word_to_visemes("Akira");
        assert!(!vis.is_empty());
        assert!(vis[0].0 > 0.5, "Expected open 'A' viseme first");

        assert_eq!(sapi_viseme_to_vowels(21), (0.0, 0.0, 0.0, 0.0, 0.0));
        assert!(sapi_viseme_to_vowels(2).0 > 0.9);
        assert!(sapi_viseme_to_vowels(8).4 > 0.8);

        let sr = 16000u32;
        let samples: Vec<i16> = (0..8000)
            .map(|i| ((i as f32 * 2.0 * std::f32::consts::PI * 440.0 / sr as f32).sin() * 12000.0) as i16)
            .collect();
        let spec = compute_spectral_timeline(&samples, sr);
        assert!(spec.len() >= 20);
        assert!(spec.iter().any(|f| f.amp > 0.4));
        assert!(spec.iter().all(|f| f.bands20.iter().all(|v| v.is_finite())));

        let spans = generate_proportional_word_spans("Hello Akira", 1.2);
        assert_eq!(spans.len(), 2);
        assert!(spans[1].end_ms <= 1205);
    }

    #[cfg(windows)]
    #[test]
    fn test_sapi_native_word_boundaries() {
        let res = synthesize_sapi_offline_blocking("Hello Bikash, welcome back.", 1);
        if let Ok((pcm, sr, words, visemes)) = res {
            assert!(pcm.len() > 2000 && sr == 22050);
            assert!(words.len() >= 3);
            assert!(!visemes.is_empty(), "Expected native Win32 SAPI viseme events");
        }
    }

    #[cfg(windows)]
    #[test]
    fn test_sapi_gender_voice_switching() {
        let same_txt = "Hello, testing voice identity today.";
        let fem = synthesize_sapi_offline_with_prefs(same_txt, 1, true, 0);
        let mal = synthesize_sapi_offline_with_prefs(same_txt, 1, false, 0);
        if let (Ok((pf, srf, _, _)), Ok((pm, srm, _, _))) = (fem, mal) {
            assert_eq!(srf, 22050);
            assert_eq!(srm, 22050);
            assert!(pf.len() > 2000 && pm.len() > 2000);
            assert_ne!(pf, pm, "Expected distinct Female (Zira) vs Male (David) SAPI waveforms for identical text");
        }
    }

    #[test]
    fn test_bilingual_clauses_and_hindi_visemes() {
        assert!(contains_devanagari("नमस्ते दोस्त"));
        assert!(!contains_devanagari("Hello world!"));

        let deva_vis = word_to_visemes("नमस्ते");
        assert!(!deva_vis.is_empty());
        assert!(deva_vis.iter().any(|v| v.0 > 0.3));

        let mixed = split_bilingual_clauses("Hello दोस्त! आज मौसम बहुत अच्छा है।", "auto");
        assert!(mixed.len() >= 3);
        assert_eq!(mixed[0].1, "en");
        assert_eq!(mixed[1].1, "hi");
        assert_eq!(mixed.last().unwrap().1, "hi");

        let forced_hi = split_bilingual_clauses("Hello friend.", "hi");
        assert_eq!(forced_hi[0].1, "hi");
    }

    #[test]
    fn test_ola_pitch_shift_and_generation_cancel() {
        let sr = 24000u32;
        let samples: Vec<i16> = (0..4800)
            .map(|i| ((i as f32 * 2.0 * std::f32::consts::PI * 220.0 / sr as f32).sin() * 10000.0) as i16)
            .collect();
        let shifted = pitch_shift_ola(&samples, sr, 1.5, 1.05);
        assert_eq!(shifted.len(), samples.len());
        assert!(shifted.iter().any(|&s| s.abs() > 1000));

        let rt = tokio::runtime::Runtime::new().unwrap();
        let gen = Arc::new(AtomicU64::new(9));
        let res = rt.block_on(synthesize_speech_with_prefs(
            Path::new("."),
            "Should cancel",
            &[],
            "sapi",
            "",
            0,
            &VoiceStudioPrefs::default(),
            8,
            &gen,
        ));
        assert!(res.is_err());
    }
}
