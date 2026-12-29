use crate::protocol::{CueEvent, CueSegment};
use regex::Regex;
use serde::{Deserialize, Serialize};

pub const VALID_EMOTIONS: &[&str] = &["neutral", "joy", "fun", "sorrow", "angry", "surprised", "shy"];
pub const VALID_ACTIONS: &[&str] = &[
    "idle", "talk_active", "wave", "nod", "shake_head", "think",
    "celebrate", "shrug", "bow", "lean_in", "tilt_curious", "sigh", "point",
    "present", "shy_pose", "focused", "surprised_pose",
    "hands_hips", "arms_crossed", "hands_behind", "peace_pose",
];

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EmotionOverride {
    pub active: bool,
    pub emotion: String,
    pub intensity: f32,
    pub valence: f32,
    pub arousal: f32,
    pub warmth: f32,
    pub cute_bias: f32,
    pub style_id: i64,
    pub lock: bool,
}

impl Default for EmotionOverride {
    fn default() -> Self {
        Self {
            active: false,
            emotion: "neutral".to_string(),
            intensity: 0.45,
            valence: 0.12,
            arousal: 0.28,
            warmth: 0.45,
            cute_bias: 0.50,
            style_id: 1,
            lock: false,
        }
    }
}

pub fn emotion_to_vaw(emotion: &str, intensity: f32) -> (f32, f32, f32) {
    let k = intensity.clamp(0.2, 1.0);
    let (v, a, w) = match emotion {
        "joy" => (0.85, 0.72, 0.85),
        "fun" => (0.65, 0.56, 0.78),
        "shy" => (0.45, 0.42, 0.90),
        "surprised" => (0.25, 0.88, 0.55),
        "sorrow" => (-0.68, 0.22, 0.40),
        "angry" => (-0.72, 0.80, 0.15),
        _ => (0.12, 0.28, 0.48),
    };
    (v * k, (0.20 + a * k).clamp(0.0, 1.0), w)
}

#[allow(dead_code)]
#[derive(Debug, Clone)]
pub struct DirectedReply {
    pub reply: String,
    pub emotion: String,
    pub action: String,
    pub intensity: f32,
    pub segments: Vec<CueSegment>,
    pub source: String,
}

#[derive(Debug, Deserialize)]
struct RawSegment {
    text: Option<String>,
    emotion: Option<String>,
    action: Option<String>,
    intensity: Option<f32>,
}

#[derive(Debug, Deserialize)]
struct RawDirectorJson {
    reply: Option<String>,
    emotion: Option<String>,
    action: Option<String>,
    intensity: Option<f32>,
    segments: Option<Vec<RawSegment>>,
}

pub fn normalize_emotion(raw: &str, default: &str) -> String {
    let low = raw.trim().to_lowercase();
    if VALID_EMOTIONS.contains(&low.as_str()) {
        return low;
    }
    match low.as_str() {
        "happy" | "excited" | "cheerful" | "glad" | "delighted" => "joy",
        "love" | "blush" | "embarrassed" => "shy",
        "playful" | "warm" | "smile" | "amused" => "fun",
        "sad" | "sorry" | "empathetic" | "disappointed" | "worried" => "sorrow",
        "mad" | "frustrated" | "annoyed" | "firm" | "serious" => "angry",
        "wow" | "amazed" | "shocked" | "curious" | "confused" => "surprised",
        "calm" | "thinking" => "neutral",
        _ => default,
    }
    .to_string()
}

pub fn normalize_action(raw: &str, default: &str) -> String {
    let low = raw.trim().to_lowercase().replace('-', "_").replace(' ', "_");
    if VALID_ACTIONS.contains(&low.as_str()) {
        return low;
    }
    match low.as_str() {
        "hello" | "greet" | "bye" => "wave",
        "yes" | "agree" => "nod",
        "no" | "disagree" => "shake_head",
        "thinking" | "ponder" => "think",
        "cheer" | "yay" => "celebrate",
        "sorry" | "thank" | "apologize" => "bow",
        "unsure" | "idk" => "shrug",
        "listen" | "listening" => "lean_in",
        "curious" | "tilt" => "tilt_curious",
        "talk" => "talk_active",
        "explain" | "explaining" | "presenting" => "present",
        "shy" | "blush" => "shy_pose",
        "work" | "working" | "coding" => "focused",
        "surprised" | "wow" => "surprised_pose",
        "peace" => "peace_pose",
        _ => default,
    }
    .to_string()
}

pub fn sanitize_spoken_text(text: &str) -> String {
    let re_code = Regex::new(r"(?s)```.*?```").unwrap();
    let re_ticks = Regex::new(r"`([^`]+)`").unwrap();
    let re_md = Regex::new(r"[*_~#>]+").unwrap();
    let re_ws = Regex::new(r"\s+").unwrap();

    let s = re_code.replace_all(text.trim(), " ");
    let s = re_ticks.replace_all(&s, "$1");
    let s = re_md.replace_all(&s, "");
    re_ws.replace_all(&s, " ").trim().to_string()
}

pub fn split_sentences(text: &str) -> Vec<String> {
    let clean = sanitize_spoken_text(text);
    if clean.is_empty() {
        return Vec::new();
    }
    let mut parts = Vec::new();
    let mut cur = String::new();
    for ch in clean.chars() {
        cur.push(ch);
        if matches!(ch, '.' | '!' | '?') {
            let trimmed = cur.trim().to_string();
            if !trimmed.is_empty() {
                parts.push(trimmed);
            }
            cur.clear();
        }
    }
    let rem = cur.trim().to_string();
    if !rem.is_empty() {
        parts.push(rem);
    }
    if parts.is_empty() { vec![clean] } else { parts }
}

pub fn classify_text_cue(text: &str, default_emotion: &str) -> (String, String, f32) {
    let clean = sanitize_spoken_text(text);
    if clean.is_empty() {
        return (normalize_emotion(default_emotion, "neutral"), "idle".to_string(), 0.35);
    }

    let rules: &[(&str, &str, &str, f32)] = &[
        (r"(?i)\b(hi|hello|hey|good morning|good evening|welcome back|goodbye|bye)\b", "joy", "wave", 0.62),
        (r"(?i)\b(blush|cute|flatter|sweet|shy|embarrass|aww)\b", "shy", "shy_pose", 0.58),
        (r"(?i)\b(awesome|amazing|congrats|congratulations|hurray|yay|brilliant|fantastic)\b", "joy", "celebrate", 0.72),
        (r"(?i)\b(wow|whoa|no way|unexpected|surpris|shock|incredible)\b", "surprised", "surprised_pose", 0.64),
        (r"(?i)\b(thank you|thanks|grateful|my pleasure|apologies|excuse me)\b", "fun", "bow", 0.56),
        (r"(?i)\b(sorry|sad|unfortunately|regret|miss you|heartbroken|tough day)\b", "sorrow", "sigh", 0.58),
        (r"(?i)\b(angry|furious|annoyed|unacceptable|frustrat|terrible)\b", "angry", "shake_head", 0.58),
        (r"(?i)\b(hmm|let me think|wonder|consider|figure out|perhaps|maybe)\b", "neutral", "think", 0.54),
        (r"(?i)\b(scanning|executing|running|building|analyzing|checking|working|focused|task)\b", "neutral", "focused", 0.54),
        (r"(?i)\b(explain|here is|let me show|firstly|because|how it works|step by step|present|feature|point out)\b", "fun", "present", 0.58),
        (r"(?i)\b(look here|notice|right there|point)\b", "fun", "point", 0.58),
        (r"(?i)\b(not sure|don't know|dunno|hard to say|depends)\b", "neutral", "shrug", 0.54),
        (r"(?i)\b(yes|sure|absolutely|of course|got it|understood|agreed|okay|ok)\b", "fun", "nod", 0.52),
        (r"(?i)\b(happy|great|glad|nice|smile|laugh|haha|fun|enjoy|wonderful)\b", "joy", "peace_pose", 0.56),
    ];

    let mut emotion = normalize_emotion(default_emotion, "neutral");
    let mut action = "talk_active".to_string();
    let mut intensity = 0.42f32;

    for (pat, em, act, inten) in rules {
        if let Ok(re) = Regex::new(pat) {
            if re.is_match(&clean) {
                emotion = (*em).to_string();
                action = (*act).to_string();
                intensity = *inten;
                break;
            }
        }
    }

    let excl = clean.matches('!').count().min(2) as f32;
    if excl > 0.0 {
        intensity = (intensity + 0.08 * excl).min(0.85);
    }
    if clean.ends_with('?') && action == "talk_active" {
        action = "tilt_curious".to_string();
        intensity = intensity.max(0.44);
    }
    (emotion, action, intensity.clamp(0.25, 0.85))
}

fn extract_json(raw: &str) -> Option<RawDirectorJson> {
    let trimmed = raw.trim();
    if let Ok(v) = serde_json::from_str::<RawDirectorJson>(trimmed) {
        return Some(v);
    }
    if let (Some(s), Some(e)) = (trimmed.find('{'), trimmed.rfind('}')) {
        if e > s {
            if let Ok(v) = serde_json::from_str::<RawDirectorJson>(&trimmed[s..=e]) {
                return Some(v);
            }
        }
    }
    None
}

pub fn parse_director_response(raw_text: &str) -> DirectedReply {
    if let Some(obj) = extract_json(raw_text) {
        if let Some(raw_rep) = obj.reply {
            let reply = sanitize_spoken_text(&raw_rep);
            if !reply.is_empty() {
                let (fb_em, fb_act, fb_int) = classify_text_cue(&reply, "neutral");
                let emotion = normalize_emotion(obj.emotion.as_deref().unwrap_or(&fb_em), &fb_em);
                let action = normalize_action(obj.action.as_deref().unwrap_or(&fb_act), &fb_act);
                let intensity = obj.intensity.unwrap_or(fb_int).clamp(0.2, 1.0);
                let mut segs = Vec::new();
                if let Some(raw_segs) = obj.segments {
                    for s in raw_segs {
                        let st = sanitize_spoken_text(s.text.as_deref().unwrap_or(""));
                        if st.is_empty() {
                            continue;
                        }
                        let (sem, sact, sint) = classify_text_cue(&st, &emotion);
                        segs.push(CueSegment {
                            text: st,
                            emotion: normalize_emotion(s.emotion.as_deref().unwrap_or(&sem), &sem),
                            action: normalize_action(s.action.as_deref().unwrap_or(&sact), &sact),
                            intensity: s.intensity.unwrap_or(sint).clamp(0.2, 1.0),
                        });
                    }
                }
                if segs.is_empty() {
                    segs.push(CueSegment {
                        text: reply.clone(),
                        emotion: emotion.clone(),
                        action: action.clone(),
                        intensity,
                    });
                }
                return DirectedReply {
                    reply,
                    emotion,
                    action,
                    intensity,
                    segments: segs,
                    source: "gemini_json".to_string(),
                };
            }
        }
    }

    let reply = sanitize_spoken_text(raw_text);
    let sents = split_sentences(&reply);
    let mut segs = Vec::new();
    for (idx, s) in sents.into_iter().enumerate() {
        let (em, mut act, inten) = classify_text_cue(&s, "neutral");
        if idx > 0 && act == "talk_active" && segs.last().map(|p: &CueSegment| p.action == "talk_active").unwrap_or(false) {
            act = match idx % 3 {
                1 => "present".to_string(),
                2 => "nod".to_string(),
                _ => "tilt_curious".to_string(),
            };
        }
        segs.push(CueSegment { text: s, emotion: em, action: act, intensity: inten });
    }
    let (em, act, inten) = if let Some(first) = segs.first() {
        (first.emotion.clone(), first.action.clone(), first.intensity)
    } else {
        ("neutral".to_string(), "idle".to_string(), 0.35)
    };
    DirectedReply {
        reply,
        emotion: em,
        action: act,
        intensity: inten,
        segments: segs,
        source: "fallback_text".to_string(),
    }
}

pub fn build_cue_timeline(reply: &str, total_duration_sec: f32, segments: &[CueSegment]) -> Vec<CueEvent> {
    let dur = total_duration_sec.max(0.2);
    let mut seg_list = segments.to_vec();
    if seg_list.is_empty() {
        for s in split_sentences(reply) {
            let (em, act, inten) = classify_text_cue(&s, "neutral");
            seg_list.push(CueSegment { text: s, emotion: em, action: act, intensity: inten });
        }
    }
    if seg_list.is_empty() {
        return vec![CueEvent {
            start_sec: 0.0, end_sec: dur, emotion: "neutral".into(), action: "idle".into(), intensity: 0.3, text: String::new(),
        }];
    }
    let weights: Vec<usize> = seg_list
        .iter()
        .map(|s| s.text.chars().filter(|c| c.is_alphanumeric()).count().max(1))
        .collect();
    let total_w: f32 = weights.iter().sum::<usize>() as f32;
    let mut cues = Vec::new();
    let mut cursor = 0.0f32;
    for (idx, (seg, wt)) in seg_list.iter().zip(weights.iter()).enumerate() {
        let span = dur * (*wt as f32 / total_w);
        let end = if idx + 1 == seg_list.len() { dur } else { (cursor + span).min(dur) };
        cues.push(CueEvent {
            start_sec: cursor,
            end_sec: end.max(cursor + 0.05),
            emotion: normalize_emotion(&seg.emotion, "neutral"),
            action: normalize_action(&seg.action, "talk_active"),
            intensity: seg.intensity.clamp(0.25, 1.0),
            text: seg.text.clone(),
        });
        cursor = end;
    }
    cues
}
