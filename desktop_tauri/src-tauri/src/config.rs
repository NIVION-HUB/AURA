use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct StudioPrefs {
    pub expression_strength: f32,
    pub lipsync_strength: f32,
    pub natural_mode: bool,
    pub jiggle_strength: f32,
    #[serde(default = "default_motion_strength")]
    pub motion_strength: f32,
    #[serde(default = "default_cute_bias")]
    pub cute_bias: f32,
    #[serde(default = "default_max_tex_size")]
    pub max_tex_size: u32,
    #[serde(default = "default_blend_dur")]
    pub blend_duration_sec: f32,
    #[serde(default)]
    pub situation_animations: HashMap<String, String>,
    #[serde(default)]
    pub saved_custom_poses: HashMap<String, HashMap<String, [f32; 3]>>,
    #[serde(default)]
    pub theme_config: serde_json::Value,
}

fn default_motion_strength() -> f32 { 0.88 }
fn default_cute_bias() -> f32 { 0.55 }
fn default_max_tex_size() -> u32 { 1024 }
fn default_blend_dur() -> f32 { 0.42 }

impl Default for StudioPrefs {
    fn default() -> Self {
        Self {
            expression_strength: 0.55,
            lipsync_strength: 0.62,
            natural_mode: true,
            jiggle_strength: 1.25,
            motion_strength: 0.88,
            cute_bias: 0.55,
            max_tex_size: 1024,
            blend_duration_sec: 0.42,
            situation_animations: HashMap::new(),
            saved_custom_poses: HashMap::new(),
            theme_config: serde_json::Value::Null,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct RigCalibration {
    #[serde(default)]
    pub model_name: String,
    #[serde(default)]
    pub invert_axes: HashMap<String, [bool; 3]>,
    #[serde(default)]
    pub rest_offsets: HashMap<String, [f32; 3]>,
    #[serde(default)]
    pub bone_map: HashMap<String, String>,
    #[serde(default)]
    pub custom_morph_bindings: HashMap<String, serde_json::Value>,
    #[serde(default)]
    pub additive_pose: Option<HashMap<String, [f32; 3]>>,
}

#[derive(Debug, Clone, Serialize)]
pub struct ApiInfo {
    pub has_key: bool,
    pub masked_key: String,
    pub model: String,
}

#[derive(Debug, Clone)]
pub struct AuraConfig {
    pub root_dir: PathBuf,
    pub env_file: PathBuf,
    pub env_vars: HashMap<String, String>,
}

impl AuraConfig {
    pub fn discover() -> Self {
        let mut candidates: Vec<PathBuf> = Vec::new();
        if let Ok(cwd) = std::env::current_dir() {
            candidates.push(cwd.clone());
            if let Some(p) = cwd.parent() {
                candidates.push(p.to_path_buf());
                if let Some(gp) = p.parent() {
                    candidates.push(gp.to_path_buf());
                }
            }
        }
        if let Ok(exe) = std::env::current_exe() {
            let mut cur = exe.parent().map(Path::to_path_buf);
            for _ in 0..5 {
                if let Some(dir) = cur {
                    candidates.push(dir.clone());
                    cur = dir.parent().map(Path::to_path_buf);
                }
            }
        }

        let root_dir = candidates
            .into_iter()
            .find(|d| d.join("assets").exists() && (d.join(".env").exists() || d.join(".env.example").exists()))
            .unwrap_or_else(|| std::env::current_dir().unwrap_or_else(|_| PathBuf::from(".")));

        let env_file = root_dir.join(".env");
        let mut cfg = Self {
            root_dir,
            env_file,
            env_vars: HashMap::new(),
        };
        cfg.reload_env();
        cfg
    }

    pub fn reload_env(&mut self) {
        let mut map = HashMap::new();
        if let Ok(text) = fs::read_to_string(&self.env_file) {
            for line in text.lines() {
                let clean = line.trim();
                if clean.is_empty() || clean.starts_with('#') {
                    continue;
                }
                if let Some((k, v)) = clean.split_once('=') {
                    let key = k.trim().to_string();
                    let val = v.trim().trim_matches('"').trim_matches('\'').to_string();
                    map.insert(key, val);
                }
            }
        }
        self.env_vars = map;
    }

    pub fn get_str(&self, key: &str, default: &str) -> String {
        if let Some(v) = self.env_vars.get(key) {
            if !v.trim().is_empty() {
                return v.trim().to_string();
            }
        }
        if let Ok(v) = std::env::var(key) {
            if !v.trim().is_empty() {
                return v.trim().to_string();
            }
        }
        default.to_string()
    }

    pub fn api_key(&self) -> String {
        for name in ["GEMINI_API_KEY", "GOOGLE_API_KEY", "AKIRA_FACE_API_KEY"] {
            let v = self.get_str(name, "");
            if !v.is_empty() {
                return v;
            }
        }
        String::new()
    }

    pub fn api_info(&self) -> ApiInfo {
        let key = self.api_key();
        let masked = if key.is_empty() {
            String::new()
        } else if key.len() <= 8 {
            "*".repeat(key.len())
        } else {
            format!("{}...{}", &key[..4], &key[key.len() - 4..])
        };
        ApiInfo {
            has_key: !key.is_empty(),
            masked_key: masked,
            model: self.model_id(),
        }
    }

    pub fn model_id(&self) -> String {
        self.get_str("GEMINI_MODEL", "gemini-3.5-flash-lite")
    }

    pub fn edge_tts_voice(&self) -> String {
        self.get_str("EDGE_TTS_VOICE", "en-US-AriaNeural")
    }

    pub fn default_tts_backend(&self) -> String {
        let b = self.get_str("TTS_BACKEND", "sapi").to_lowercase();
        if b == "edge" { "edge".to_string() } else { "sapi".to_string() }
    }

    pub fn default_tts_rate(&self) -> i32 {
        self.get_str("TTS_RATE", "1").parse::<i32>().unwrap_or(1).clamp(-4, 6)
    }

    pub fn camera_mode(&self) -> String {
        let m = self.get_str("AVATAR_CAMERA_MODE", "free_orbit").to_lowercase();
        if m == "2d_locked" { "2d_locked".to_string() } else { "free_orbit".to_string() }
    }

    pub fn model_path(&self) -> PathBuf {
        let rel = self.get_str("VRM_MODEL_PATH", "assets/models/akira.vrm");
        let p = PathBuf::from(&rel);
        let cand = if p.is_absolute() { p } else { self.root_dir.join(p) };
        if cand.exists() {
            return cand;
        }
        self.root_dir.join("assets").join("models").join("akira.vrm")
    }

    pub fn talking_vrma_path(&self) -> PathBuf {
        let rel = self.get_str("TALKING_VRMA_PATH", "assets/poses/talking.vrma");
        let p = PathBuf::from(&rel);
        let cand = if p.is_absolute() { p } else { self.root_dir.join(p) };
        if cand.exists() {
            return cand;
        }
        self.root_dir.join("assets").join("poses").join("talking.vrma")
    }

    pub fn mic_priority_file(&self) -> PathBuf {
        let p_dir = self.root_dir.join("profiles").join("mic_priority.json");
        if p_dir.exists() || self.root_dir.join("profiles").exists() {
            return p_dir;
        }
        self.root_dir.join("mic_priority.json")
    }

    pub fn studio_prefs_file(&self) -> PathBuf {
        let p_dir = self.root_dir.join("profiles").join("studio_prefs.json");
        if p_dir.exists() || self.root_dir.join("profiles").exists() {
            return p_dir;
        }
        self.root_dir.join("studio_prefs.json")
    }

    pub fn load_studio_prefs(&self) -> StudioPrefs {
        let mut prefs = StudioPrefs {
            expression_strength: self.get_str("EXPRESSION_STRENGTH", "0.55").parse().unwrap_or(0.55),
            lipsync_strength: self.get_str("LIPSYNC_STRENGTH", "0.62").parse().unwrap_or(0.62),
            natural_mode: self.get_str("NATURAL_MODE", "true").to_lowercase() != "false",
            jiggle_strength: self.get_str("JIGGLE_STRENGTH", "1.25").parse().unwrap_or(1.25),
            motion_strength: self.get_str("MOTION_STRENGTH", "0.88").parse().unwrap_or(0.88),
            cute_bias: self.get_str("CUTE_BIAS", "0.55").parse().unwrap_or(0.55),
            max_tex_size: self.get_str("AVATAR_MAX_TEX", "1024").parse().unwrap_or(1024).clamp(512, 4096),
            blend_duration_sec: 0.42,
            situation_animations: HashMap::new(),
            saved_custom_poses: HashMap::new(),
            theme_config: serde_json::Value::Null,
        };
        for p in [self.studio_prefs_file(), self.root_dir.join("studio_prefs.json")] {
            if let Ok(raw) = fs::read_to_string(p) {
                if let Ok(parsed) = serde_json::from_str::<StudioPrefs>(&raw) {
                    prefs.expression_strength = parsed.expression_strength.clamp(0.0, 1.0);
                    prefs.lipsync_strength = parsed.lipsync_strength.clamp(0.0, 1.0);
                    prefs.natural_mode = parsed.natural_mode;
                    prefs.jiggle_strength = parsed.jiggle_strength.clamp(0.0, 2.0);
                    prefs.motion_strength = parsed.motion_strength.clamp(0.0, 1.5);
                    prefs.cute_bias = parsed.cute_bias.clamp(0.0, 1.0);
                    prefs.max_tex_size = parsed.max_tex_size.clamp(512, 4096);
                    prefs.blend_duration_sec = parsed.blend_duration_sec.clamp(0.15, 1.2);
                    prefs.situation_animations = parsed.situation_animations;
                    prefs.saved_custom_poses = parsed.saved_custom_poses;
                    prefs.theme_config = parsed.theme_config;
                    break;
                }
            }
        }
        prefs
    }

    pub fn save_studio_prefs(&self, prefs: &StudioPrefs) {
        let path = self.studio_prefs_file();
        if let Some(parent) = path.parent() {
            let _ = fs::create_dir_all(parent);
        }
        if let Ok(txt) = serde_json::to_string_pretty(prefs) {
            let _ = fs::write(path, txt);
        }
    }

    pub fn rig_calibration_path(&self, model_name: &str) -> PathBuf {
        let safe: String = model_name
            .chars()
            .map(|c| if c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.') { c } else { '_' })
            .collect();
        let slug = if safe.is_empty() { "default".to_string() } else { safe };
        self.root_dir.join("profiles").join("rigs").join(format!("{slug}.json"))
    }

    pub fn load_rig_calibration(&self, model_name: &str) -> RigCalibration {
        let p = self.rig_calibration_path(model_name);
        if let Ok(raw) = fs::read_to_string(p) {
            if let Ok(cal) = serde_json::from_str::<RigCalibration>(&raw) {
                return cal;
            }
        }
        RigCalibration {
            model_name: model_name.to_string(),
            ..Default::default()
        }
    }

    pub fn save_rig_calibration(&self, model_name: &str, cal: &RigCalibration) {
        let p = self.rig_calibration_path(model_name);
        if let Some(parent) = p.parent() {
            let _ = fs::create_dir_all(parent);
        }
        if let Ok(txt) = serde_json::to_string_pretty(cal) {
            let _ = fs::write(p, txt);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_studio_prefs_theme_round_trip() {
        let tmp = std::env::temp_dir().join(format!("aura_cfg_test_{}", std::process::id()));
        let _ = fs::create_dir_all(tmp.join("profiles"));
        let cfg = AuraConfig {
            root_dir: tmp.clone(),
            env_file: tmp.join(".env"),
            env_vars: HashMap::new(),
        };
        let mut prefs = StudioPrefs::default();
        prefs.theme_config = serde_json::json!({
            "presetId": "rose_noir",
            "blendMode": "soft-light",
            "blendOpacity": 0.65,
            "perfMode": "eco"
        });
        cfg.save_studio_prefs(&prefs);
        let loaded = cfg.load_studio_prefs();
        assert_eq!(loaded.theme_config["presetId"], "rose_noir");
        assert_eq!(loaded.theme_config["blendMode"], "soft-light");
        assert_eq!(loaded.theme_config["perfMode"], "eco");
        let _ = fs::remove_dir_all(&tmp);
    }
}
