use base64::{engine::general_purpose::STANDARD as B64, Engine};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;

pub const FIXED_BONE_COUNT: usize = 22;
pub const MICRO_FACE_COUNT: usize = 16;

pub const MICRO_FACE_NAMES: [&str; MICRO_FACE_COUNT] = [
    "browInnerUp",
    "browOuterUpLeft",
    "browOuterUpRight",
    "cheekSquintLeft",
    "cheekSquintRight",
    "eyeSquintLeft",
    "eyeSquintRight",
    "eyeWideLeft",
    "eyeWideRight",
    "mouthSmileDelta",
    "noseSneerLeft",
    "jawForward",
    "mouthPressLeft",
    "cheekPuff",
    "eyeLookInLeft",
    "eyeLookOutLeft",
];

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct LipSyncState {
    pub amp: f32,
    pub aa: f32,
    pub ih: f32,
    pub ou: f32,
    pub ee: f32,
    pub oh: f32,
    pub word: String,
    pub phoneme: String,
    pub cue_text: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AffectState {
    pub valence: f32,
    pub arousal: f32,
    pub warmth: f32,
}

impl Default for AffectState {
    fn default() -> Self {
        Self {
            valence: 0.12,
            arousal: 0.28,
            warmth: 0.45,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExpressionState {
    pub emotion: String,
    pub intensity: f32,
    pub blink: f32,
    pub gaze: [f32; 2],
    pub arkit52: HashMap<String, f32>,
}

impl Default for ExpressionState {
    fn default() -> Self {
        Self {
            emotion: "neutral".to_string(),
            intensity: 0.35,
            blink: 0.0,
            gaze: [0.0, 0.0],
            arkit52: HashMap::new(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PoseState {
    pub anchor_mode: String,
    pub bones_deg: HashMap<String, [f32; 3]>,
    pub delta_bones_deg: HashMap<String, [f32; 3]>,
    pub action: String,
}

impl Default for PoseState {
    fn default() -> Self {
        Self {
            anchor_mode: "talking_vrma".to_string(),
            bones_deg: HashMap::new(),
            delta_bones_deg: HashMap::new(),
            action: "idle".to_string(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TuningState {
    pub expression_strength: f32,
    pub lip_sync_strength: f32,
    pub jiggle_strength: f32,
    pub motion_strength: f32,
    pub natural_mode: bool,
    pub mic_level: f32,
}

impl Default for TuningState {
    fn default() -> Self {
        Self {
            expression_strength: 0.55,
            lip_sync_strength: 0.62,
            jiggle_strength: 1.25,
            motion_strength: 0.85,
            natural_mode: true,
            mic_level: 0.0,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MotionFrameV2 {
    pub v: u32,
    pub t_ms: u64,
    pub app_state: String,
    pub speaking: bool,
    pub lip_sync: LipSyncState,
    pub expression: ExpressionState,
    pub affect: AffectState,
    pub pose: PoseState,
    pub tuning: TuningState,
}

impl Default for MotionFrameV2 {
    fn default() -> Self {
        Self {
            v: 2,
            t_ms: 0,
            app_state: "idle".to_string(),
            speaking: false,
            lip_sync: LipSyncState::default(),
            expression: ExpressionState::default(),
            affect: AffectState::default(),
            pose: PoseState::default(),
            tuning: TuningState::default(),
        }
    }
}

pub fn emotion_code(em: &str) -> f32 {
    match em {
        "neutral" => 0.0,
        "joy" => 1.0,
        "fun" => 2.0,
        "sorrow" => 3.0,
        "angry" => 4.0,
        "surprised" => 5.0,
        "shy" => 6.0,
        _ => 0.0,
    }
}

pub fn action_code(act: &str) -> f32 {
    match act {
        "idle" => 0.0,
        "talk_active" => 1.0,
        "wave" => 2.0,
        "nod" => 3.0,
        "shake_head" => 4.0,
        "think" => 5.0,
        "celebrate" => 6.0,
        "shrug" => 7.0,
        "bow" => 8.0,
        "lean_in" => 9.0,
        "tilt_curious" => 10.0,
        "sigh" => 11.0,
        "point" => 12.0,
        "present" => 13.0,
        "shy_pose" => 14.0,
        "focused" => 15.0,
        "surprised_pose" => 16.0,
        "hands_hips" => 17.0,
        "arms_crossed" => 18.0,
        "hands_behind" => 19.0,
        "peace_pose" => 20.0,
        _ => 1.0,
    }
}

pub fn app_state_code(st: &str) -> f32 {
    match st {
        "listening" => 1.0,
        "thinking" => 2.0,
        "speaking" => 3.0,
        _ => 0.0,
    }
}

/// Pack compact 110-float binary frame (`440` bytes -> base64) eliminating 30-60 Hz JSON GC allocations.
/// Layout:
///   [0]=2.0, [1]=appState, [2]=speaking,
///   [3..9]=[amp, aa, ih, ou, ee, oh],
///   [9..16]=[emotionCode, intensity, valence, arousal, warmth, blink, gazeX],
///   [16]=gazeY,
///   [17..23]=[exprStr, lipStr, jiggleStr, motionStr, naturalMode, micLevel],
///   [23]=onnxActive,
///   [24..90]=22*3 bone deltas (FIXED_BONE_IDS order),
///   [90..106]=16 micro-face ARKit channels,
///   [106..110]=reserved (word_onset, ...)
pub fn pack_motion_binary_b64(
    frame: &MotionFrameV2,
    bone_deltas: &[[f32; 3]; FIXED_BONE_COUNT],
    micro_face: &[f32; MICRO_FACE_COUNT],
    onnx_active: bool,
    word_onset: f32,
) -> String {
    let mut vals = [0.0f32; 110];
    vals[0] = 2.0;
    vals[1] = app_state_code(&frame.app_state);
    vals[2] = if frame.speaking { 1.0 } else { 0.0 };
    vals[3] = frame.lip_sync.amp;
    vals[4] = frame.lip_sync.aa;
    vals[5] = frame.lip_sync.ih;
    vals[6] = frame.lip_sync.ou;
    vals[7] = frame.lip_sync.ee;
    vals[8] = frame.lip_sync.oh;

    vals[9] = emotion_code(&frame.expression.emotion);
    vals[10] = frame.expression.intensity;
    vals[11] = frame.affect.valence;
    vals[12] = frame.affect.arousal;
    vals[13] = frame.affect.warmth;
    vals[14] = frame.expression.blink;
    vals[15] = frame.expression.gaze[0];
    vals[16] = frame.expression.gaze[1];

    vals[17] = frame.tuning.expression_strength;
    vals[18] = frame.tuning.lip_sync_strength;
    vals[19] = frame.tuning.jiggle_strength;
    vals[20] = frame.tuning.motion_strength;
    vals[21] = if frame.tuning.natural_mode { 1.0 } else { 0.0 };
    vals[22] = frame.tuning.mic_level;
    vals[23] = if onnx_active { 1.0 } else { 0.0 };

    for (b, xyz) in bone_deltas.iter().enumerate() {
        let off = 24 + b * 3;
        vals[off] = xyz[0];
        vals[off + 1] = xyz[1];
        vals[off + 2] = xyz[2];
    }
    for (i, &mf) in micro_face.iter().enumerate() {
        vals[90 + i] = mf;
    }
    vals[106] = word_onset;
    vals[107] = action_code(&frame.pose.action);

    let mut raw = [0u8; 440];
    for (i, v) in vals.iter().enumerate() {
        raw[i * 4..i * 4 + 4].copy_from_slice(&v.to_le_bytes());
    }
    B64.encode(raw)
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct WordSpan {
    pub start_ms: u64,
    pub end_ms: u64,
    pub word: String,
    #[serde(default)]
    pub stressed: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct VisemeSpan {
    pub start_ms: u64,
    pub end_ms: u64,
    pub viseme_id: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CueSegment {
    pub text: String,
    pub emotion: String,
    pub action: String,
    pub intensity: f32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CueEvent {
    pub start_sec: f32,
    pub end_sec: f32,
    pub emotion: String,
    pub action: String,
    pub intensity: f32,
    pub text: String,
}
