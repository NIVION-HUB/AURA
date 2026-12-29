use crate::bone_schema::clamp_bone_deg;
use crate::config::StudioPrefs;
use crate::protocol::{CueEvent, ExpressionState, LipSyncState, PoseState, TuningState};
use crate::tts_engine::SpectralFrame;
use std::collections::HashMap;
use std::path::PathBuf;

/// Tracks optional local ONNX co-speech motion weights plus procedural prosody & blink composition.
#[allow(dead_code)]
pub struct MotionEngine {
    pub onnx_model_path: Option<PathBuf>,
    pub onnx_active: bool,
    last_blink_sec: f32,
    next_blink_interval: f32,
    smooth_nod: f32,
    smooth_lean: f32,
}

impl MotionEngine {
    pub fn discover(root_dir: &std::path::Path) -> Self {
        let cand = root_dir.join("models_ml").join("causal_motion_v1.onnx");
        let exists = cand.exists();
        Self {
            onnx_model_path: if exists { Some(cand) } else { None },
            onnx_active: false, // Enabled when ort dynamic session is loaded cleanly
            last_blink_sec: 0.0,
            next_blink_interval: 3.4,
            smooth_nod: 0.0,
            smooth_lean: 0.0,
        }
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
    ) -> (ExpressionState, PoseState, TuningState) {
        let natural = prefs.natural_mode;
        let motion_str = if natural { 0.85 } else { 0.45 };

        // Natural non-periodic blink pulse (with occasional double-blink cadence)
        let since_blink = t_sec - self.last_blink_sec;
        let mut blink = 0.0f32;
        if since_blink >= self.next_blink_interval {
            let phase = since_blink - self.next_blink_interval;
            if phase < 0.14 {
                blink = ((phase / 0.14) * std::f32::consts::PI).sin().clamp(0.0, 1.0);
            } else {
                self.last_blink_sec = t_sec;
                let hash = ((t_sec * 17.3).sin().abs() * 100.0) % 10.0;
                self.next_blink_interval = if hash < 2.2 { 0.28 } else { 2.8 + hash * 0.26 };
            }
        }

        // Subtle organic gaze drift (0.04 rad range), steadier while speaking/listening
        let gaze_scale = if speaking || app_state == "listening" { 0.35 } else { 0.85 };
        let gaze_x = ((t_sec * 0.47).sin() * 0.055 + (t_sec * 0.19).cos() * 0.03) * gaze_scale;
        let gaze_y = ((t_sec * 0.33).cos() * 0.035) * gaze_scale;

        let emotion = cue
            .map(|c| c.emotion.clone())
            .unwrap_or_else(|| "neutral".to_string());
        let intensity = cue.map(|c| c.intensity).unwrap_or(0.35);
        let action = if speaking {
            cue.map(|c| c.action.clone()).unwrap_or_else(|| "talk_active".to_string())
        } else if app_state == "listening" {
            "lean_in".to_string()
        } else if app_state == "thinking" {
            "think".to_string()
        } else {
            "idle".to_string()
        };

        // Acoustic-driven head/neck/chest prosody deltas (always clamped cleanly inside anatomical bounds)
        let target_nod = if speaking {
            lip.amp * 4.5 + spectral.flux * 3.8
        } else {
            0.0
        };
        self.smooth_nod = self.smooth_nod * 0.80 + target_nod * 0.20;

        let target_lean = if app_state == "listening" {
            -4.5
        } else if speaking {
            -2.0 - lip.amp * 1.8
        } else {
            0.0
        };
        self.smooth_lean = self.smooth_lean * 0.90 + target_lean * 0.10;

        let breath = (t_sec * 1.45).sin();
        let sway = (t_sec * 0.68).sin();

        let mut delta = HashMap::new();
        let mut insert_clamped = |bone: &str, xyz: [f32; 3]| {
            delta.insert(bone.to_string(), clamp_bone_deg(bone, xyz));
        };

        insert_clamped("spine", [breath * 0.8 * motion_str + self.smooth_lean * 0.35, sway * 1.1 * motion_str, sway * 0.6 * motion_str]);
        insert_clamped("chest", [breath * 1.4 * motion_str + self.smooth_lean * 0.45, sway * 0.8 * motion_str, 0.0]);
        insert_clamped("upperChest", [breath * 1.1 * motion_str, sway * 0.7 * motion_str, 0.0]);

        let mut head_x = self.smooth_nod * 0.65 * motion_str + (t_sec * 0.95).sin() * 1.1 * motion_str;
        let mut head_y = sway * 2.4 * motion_str;
        let mut head_z = (t_sec * 0.52).sin() * 1.6 * motion_str;

        match action.as_str() {
            "nod" => {
                head_x += ((t_sec * 4.2).sin().max(0.0)) * 6.5 * motion_str;
            }
            "shake_head" => {
                head_y += (t_sec * 4.8).sin() * 11.0 * motion_str;
            }
            "tilt_curious" => {
                head_z += 7.5 * motion_str;
                head_x -= 2.0 * motion_str;
            }
            "think" => {
                head_x -= 4.5 * motion_str;
                head_y += 6.0 * motion_str;
                head_z -= 4.0 * motion_str;
            }
            "bow" => {
                insert_clamped("spine", [11.0 * motion_str, 0.0, 0.0]);
                head_x += 7.0 * motion_str;
            }
            "wave" => {
                insert_clamped("rightUpperArm", [-14.0, 12.0, -35.0 + (t_sec * 4.5).sin() * 12.0]);
                insert_clamped("rightLowerArm", [0.0, 0.0, 72.0 + (t_sec * 4.5).cos() * 14.0]);
            }
            "celebrate" => {
                head_x -= 3.5 * motion_str;
                insert_clamped("leftUpperArm", [-18.0, 0.0, 26.0]);
                insert_clamped("rightUpperArm", [-18.0, 0.0, -26.0]);
            }
            "shrug" => {
                insert_clamped("leftShoulder", [0.0, 0.0, 9.0 * motion_str]);
                insert_clamped("rightShoulder", [0.0, 0.0, -9.0 * motion_str]);
                head_z += 4.5 * motion_str;
            }
            _ => {}
        }

        insert_clamped("neck", [head_x * 0.35, head_y * 0.35, head_z * 0.35]);
        insert_clamped("head", [head_x, head_y, head_z]);

        let expr = ExpressionState {
            emotion,
            intensity,
            blink,
            gaze: [gaze_x, gaze_y],
            arkit52: HashMap::new(),
        };
        let pose = PoseState {
            anchor_mode: "talking_vrma".to_string(),
            bones_deg: HashMap::new(),
            delta_bones_deg: delta,
            action,
        };
        let tuning = TuningState {
            expression_strength: prefs.expression_strength,
            lip_sync_strength: prefs.lipsync_strength,
            jiggle_strength: prefs.jiggle_strength,
            motion_strength: motion_str,
            natural_mode: prefs.natural_mode,
            mic_level: 0.0,
        };
        (expr, pose, tuning)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::Path;

    #[test]
    fn test_motion_clamping_and_prosody() {
        let mut engine = MotionEngine::discover(Path::new("."));
        let prefs = StudioPrefs::default();
        let lip = LipSyncState { amp: 0.85, aa: 0.7, ..Default::default() };
        let spec = SpectralFrame { amp: 0.8, flux: 0.6, ..Default::default() };
        let cue = CueEvent {
            start_sec: 0.0,
            end_sec: 2.0,
            emotion: "joy".into(),
            action: "nod".into(),
            intensity: 0.65,
            text: "Hello!".into(),
        };
        let (expr, pose, tuning) = engine.build_expression_and_pose(1.2, "speaking", true, &lip, &spec, Some(&cue), &prefs);
        assert_eq!(expr.emotion, "joy");
        assert_eq!(pose.action, "nod");
        assert!(pose.delta_bones_deg.contains_key("head"));
        assert!((tuning.lip_sync_strength - prefs.lipsync_strength).abs() < 1e-4);
    }
}
