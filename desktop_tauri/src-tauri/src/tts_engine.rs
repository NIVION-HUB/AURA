use crate::audio_priority::{find_cpal_output, resample_pcm16};
use crate::emotion_director::{build_cue_timeline, sanitize_spoken_text};
use crate::protocol::{CueEvent, CueSegment, LipSyncState, WordSpan};
use cpal::traits::{DeviceTrait, StreamTrait};
use futures_util::{SinkExt, StreamExt};
use rustfft::{num_complex::Complex, FftPlanner};
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::io::Cursor;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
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
#[derive(Debug, Clone, Default)]
pub struct SpectralFrame {
    pub t_sec: f32,
    pub amp: f32,
    pub aa: f32,
    pub ih: f32,
    pub ou: f32,
    pub ee: f32,
    pub oh: f32,
    pub flux: f32,
    pub brightness: f32,
}

#[allow(dead_code)]
#[derive(Debug, Clone)]
pub struct SynthResult {
    pub pcm16: Vec<i16>,
    pub sample_rate: u32,
    pub duration_sec: f32,
    pub word_spans: Vec<WordSpan>,
    pub spectral: Vec<SpectralFrame>,
    pub cues: Vec<CueEvent>,
    pub backend_used: String,
    pub reply_text: String,
}

/// Phonetic rule mapper producing VRM 5-vowel blendshape weights (aa, ih, ou, ee, oh) + label.
pub fn word_to_visemes(word: &str) -> Vec<(f32, f32, f32, f32, f32, &'static str)> {
    let clean: String = word
        .chars()
        .filter(|c| c.is_ascii_alphabetic())
        .map(|c| c.to_ascii_lowercase())
        .collect();
    if clean.is_empty() {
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
            seq.push((0.02, 0.02, 0.04, 0.02, 0.02, "M/B/P"));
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

/// Extract 20 ms hop FFT band energies normalized cleanly for responsive mouth formants.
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

    let mut raw_rms: Vec<f32> = Vec::new();
    let mut raw_bands: Vec<(f32, f32, f32, f32, f32)> = Vec::new();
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

        let mut b_low = 0.0f32; // 160..540 Hz (O/U)
        let mut b_midl = 0.0f32; // 540..1150 Hz (A)
        let mut b_midh = 0.0f32; // 1150..2600 Hz (E/I)
        let mut b_high = 0.0f32; // 2600..5400 Hz (I/sibilant)
        let mut total_e = 1e-6f32;

        for (bin, c) in buf.iter().enumerate().take(fft_len / 2).skip(1) {
            let hz = bin as f32 * bin_hz;
            let mag = (c.re * c.re + c.im * c.im).sqrt();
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

        let flux = ((total_e - prev_energy).max(0.0) / total_e.max(0.01)).clamp(0.0, 1.0);
        prev_energy = total_e;
        raw_bands.push((b_low / total_e, b_midl / total_e, b_midh / total_e, b_high / total_e, flux));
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
    for (i, (&rms, &(r_low, r_midl, r_midh, r_high, flux))) in raw_rms.iter().zip(raw_bands.iter()).enumerate() {
        let amp = (rms / peak_ref).clamp(0.0, 1.0).powf(0.78);
        let aa = (r_midl * 2.1 + r_low * 0.35).clamp(0.0, 1.0) * amp;
        let oh = (r_low * 1.85 + r_midl * 0.25).clamp(0.0, 1.0) * amp;
        let ou = (r_low * 1.55).clamp(0.0, 1.0) * amp;
        let ee = (r_midh * 2.0 + r_high * 0.55).clamp(0.0, 1.0) * amp;
        let ih = (r_high * 1.9 + r_midh * 0.85).clamp(0.0, 1.0) * amp;
        let brightness = (r_midh + r_high).clamp(0.0, 1.0);
        frames.push(SpectralFrame {
            t_sec: i as f32 * step_sec,
            amp,
            aa,
            ih,
            ou,
            ee,
            oh,
            flux,
            brightness,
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
        out.push(WordSpan {
            start_ms: cursor_ms.round() as u64,
            end_ms: end_ms.round() as u64,
            word: (*w).to_string(),
        });
        cursor_ms = end_ms;
    }
    out
}

pub struct LipSyncEvaluator {
    word_spans: Vec<WordSpan>,
    spectral: Vec<SpectralFrame>,
    cues: Vec<CueEvent>,
    smooth: [f32; 6], // amp, aa, ih, ou, ee, oh
}

impl LipSyncEvaluator {
    pub fn from_synth(synth: &SynthResult) -> Self {
        Self {
            word_spans: synth.word_spans.clone(),
            spectral: synth.spectral.clone(),
            cues: synth.cues.clone(),
            smooth: [0.0; 6],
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
                    brightness: 0.45,
                }
            })
            .collect();
        Self {
            word_spans,
            spectral,
            cues,
            smooth: [0.0; 6],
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

        // Look ahead +30 ms on phonetic shapes for realistic pre-articulation
        let look_ms = ((elapsed_sec + 0.030).max(0.0) * 1000.0) as u64;
        let spec_idx = if self.spectral.is_empty() {
            0
        } else {
            ((elapsed_sec.max(0.0) / 0.020) as usize).min(self.spectral.len() - 1)
        };
        let sp = self.spectral.get(spec_idx).cloned().unwrap_or_default();

        let mut target = [sp.amp, sp.aa, sp.ih, sp.ou, sp.ee, sp.oh];
        let mut word_now = String::new();
        let mut ph_now = String::new();

        if let Some(ws) = self
            .word_spans
            .iter()
            .find(|w| look_ms >= w.start_ms && look_ms <= w.end_ms + 35)
        {
            word_now = ws.word.clone();
            let visemes = word_to_visemes(&ws.word);
            let span = (ws.end_ms.saturating_sub(ws.start_ms)).max(25) as f32;
            let frac = ((look_ms.saturating_sub(ws.start_ms)) as f32 / span).clamp(0.0, 0.999);
            let v_idx = ((frac * (visemes.len() as f32)) as usize).min(visemes.len() - 1);
            let (vaa, vih, vou, vee, voh, label) = visemes[v_idx];
            ph_now = label.to_string();

            // Drive viseme opening cleanly with envelope when available, keeping non-zero floor during word boundaries
            let env = if self.spectral.is_empty() { 0.72 } else { sp.amp.max(0.18) };
            let p_weight = 0.64f32;
            let s_weight = 0.36f32;
            target[0] = env;
            target[1] = vaa * env * p_weight + sp.aa * s_weight;
            target[2] = vih * env * p_weight + sp.ih * s_weight;
            target[3] = vou * env * p_weight + sp.ou * s_weight;
            target[4] = vee * env * p_weight + sp.ee * s_weight;
            target[5] = voh * env * p_weight + sp.oh * s_weight;
        }

        // Fast attack (0.55), slightly gentler release (0.34)
        for i in 0..6 {
            let alpha = if target[i] > self.smooth[i] { 0.58 } else { 0.34 };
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

async fn synthesize_edge_online(text: &str, voice: &str, rate: i32) -> Result<(Vec<i16>, u32, Vec<WordSpan>), String> {
    let gec = compute_edge_sec_ms_gec();
    let conn_id = Uuid::new_v4().simple().to_string();
    let url = format!(
        "wss://speech.platform.bing.com/consumer/speech/synthesize/readaloud/edge/v1?TrustedClientToken=6A5AA1D4EAFF4E9FB37E23D68491D6F4&Sec-MS-GEC={gec}&Sec-MS-GEC-Version=1-130.0.2849.68&ConnectionId={conn_id}"
    );
    let mut req = url.into_client_request().map_err(|e| format!("Edge URL invalid: {e}"))?;
    let hdr = req.headers_mut();
    hdr.insert("Pragma", "no-cache".parse().unwrap());
    hdr.insert("Cache-Control", "no-cache".parse().unwrap());
    hdr.insert("Origin", "chrome-extension://jdiccldimpdaibmpdkjnbmckianbfold".parse().unwrap());
    hdr.insert(
        "User-Agent",
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36 Edg/130.0.0.0"
            .parse()
            .unwrap(),
    );

    let (mut ws, _) = tokio::time::timeout(
        std::time::Duration::from_secs(8),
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
    let req_id = Uuid::new_v4().simple().to_string();
    let ssml = format!(
        "X-RequestId:{req_id}\r\nContent-Type:application/ssml+xml\r\nPath:ssml\r\n\r\n\
         <speak version='1.0' xmlns='http://www.w3.org/2001/10/synthesis' xml:lang='en-US'>\
         <voice name='{}'><prosody pitch='+0Hz' rate='{}'>{}</prosody></voice></speak>",
        escape_xml(voice),
        rate_str,
        escape_xml(text)
    );
    ws.send(WsMessage::Text(ssml.into()))
        .await
        .map_err(|e| format!("Edge SSML send failed: {e}"))?;

    let mut mp3_bytes = Vec::<u8>::new();
    let mut word_spans = Vec::<WordSpan>::new();

    let deadline = tokio::time::Instant::now() + std::time::Duration::from_secs(18);
    while tokio::time::Instant::now() < deadline {
        let next = tokio::time::timeout(std::time::Duration::from_secs(6), ws.next()).await;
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
    Ok((pcm16, sample_rate, word_spans))
}

#[cfg(windows)]
fn synthesize_sapi_offline_blocking(text: &str, rate: i32) -> Result<(Vec<i16>, u32, Vec<WordSpan>), String> {
    use windows::core::{Interface, GUID, HSTRING, PCWSTR};
    use windows::Win32::Foundation::HGLOBAL;
    use windows::Win32::Media::Audio::{WAVEFORMATEX, WAVE_FORMAT_PCM};
    use windows::Win32::Media::Speech::{
        ISpStream, ISpVoice, SpStream, SpVoice, SPF_DEFAULT,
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

        let unk = sp_stream
            .cast::<windows::core::IUnknown>()
            .map_err(|e| format!("Cast IUnknown failed: {e}"))?;
        voice
            .SetOutput(&unk, true)
            .map_err(|e| format!("ISpVoice::SetOutput failed: {e}"))?;
        let _ = voice.SetRate((rate * 2).clamp(-10, 10));

        let wide = HSTRING::from(text);
        voice
            .Speak(PCWSTR(wide.as_ptr()), SPF_DEFAULT.0 as u32, None)
            .map_err(|e| format!("ISpVoice::Speak failed: {e}"))?;
        let _ = voice.WaitUntilDone(25_000);
        let _ = voice.SetOutput(None, false);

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
        let dur_sec = pcm16.len() as f32 / sample_rate as f32;
        let spans = generate_proportional_word_spans(text, dur_sec);
        Ok((pcm16, sample_rate, spans))
    }
}

#[cfg(not(windows))]
fn synthesize_sapi_offline_blocking(_text: &str, _rate: i32) -> Result<(Vec<i16>, u32, Vec<WordSpan>), String> {
    Err("SAPI TTS is only available on Windows.".to_string())
}

pub async fn synthesize_speech(
    text: &str,
    segments: &[CueSegment],
    backend: &str,
    voice: &str,
    rate: i32,
) -> Result<SynthResult, String> {
    let clean = sanitize_spoken_text(text);
    if clean.is_empty() {
        return Err("Nothing to speak.".to_string());
    }

    let mut used = "sapi".to_string();
    let (pcm16, sample_rate, mut word_spans) = if backend.eq_ignore_ascii_case("edge") {
        match synthesize_edge_online(&clean, voice, rate).await {
            Ok(res) => {
                used = "edge".to_string();
                res
            }
            Err(err) => {
                eprintln!("[AURA TTS] Edge-TTS unavailable ({err}), switching offline to SAPI.");
                let clean_c = clean.clone();
                tokio::task::spawn_blocking(move || synthesize_sapi_offline_blocking(&clean_c, rate))
                    .await
                    .map_err(|e| format!("SAPI task panic: {e}"))??
            }
        }
    } else {
        let clean_c = clean.clone();
        tokio::task::spawn_blocking(move || synthesize_sapi_offline_blocking(&clean_c, rate))
            .await
            .map_err(|e| format!("SAPI task panic: {e}"))??
    };

    let duration_sec = (pcm16.len() as f32 / sample_rate.max(1) as f32).max(0.1);
    if word_spans.is_empty() {
        word_spans = generate_proportional_word_spans(&clean, duration_sec);
    }
    let spectral = compute_spectral_timeline(&pcm16, sample_rate);
    let cues = build_cue_timeline(&clean, duration_sec, segments);

    Ok(SynthResult {
        pcm16,
        sample_rate,
        duration_sec,
        word_spans,
        spectral,
        cues,
        backend_used: used,
        reply_text: clean,
    })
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

        let sr = 16000u32;
        let samples: Vec<i16> = (0..8000)
            .map(|i| ((i as f32 * 2.0 * std::f32::consts::PI * 440.0 / sr as f32).sin() * 12000.0) as i16)
            .collect();
        let spec = compute_spectral_timeline(&samples, sr);
        assert!(spec.len() >= 20);
        assert!(spec.iter().any(|f| f.amp > 0.4));

        let spans = generate_proportional_word_spans("Hello Akira", 1.2);
        assert_eq!(spans.len(), 2);
        assert!(spans[1].end_ms <= 1205);
    }
}
