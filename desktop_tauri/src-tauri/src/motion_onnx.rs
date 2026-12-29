use crate::bone_schema::{clamp_bone_deg, FIXED_BONE_IDS};
use crate::config::StudioPrefs;
use crate::emotion_director::{emotion_to_vaw, EmotionOverride};
use crate::protocol::{
    AffectState, CueEvent, ExpressionState, LipSyncState, PoseState, TuningState,
    FIXED_BONE_COUNT, MICRO_FACE_COUNT, MICRO_FACE_NAMES,
};
use crate::tts_engine::SpectralFrame;
use std::collections::{HashMap, VecDeque};
use std::path::{Path, PathBuf};

const SEQ_WINDOW: usize = 32;

struct DynamicOrtRuntime {
    _env: ort::environment::Environment,
    session: ort::session::Session,
    has_micro_16: bool,
}

/// Manages optional local ONNX CausalMotionNet (`ort` dynamic) + continuous 4-layer X/Y/Z affect composer.
#[allow(dead_code)]
pub struct MotionEngine {
    pub onnx_model_path: Option<PathBuf>,
    pub onnx_active: bool,
    ort_rt: Option<DynamicOrtRuntime>,
    feat_ring: VecDeque<[f32; 27]>,
    // Critically damped continuous affect state (eliminates frozen/stuck emotion states)
    valence: f32,
    arousal: f32,
    warmth: f32,
    intensity_s: f32,
    last_t_sec: f32,
    last_blink_sec: f32,
    next_blink_interval: f32,
    smooth_nod: f32,
    smooth_lean: f32,
    smooth_word_pulse: f32,
    smooth_energy: f32,
    gesture_phase: f32,
    phrase_turn: f32,
    smooth_phrase: f32,
    last_phrase_bump_sec: f32,
    prev_bone_deltas: [[f32; 3]; FIXED_BONE_COUNT],
    pub last_bone_deltas: [[f32; 3]; FIXED_BONE_COUNT],
    pub last_micro_face: [f32; MICRO_FACE_COUNT],
}

fn find_onnx_model(root_dir: &Path) -> Option<PathBuf> {
    for name in ["causal_motion_v2.onnx", "causal_motion_v1.onnx"] {
        let p = root_dir.join("models_ml").join(name);
        if p.exists() {
            return Some(p);
        }
    }
    None
}

fn find_onnx_dylib(root_dir: &Path) -> Option<PathBuf> {
    let mut cands = Vec::new();
    if let Ok(v) = std::env::var("ORT_DYLIB_PATH") {
        if !v.trim().is_empty() {
            cands.push(PathBuf::from(v.trim()));
        }
    }
    cands.push(root_dir.join("models_ml").join("onnxruntime.dll"));
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            cands.push(dir.join("onnxruntime.dll"));
        }
    }
    if let Some(parent) = root_dir.parent() {
        cands.push(
            parent
                .join("akira")
                .join(".venv")
                .join("Lib")
                .join("site-packages")
                .join("onnxruntime")
                .join("capi")
                .join("onnxruntime.dll"),
        );
    }
    cands.into_iter().find(|p| p.is_file())
}

fn try_init_ort(root_dir: &Path, model_path: &Path) -> Option<DynamicOrtRuntime> {
    let dylib = find_onnx_dylib(root_dir)?;
    let env = ort::init_from(dylib.to_string_lossy().as_ref()).ok()?.build().ok()?;
    let session = ort::session::Session::builder(&env)
        .ok()?
        .with_intra_threads(2)
        .ok()?
        .commit_from_file(model_path)
        .ok()?;
    let has_micro_16 = session.outputs().iter().any(|o| o.name() == "face_affect");
    Some(DynamicOrtRuntime { _env: env, session, has_micro_16 })
}

impl MotionEngine {
    pub fn discover(root_dir: &Path) -> Self {
        let onnx_model_path = find_onnx_model(root_dir);
        let ort_rt = onnx_model_path
            .as_ref()
            .and_then(|mp| try_init_ort(root_dir, mp));
        let onnx_active = ort_rt.is_some();
        if let Some(ref p) = onnx_model_path {
            println!("[AURA ML] ONNX model detected: {} (active={})", p.display(), onnx_active);
        }
        Self {
            onnx_model_path,
            onnx_active,
            ort_rt,
            feat_ring: VecDeque::with_capacity(SEQ_WINDOW),
            valence: 0.12,
            arousal: 0.28,
            warmth: 0.48,
            intensity_s: 0.35,
            last_t_sec: 0.0,
            last_blink_sec: 0.0,
            next_blink_interval: 3.4,
            smooth_nod: 0.0,
            smooth_lean: 0.0,
            smooth_word_pulse: 0.0,
            smooth_energy: 0.0,
            gesture_phase: 0.0,
            phrase_turn: 0.0,
            smooth_phrase: 0.0,
            last_phrase_bump_sec: -2.0,
            prev_bone_deltas: [[0.0; 3]; FIXED_BONE_COUNT],
            last_bone_deltas: [[0.0; 3]; FIXED_BONE_COUNT],
            last_micro_face: [0.0; MICRO_FACE_COUNT],
        }
    }

    fn push_and_infer_onnx(
        &mut self,
        speaking: bool,
        spec: &SpectralFrame,
        style_id: i64,
    ) -> Option<([[f32; 3]; FIXED_BONE_COUNT], [f32; MICRO_FACE_COUNT])> {
        let mut feat = [0.0f32; 27];
        feat[0] = spec.amp;
        feat[1] = spec.f0_norm;
        feat[2] = spec.flux;
        feat[3] = spec.d_rms;
        feat[4..24].copy_from_slice(&spec.bands20);
        feat[24] = if speaking { 1.0 } else { 0.0 };
        feat[25] = self.valence;
        feat[26] = self.arousal;

        if self.feat_ring.len() >= SEQ_WINDOW {
            self.feat_ring.pop_front();
        }
        self.feat_ring.push_back(feat);

        let rt = self.ort_rt.as_mut()?;
        let mut flat = Vec::with_capacity(SEQ_WINDOW * 27);
        let pad = SEQ_WINDOW.saturating_sub(self.feat_ring.len());
        for _ in 0..pad {
            flat.extend_from_slice(&feat);
        }
        for row in &self.feat_ring {
            flat.extend_from_slice(row);
        }

        let in_audio = ort::value::Tensor::<f32>::from_array(([1usize, SEQ_WINDOW, 27], flat)).ok()?;
        let in_style = ort::value::Tensor::<i64>::from_array(([1usize], vec![style_id])).ok()?;
        let outputs = rt
            .session
            .run(ort::inputs!["audio_feats" => in_audio, "style_id" => in_style])
            .ok()?;

        let mut out_bones = [[0.0f32; 3]; FIXED_BONE_COUNT];
        if let Some(bones_val) = outputs.get("bones_deg") {
            if let Ok((_shape, data)) = bones_val.try_extract_tensor::<f32>() {
                let last_off = (SEQ_WINDOW - 1) * FIXED_BONE_COUNT * 3;
                if data.len() >= last_off + FIXED_BONE_COUNT * 3 {
                    for b in 0..FIXED_BONE_COUNT {
                        let base = last_off + b * 3;
                        out_bones[b] = [data[base], data[base + 1], data[base + 2]];
                    }
                }
            }
        }

        let mut out_micro = [0.0f32; MICRO_FACE_COUNT];
        let micro_key = if rt.has_micro_16 { "face_affect" } else { "micro_ctrl" };
        if let Some(mf_val) = outputs.get(micro_key) {
            if let Ok((shape, data)) = mf_val.try_extract_tensor::<f32>() {
                let ch = (*shape.last().unwrap_or(&3) as usize).min(MICRO_FACE_COUNT);
                let last_off = (SEQ_WINDOW - 1) * (*shape.last().unwrap_or(&3) as usize);
                if data.len() >= last_off + ch {
                    for c in 0..ch {
                        out_micro[c] = data[last_off + c];
                    }
                }
            }
        }
        Some((out_bones, out_micro))
    }

    pub fn build_expression_and_pose(
        &mut self,
        t_sec: f32,
        app_state: &str,
        speaking: bool,
        lip: &LipSyncState,
        spectral: &SpectralFrame,
        cue: Option<&CueEvent>,
        prefs: &StudioPrefs,
        override_em: Option<&EmotionOverride>,
    ) -> (ExpressionState, PoseState, AffectState, TuningState) {
        let dt = (t_sec - self.last_t_sec).clamp(0.008, 0.12);
        self.last_t_sec = t_sec;

        let natural = prefs.natural_mode;
        let motion_str = prefs.motion_strength.clamp(0.0, 1.5) * if natural { 0.92 } else { 1.15 };

        // Determine continuous affect targets (never stays frozen on old emotion)
        let (emotion_lbl, target_inten, target_v, target_a, target_w, cute_bias, style_id) =
            if let Some(ov) = override_em.filter(|o| o.active) {
                (
                    ov.emotion.clone(),
                    ov.intensity.clamp(0.1, 1.0),
                    ov.valence.clamp(-1.0, 1.0),
                    ov.arousal.clamp(0.0, 1.0),
                    ov.warmth.clamp(0.0, 1.0),
                    ov.cute_bias.clamp(0.0, 1.0),
                    ov.style_id,
                )
            } else if speaking {
                let em = cue.map(|c| c.emotion.as_str()).unwrap_or("neutral");
                let inten = cue.map(|c| c.intensity).unwrap_or(0.45);
                let (v, a, w) = emotion_to_vaw(em, inten);
                // Pitch + RMS elevate arousal organically word-by-word
                let dyn_a = (a + spectral.flux * 0.18 + spectral.f0_norm * 0.10).clamp(0.1, 1.0);
                (em.to_string(), inten, v, dyn_a, w, prefs.cute_bias, 1)
            } else if app_state == "listening" {
                ("fun".to_string(), 0.42, 0.35, 0.48, 0.72, prefs.cute_bias, 1)
            } else if app_state == "thinking" {
                ("neutral".to_string(), 0.45, 0.05, 0.38, 0.45, prefs.cute_bias, 3)
            } else {
                // Relaxed warm idle breathing baseline
                ("neutral".to_string(), 0.26, 0.12, 0.24, 0.50, prefs.cute_bias, 0)
            };

        // Smooth continuous affect transitions cleanly (prevents state-change snap)
        let smooth_alpha = 1.0 - (-dt * if speaking { 3.8 } else { 2.4 }).exp();
        self.valence += (target_v - self.valence) * smooth_alpha;
        self.arousal += (target_a - self.arousal) * smooth_alpha;
        self.warmth += (target_w - self.warmth) * smooth_alpha;
        self.intensity_s += (target_inten - self.intensity_s) * smooth_alpha;

        // Natural non-periodic blink pulse + occasional double blink
        let since_blink = t_sec - self.last_blink_sec;
        let mut blink = 0.0f32;
        if since_blink >= self.next_blink_interval {
            let phase = since_blink - self.next_blink_interval;
            if phase < 0.14 {
                blink = ((phase / 0.14) * std::f32::consts::PI).sin().clamp(0.0, 1.0);
            } else {
                self.last_blink_sec = t_sec;
                let hash = ((t_sec * 17.3).sin().abs() * 100.0) % 10.0;
                self.next_blink_interval = if hash < 2.2 { 0.28 } else { 2.6 + hash * 0.25 };
            }
        }

        // Organic micro-saccade gaze
        let gaze_scale = if speaking || app_state == "listening" { 0.42 } else { 0.85 };
        let mut gaze_x = ((t_sec * 0.47).sin() * 0.055 + (t_sec * 0.19).cos() * 0.03) * gaze_scale;
        let mut gaze_y = ((t_sec * 0.33).cos() * 0.035) * gaze_scale;

        let raw_action = if speaking {
            cue.map(|c| c.action.clone()).unwrap_or_else(|| "talk_active".to_string())
        } else if app_state == "listening" {
            "lean_in".to_string()
        } else if app_state == "thinking" {
            "think".to_string()
        } else if app_state == "focused" || app_state == "working" {
            "focused".to_string()
        } else {
            "idle".to_string()
        };
        let sit_key = if speaking { raw_action.as_str() } else if app_state == "listening" { "listening" } else if app_state == "thinking" { "thinking" } else if app_state == "focused" || app_state == "working" { "focused" } else { "idle" };
        let action = prefs
            .situation_animations
            .get(sit_key)
            .filter(|v| !v.trim().is_empty())
            .cloned()
            .unwrap_or(raw_action);

        // Soft speech energy envelope & slewed word-turn oscillator (ZERO step jumps!)
        let pulse_target = if speaking {
            if spectral.word_onset { 0.85 } else { (lip.amp * 0.45 + spectral.flux * 0.65).clamp(0.0, 1.0) }
        } else {
            0.0
        };
        let p_alpha = 1.0 - (-dt * 5.2).exp();
        self.smooth_word_pulse += (pulse_target - self.smooth_word_pulse) * p_alpha;

        let raw_energy = if speaking { (lip.amp * 0.68 + spectral.flux * 0.48).clamp(0.0, 1.2) } else { 0.0 };
        let e_alpha = 1.0 - (-dt * 4.2).exp();
        self.smooth_energy += (raw_energy - self.smooth_energy) * e_alpha;

        let target_nod = if speaking {
            (self.smooth_energy * 3.8 + self.smooth_word_pulse * 2.0).clamp(0.0, 5.2)
        } else {
            0.0
        };
        let n_alpha = 1.0 - (-dt * 4.6).exp();
        self.smooth_nod += (target_nod - self.smooth_nod) * n_alpha;

        let target_lean = if app_state == "listening" {
            -2.4
        } else if speaking {
            -1.2 - self.arousal * 1.4 + self.valence.min(0.0).abs() * 1.8
        } else {
            0.0
        };
        let l_alpha = 1.0 - (-dt * 3.0).exp();
        self.smooth_lean += (target_lean - self.smooth_lean) * l_alpha;

        // Optional local ONNX neural delta
        let onnx_res = self.push_and_infer_onnx(speaking, spectral, style_id);
        let mut bone_deltas = [[0.0f32; 3]; FIXED_BONE_COUNT];
        let mut micro_face = [0.0f32; MICRO_FACE_COUNT];

        if let Some((obones, omicro)) = onnx_res {
            for b in 0..FIXED_BONE_COUNT {
                bone_deltas[b] = obones[b];
            }
            micro_face = omicro;
        }

        // Smooth gesture clock + cooldown-gated slewed phrase turn (eliminates word-onset jerks!)
        let energy = self.smooth_energy;
        if speaking {
            self.gesture_phase += dt * (1.75 + energy * 1.65 + self.arousal * 0.85);
            if spectral.word_onset && (t_sec - self.last_phrase_bump_sec) > 0.95 {
                self.phrase_turn += 1.0;
                self.last_phrase_bump_sec = t_sec;
            }
        } else {
            self.gesture_phase += dt * 0.55;
        }
        let ph_alpha = 1.0 - (-dt * 2.2).exp();
        self.smooth_phrase += (self.phrase_turn - self.smooth_phrase) * ph_alpha;

        // Layer continuous 22-bone X/Y/Z choreography with natural follow-through lag across segments
        let breath = (t_sec * (1.35 + self.arousal * 0.35)).sin();
        let gp = self.gesture_phase;
        let gp_slow = gp * 0.42;
        let gp_arm = gp - 0.16;
        let gp_fore = gp - 0.34;
        let gp_hand = gp - 0.50;
        let gp_head = gp - 0.12;
        let sway = (t_sec * (0.65 + self.arousal * 0.18) + (gp_slow * 0.55).sin() * 0.35).sin();
        let cute = cute_bias.clamp(0.0, 1.0);
        let em_scale = motion_str * (0.50 + 0.45 * self.arousal + 0.22 * cute);

        let sp_env = if speaking { (0.42 + energy * 0.62).clamp(0.35, 1.10) } else { 0.18 };
        let open_chest = -self.valence * 3.2 + (1.0 - self.arousal) * 0.8;
        let tilt_cute_z = (self.warmth * 4.2 + cute * 2.8) * (t_sec * 0.52 + gp_slow * 0.45).sin()
            + if emotion_lbl == "shy" { 6.5 } else if emotion_lbl == "fun" { 3.2 } else { 0.0 };

        let add_bone = |deltas: &mut [[f32; 3]; FIXED_BONE_COUNT], idx: usize, xyz: [f32; 3]| {
            let cur = deltas[idx];
            let summed = [
                cur[0] + xyz[0] * em_scale,
                cur[1] + xyz[1] * em_scale,
                cur[2] + xyz[2] * em_scale,
            ];
            deltas[idx] = clamp_bone_deg(FIXED_BONE_IDS[idx], summed);
        };

        // 0: hips, 1: spine, 2: chest, 3: upperChest, 4: neck, 5: head (-X dips forward/down cleanly)
        let hip_shift = (gp_slow * 0.80).sin() * (2.2 + if speaking { 1.6 } else { 0.6 });
        let torso_turn = (gp_slow * 0.60).sin() * (1.8 + if speaking { 3.0 } else { 0.7 });
        add_bone(&mut bone_deltas, 0, [-breath * 0.5, torso_turn * 0.55, hip_shift]);
        add_bone(&mut bone_deltas, 1, [-breath * 0.8 + self.smooth_lean * 0.40 - open_chest * 0.35, torso_turn * 0.7, sway * 1.4 - hip_shift * 0.35]);
        add_bone(&mut bone_deltas, 2, [-breath * 1.2 + self.smooth_lean * 0.50 - open_chest * 0.40 - gp_arm.sin().max(0.0) * sp_env * 1.2, torso_turn * 0.55, -hip_shift * 0.28]);
        add_bone(&mut bone_deltas, 3, [-breath * 0.9 - open_chest * 0.25, sway * 1.3, 0.0]);

        let mut hx = -self.smooth_nod - (gp_head * 0.95).sin() * sp_env * 2.2 + self.valence * 1.6;
        let mut hy = torso_turn * 1.05 + (t_sec * 0.48).cos() * 2.8;
        let mut hz = tilt_cute_z + sway * 1.8;

        match action.as_str() {
            "nod" => hx -= (t_sec * 3.8).sin().max(0.0) * 6.5,
            "shake_head" => hy += (t_sec * 4.2).sin() * 9.5,
            "tilt_curious" => {
                hz += 6.5;
                hx += 2.0;
            }
            "think" => {
                hx += 3.2;
                hy += 5.0;
                hz -= 4.0;
            }
            "bow" => {
                add_bone(&mut bone_deltas, 1, [-8.0, 0.0, 0.0]);
                hx -= 6.0;
            }
            _ => {}
        }
        add_bone(&mut bone_deltas, 4, [hx * 0.40, hy * 0.38, hz * 0.38]);
        add_bone(&mut bone_deltas, 5, [hx, hy, hz]);

        // Arms, Forearms & Wrists (6..13) — grounded, tucked elbows & follow-through lag (no airplane flare)
        let (l_arm_scale, r_arm_scale) = match action.as_str() {
            "wave" | "point" | "think" | "present" | "peace_pose" => (0.65f32, 0.16f32),
            "celebrate" | "shrug" | "shy_pose" | "surprised_pose" | "focused" => (0.20f32, 0.20f32),
            "hands_hips" | "arms_crossed" | "hands_behind" | "t_pose" => (0.06f32, 0.06f32),
            _ => (0.68f32, 0.68f32),
        };
        let sh_lift = self.arousal * 3.2 + if emotion_lbl == "surprised" { 5.5 } else if emotion_lbl == "sorrow" { -3.0 } else { 0.0 };
        let beat_l = gp_arm.sin();
        let beat_r = (gp_arm + 1.45).sin();
        let fore_l = gp_fore.sin();
        let fore_r = (gp_fore + 1.45).sin();
        let hand_l = gp_hand.sin();
        let hand_r = (gp_hand + 1.45).sin();
        let asym = (self.smooth_phrase * 0.65).sin();

        let arm_drive = if speaking { (0.55 + energy * 0.85).clamp(0.40, 1.25) } else { 0.12 };
        let arm_amp_l = 6.8 * arm_drive * l_arm_scale;
        let arm_amp_r = 6.8 * arm_drive * r_arm_scale;
        let pos_l = 0.5 + 0.5 * beat_l;
        let pos_r = 0.5 + 0.5 * beat_r;
        let fpos_l = 0.5 + 0.5 * fore_l;
        let fpos_r = 0.5 + 0.5 * fore_r;

        // Left UpperArm (+X forward, -Y/Z tuck) & LowerArm (-Y/-Z inward/upward)
        add_bone(&mut bone_deltas, 6, [0.0, breath * 1.1, -sh_lift * l_arm_scale]);
        add_bone(&mut bone_deltas, 7, [
            arm_amp_l * (0.45 + 0.65 * pos_l) + breath * 1.0,
            -torso_turn * 0.65 - asym * 2.5 * l_arm_scale,
            breath * 1.1 - arm_amp_l * 0.16 * pos_l,
        ]);
        add_bone(&mut bone_deltas, 8, [
            arm_amp_l * (0.20 + 0.28 * fpos_l),
            -arm_amp_l * (0.55 + 0.70 * fpos_l),
            -arm_amp_l * (0.45 + 0.65 * fpos_l),
        ]);
        add_bone(&mut bone_deltas, 9, [
            -hand_l * arm_amp_l * 0.45,
            -sway * 3.5 * l_arm_scale,
            hand_l * arm_amp_l * 0.45,
        ]);

        // Right UpperArm (+X forward, +Y/Z tuck) & LowerArm (+Y/+Z inward/upward)
        add_bone(&mut bone_deltas, 10, [0.0, -breath * 1.1, sh_lift * r_arm_scale]);
        add_bone(&mut bone_deltas, 11, [
            arm_amp_r * (0.45 + 0.70 * pos_r) + breath * 1.0,
            torso_turn * 0.65 + asym * 2.5 * r_arm_scale,
            -breath * 1.1 + arm_amp_r * 0.16 * pos_r,
        ]);
        add_bone(&mut bone_deltas, 12, [
            arm_amp_r * (0.20 + 0.28 * fpos_r),
            arm_amp_r * (0.55 + 0.70 * fpos_r),
            arm_amp_r * (0.48 + 0.68 * fpos_r),
        ]);
        add_bone(&mut bone_deltas, 13, [
            -hand_r * arm_amp_r * 0.45,
            sway * 3.5 * r_arm_scale,
            -hand_r * arm_amp_r * 0.45,
        ]);

        // Subtle live follow-through accents for explicit cues (never overriding curated poses)
        if action == "wave" {
            add_bone(&mut bone_deltas, 13, [0.0, 0.0, (t_sec * 4.6).sin() * 5.5]);
        } else if action == "celebrate" {
            add_bone(&mut bone_deltas, 6, [0.0, 0.0, -3.5]);
            add_bone(&mut bone_deltas, 10, [0.0, 0.0, 3.5]);
            add_bone(&mut bone_deltas, 7, [-3.0, 0.0, beat_l * 4.5]);
            add_bone(&mut bone_deltas, 11, [-3.0, 0.0, beat_r * 4.5]);
        } else if action == "present" || action == "point" {
            add_bone(&mut bone_deltas, 13, [-2.5, 0.0, (t_sec * 3.2).sin() * 4.0]);
        }

        // Grounded weight transfer across legs (14..21) matching hip sway
        let hip_z = bone_deltas[0][2];
        let knee_bounce = (gp_slow.sin().abs() * if speaking { 4.2 } else { 1.0 }) + breath.max(0.0) * 1.4;
        add_bone(&mut bone_deltas, 14, [-knee_bounce * 0.5, sway * 1.5, -hip_z * 0.72]);
        add_bone(&mut bone_deltas, 15, [knee_bounce, 0.0, 0.0]);
        add_bone(&mut bone_deltas, 16, [-knee_bounce * 0.5, 0.0, hip_z * 0.45]);
        add_bone(&mut bone_deltas, 17, [0.0, 0.0, 0.0]);
        add_bone(&mut bone_deltas, 18, [-knee_bounce * 0.5, sway * 1.5, -hip_z * 0.72]);
        add_bone(&mut bone_deltas, 19, [knee_bounce, 0.0, 0.0]);
        add_bone(&mut bone_deltas, 20, [-knee_bounce * 0.5, 0.0, hip_z * 0.45]);
        add_bone(&mut bone_deltas, 21, [0.0, 0.0, 0.0]);

        // Micro-face ARKit 16 continuous curves driven by pitch/onset + affect (keeps brows & cheeks alive!)
        let brow_lift = (spectral.f0_norm * 0.42 + self.smooth_word_pulse * 0.25 + (self.arousal - 0.3).max(0.0) * 0.35).clamp(0.0, 0.85);
        let warm_smile = (self.valence.max(0.0) * 0.55 + cute * 0.15).clamp(0.0, 0.75);
        let cheek_squint = (warm_smile * 0.65).clamp(0.0, 0.60);
        let sad_brow = ((-self.valence).max(0.0) * 0.45).clamp(0.0, 0.75);
        let angry_sneer = if emotion_lbl == "angry" { 0.38 } else { 0.0 };

        micro_face[0] = (micro_face[0] + brow_lift * 0.5 + sad_brow * 0.6).clamp(0.0, 1.0); // browInnerUp
        micro_face[1] = (micro_face[1] + brow_lift).clamp(0.0, 1.0); // browOuterUpLeft
        micro_face[2] = (micro_face[2] + brow_lift).clamp(0.0, 1.0); // browOuterUpRight
        micro_face[3] = (micro_face[3] + cheek_squint).clamp(0.0, 1.0);
        micro_face[4] = (micro_face[4] + cheek_squint).clamp(0.0, 1.0);
        micro_face[5] = (micro_face[5] + cheek_squint * 0.65).clamp(0.0, 1.0);
        micro_face[6] = (micro_face[6] + cheek_squint * 0.65).clamp(0.0, 1.0);
        micro_face[7] = if emotion_lbl == "surprised" { 0.55 } else { 0.0 };
        micro_face[8] = micro_face[7];
        micro_face[9] = warm_smile;
        micro_face[10] = angry_sneer;
        micro_face[11] = (lip.amp * 0.18).clamp(0.0, 0.4);

        if micro_face[13].abs() > 0.01 {
            gaze_x = (gaze_x + micro_face[14] * 0.05).clamp(-0.2, 0.2);
            gaze_y = (gaze_y + micro_face[15] * 0.05).clamp(-0.15, 0.15);
        }

        // Temporal velocity-capped low-pass filter on EVERY bone delta (zero jerk on state/cue changes)
        let b_alpha = 1.0 - (-dt * 7.0).exp();
        let max_step = 48.0 * dt;
        for b in 0..FIXED_BONE_COUNT {
            for ax in 0..3 {
                let prev = self.prev_bone_deltas[b][ax];
                let tgt = bone_deltas[b][ax];
                let step = ((tgt - prev) * b_alpha).clamp(-max_step, max_step);
                bone_deltas[b][ax] = prev + step;
            }
            bone_deltas[b] = clamp_bone_deg(FIXED_BONE_IDS[b], bone_deltas[b]);
            self.prev_bone_deltas[b] = bone_deltas[b];
        }

        let mut delta_map = HashMap::with_capacity(FIXED_BONE_COUNT);
        for (i, &bid) in FIXED_BONE_IDS.iter().enumerate() {
            delta_map.insert(bid.to_string(), bone_deltas[i]);
        }
        let mut arkit52 = HashMap::with_capacity(MICRO_FACE_COUNT);
        for (i, &nm) in MICRO_FACE_NAMES.iter().enumerate() {
            arkit52.insert(nm.to_string(), micro_face[i]);
        }

        self.last_bone_deltas = bone_deltas;
        self.last_micro_face = micro_face;

        let expr = ExpressionState {
            emotion: emotion_lbl,
            intensity: self.intensity_s,
            blink,
            gaze: [gaze_x, gaze_y],
            arkit52,
        };
        let pose = PoseState {
            anchor_mode: "talking_vrma".to_string(),
            bones_deg: HashMap::new(),
            delta_bones_deg: delta_map,
            action,
        };
        let affect = AffectState {
            valence: self.valence,
            arousal: self.arousal,
            warmth: self.warmth,
        };
        let tuning = TuningState {
            expression_strength: prefs.expression_strength,
            lip_sync_strength: prefs.lipsync_strength,
            jiggle_strength: prefs.jiggle_strength,
            motion_strength: motion_str,
            natural_mode: prefs.natural_mode,
            mic_level: 0.0,
        };
        (expr, pose, affect, tuning)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::bone_schema::{clamp_bone_deg, FIXED_BONE_IDS};
    use crate::protocol::pack_motion_binary_b64;

    #[test]
    fn test_motion_all_bones_clamped_and_continuous_decay() {
        let mut engine = MotionEngine::discover(Path::new("."));
        let prefs = StudioPrefs::default();
        let lip = LipSyncState { amp: 0.85, aa: 0.7, ..Default::default() };
        let spec = SpectralFrame { amp: 0.8, flux: 0.6, f0_norm: 0.65, word_onset: true, ..Default::default() };
        let cue = CueEvent {
            start_sec: 0.0,
            end_sec: 2.0,
            emotion: "joy".into(),
            action: "nod".into(),
            intensity: 0.78,
            text: "Hello!".into(),
        };

        // Speaking step drives valence/arousal up, clamps ALL 22 bones, AND moves arms/torso dynamically across time
        let mut last_expr = ExpressionState::default();
        let mut last_pose = PoseState::default();
        let mut last_affect = AffectState::default();
        let mut last_tune = TuningState::default();
        let mut r_arm_min = f32::INFINITY;
        let mut r_arm_max = f32::NEG_INFINITY;
        for step in 1..40 {
            let (ex, ps, af, tu) = engine.build_expression_and_pose(
                step as f32 * 0.04, "speaking", true, &lip, &spec, Some(&cue), &prefs, None,
            );
            let r_arm = ps.delta_bones_deg.get("rightUpperArm").map(|v| v[0]).unwrap_or(0.0);
            r_arm_min = r_arm_min.min(r_arm);
            r_arm_max = r_arm_max.max(r_arm);
            last_expr = ex;
            last_pose = ps;
            last_affect = af;
            last_tune = tu;
        }
        assert!((r_arm_max - r_arm_min) > 2.5, "Expected dynamic arm motion during speech, got delta={}", r_arm_max - r_arm_min);
        assert_eq!(last_pose.delta_bones_deg.len(), 22);
        for (idx, bid) in FIXED_BONE_IDS.iter().enumerate() {
            let raw = engine.last_bone_deltas[idx];
            assert_eq!(raw, clamp_bone_deg(bid, raw));
        }
        assert!(last_affect.valence > 0.35, "Expected joyful valence rise");

        // After speech ends, emotion decays smoothly instead of getting stuck!
        let peak_v = last_affect.valence;
        for step in 40..120 {
            let (_, _, af, _) = engine.build_expression_and_pose(
                step as f32 * 0.04, "idle", false, &LipSyncState::default(), &SpectralFrame::default(), None, &prefs, None,
            );
            last_affect = af;
        }
        assert!(last_affect.valence < peak_v - 0.15, "Emotion stayed stuck at {peak_v} -> {}", last_affect.valence);

        let frame = crate::protocol::MotionFrameV2 {
            v: 2,
            t_ms: 1,
            app_state: "speaking".into(),
            speaking: true,
            lip_sync: lip,
            expression: last_expr,
            affect: last_affect,
            pose: last_pose,
            tuning: last_tune,
        };
        let b64 = pack_motion_binary_b64(&frame, &engine.last_bone_deltas, &engine.last_micro_face, false, 1.0);
        assert!(b64.len() > 500 && b64.len() < 700);
    }
}
