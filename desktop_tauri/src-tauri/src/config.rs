use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct VoiceStudioPrefs {
    #[serde(default = "default_voice_lang")]
    pub language: String,
    #[serde(default = "default_en_voice")]
    pub en_voice: String,
    #[serde(default = "default_en_blend_voice")]
    pub en_blend_voice: String,
    #[serde(default = "default_en_blend_mix")]
    pub en_blend_mix: f32,
    #[serde(default = "default_hi_voice")]
    pub hi_voice: String,
    #[serde(default = "default_edge_hi_voice")]
    pub edge_hi_voice: String,
    #[serde(default = "default_voice_emotion")]
    pub voice_emotion: String,
    #[serde(default = "default_voice_emo_strength")]
    pub emotion_strength: f32,
    #[serde(default)]
    pub pitch_semitones: f32,
    #[serde(default = "default_pause_scale")]
    pub pause_scale: f32,
    #[serde(default = "default_unload_ttl_sec")]
    pub unload_ttl_sec: u32,
}

fn default_voice_lang() -> String { "auto".to_string() }
fn default_en_voice() -> String { "af_bella".to_string() }
fn default_en_blend_voice() -> String { "af_sarah".to_string() }
fn default_en_blend_mix() -> f32 { 0.15 }
fn default_hi_voice() -> String { "piper-hi".to_string() }
fn default_edge_hi_voice() -> String { "hi-IN-SwaraNeural".to_string() }
fn default_voice_emotion() -> String { "auto".to_string() }
fn default_voice_emo_strength() -> f32 { 0.85 }
fn default_pause_scale() -> f32 { 1.0 }
fn default_unload_ttl_sec() -> u32 { 45 }

impl Default for VoiceStudioPrefs {
    fn default() -> Self {
        Self {
            language: default_voice_lang(),
            en_voice: default_en_voice(),
            en_blend_voice: default_en_blend_voice(),
            en_blend_mix: default_en_blend_mix(),
            hi_voice: default_hi_voice(),
            edge_hi_voice: default_edge_hi_voice(),
            voice_emotion: default_voice_emotion(),
            emotion_strength: default_voice_emo_strength(),
            pitch_semitones: 0.0,
            pause_scale: default_pause_scale(),
            unload_ttl_sec: default_unload_ttl_sec(),
        }
    }
}

impl VoiceStudioPrefs {
    pub fn clamp_in_place(&mut self) {
        self.language = match self.language.to_lowercase().as_str() {
            "en" | "hi" => self.language.to_lowercase(),
            _ => "auto".to_string(),
        };
        if self.en_voice.trim().is_empty() {
            self.en_voice = default_en_voice();
        }
        if self.hi_voice.trim().is_empty() {
            self.hi_voice = default_hi_voice();
        }
        if self.edge_hi_voice.trim().is_empty() {
            self.edge_hi_voice = default_edge_hi_voice();
        }
        if self.voice_emotion.trim().is_empty() {
            self.voice_emotion = default_voice_emotion();
        }
        self.en_blend_mix = self.en_blend_mix.clamp(0.0, 1.0);
        self.emotion_strength = self.emotion_strength.clamp(0.0, 1.5);
        self.pitch_semitones = self.pitch_semitones.clamp(-4.0, 4.0);
        self.pause_scale = self.pause_scale.clamp(0.5, 2.0);
        self.unload_ttl_sec = self.unload_ttl_sec.clamp(0, 600);
    }
}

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
    #[serde(default)]
    pub default_model_rel: String,
    #[serde(default)]
    pub voice_studio: VoiceStudioPrefs,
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
            default_model_rel: String::new(),
            voice_studio: VoiceStudioPrefs::default(),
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
        let b = self.get_str("TTS_BACKEND", "offline_neural").to_lowercase();
        match b.as_str() {
            "edge" => "edge".to_string(),
            "sapi" => "sapi".to_string(),
            _ => "offline_neural".to_string(),
        }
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

    pub fn resolve_model_path(&self, default_model_rel: &str) -> PathBuf {
        let rel = default_model_rel.trim();
        if !rel.is_empty() && !rel.contains("..") {
            let p = PathBuf::from(rel);
            let candidates = if p.is_absolute() {
                vec![p]
            } else {
                vec![
                    self.root_dir.join(&p),
                    self.root_dir.join("assets").join("models").join(&p),
                ]
            };
            for cand in candidates {
                if cand.is_file() {
                    return cand;
                }
            }
        }
        self.model_path()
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
            default_model_rel: String::new(),
            voice_studio: VoiceStudioPrefs::default(),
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
                    prefs.default_model_rel = parsed.default_model_rel;
                    prefs.voice_studio = parsed.voice_studio;
                    prefs.voice_studio.clamp_in_place();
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

    #[test]
    fn test_default_model_persistence_fallback() {
        let tmp = std::env::temp_dir().join(format!("aura_model_test_{}", std::process::id()));
        let models = tmp.join("assets").join("models");
        let _ = fs::create_dir_all(&models);
        let fallback = models.join("akira.vrm");
        let custom = models.join("custom.vrm");
        let _ = fs::write(&fallback, b"akira");
        let _ = fs::write(&custom, b"custom");

        let cfg = AuraConfig {
            root_dir: tmp.clone(),
            env_file: tmp.join(".env"),
            env_vars: HashMap::new(),
        };
        assert_eq!(cfg.resolve_model_path("assets/models/custom.vrm"), custom);
        let _ = fs::remove_file(&custom);
        assert_eq!(cfg.resolve_model_path("assets/models/custom.vrm"), fallback);
        let _ = fs::remove_dir_all(&tmp);
    }

    #[test]
    fn test_voice_studio_prefs_round_trip() {
        let tmp = std::env::temp_dir().join(format!("aura_voice_test_{}", std::process::id()));
        let _ = fs::create_dir_all(tmp.join("profiles"));
        let cfg = AuraConfig {
            root_dir: tmp.clone(),
            env_file: tmp.join(".env"),
            env_vars: HashMap::new(),
        };
        let mut prefs = StudioPrefs::default();
        prefs.voice_studio.language = "hi".to_string();
        prefs.voice_studio.en_voice = "bf_emma".to_string();
        prefs.voice_studio.en_blend_mix = 0.42;
        prefs.voice_studio.voice_emotion = "joy".to_string();
        prefs.voice_studio.pitch_semitones = 1.5;
        prefs.voice_studio.unload_ttl_sec = 30;
        cfg.save_studio_prefs(&prefs);
        let loaded = cfg.load_studio_prefs();
        assert_eq!(loaded.voice_studio.language, "hi");
        assert_eq!(loaded.voice_studio.en_voice, "bf_emma");
        assert!((loaded.voice_studio.en_blend_mix - 0.42).abs() < 1e-4);
        assert_eq!(loaded.voice_studio.voice_emotion, "joy");
        assert!((loaded.voice_studio.pitch_semitones - 1.5).abs() < 1e-4);
        assert_eq!(loaded.voice_studio.unload_ttl_sec, 30);
        let _ = fs::remove_dir_all(&tmp);
    }
}
