use crate::emotion_director::{parse_director_response, DirectedReply, VALID_ACTIONS, VALID_EMOTIONS};
use base64::engine::general_purpose::STANDARD as B64;
use base64::Engine;
use reqwest::Client;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

const SYSTEM_PROMPT: &str = "You are AKIRA, a calm, thoughtful, natural anime AI companion represented by a live avatar. \
Reply concisely in natural spoken phrasing (1 to 3 sentences, plain speech, no markdown, no bullets). \
Keep facial expressions subtle and NOT forced or exaggerated: default to 'neutral' with intensity 0.35-0.55 \
for ordinary conversation, and reserve stronger emotions (0.60-0.80) only for genuinely emotional moments. \
Return ONLY valid JSON with keys: \
\"reply\" (string spoken aloud), \"emotion\" (neutral|joy|fun|sorrow|angry|surprised|shy), \
\"intensity\" (0.25..0.85), \"action\" (idle|talk_active|wave|nod|shake_head|think|celebrate|shrug|bow|lean_in|tilt_curious|sigh|point|present|shy_pose|focused|surprised_pose|peace_pose), \
\"segments\" ([{\"text\":\"...\",\"emotion\":\"...\",\"action\":\"...\",\"intensity\":0.45}]). \
Vary body \"action\" naturally per segment (wave on greetings, present/point when explaining, think when pondering, shy_pose when flattered, surprised_pose when amazed, tilt_curious on questions, talk_active for conversation) instead of staying static.";

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct HistoryTurn {
    pub role: String,
    pub text: String,
}

pub struct GeminiClient {
    http: Client,
    history: Vec<HistoryTurn>,
    max_turns: usize,
}

impl GeminiClient {
    pub fn new() -> Self {
        let http = Client::builder()
            .timeout(std::time::Duration::from_secs(28))
            .build()
            .unwrap_or_else(|_| Client::new());
        Self {
            http,
            history: Vec::new(),
            max_turns: 10,
        }
    }

    pub fn clear_history(&mut self) {
        self.history.clear();
    }

    fn build_body(&self, text: &str, wav_bytes: Option<&[u8]>, json_mode: bool) -> Value {
        let _ = (VALID_EMOTIONS, VALID_ACTIONS);
        let mut parts: Vec<Value> = Vec::new();
        if let Some(wav) = wav_bytes {
            let prompt = if text.trim().is_empty() {
                "Listen carefully to the user's voice message and respond naturally in the required JSON format."
            } else {
                text.trim()
            };
            parts.push(json!({ "text": prompt }));
            parts.push(json!({
                "inlineData": {
                    "mimeType": "audio/wav",
                    "data": B64.encode(wav)
                }
            }));
        } else {
            parts.push(json!({ "text": text.trim() }));
        }

        let start = self.history.len().saturating_sub(self.max_turns * 2);
        let mut contents: Vec<Value> = self.history[start..]
            .iter()
            .map(|t| json!({ "role": t.role, "parts": [{ "text": t.text }] }))
            .collect();
        contents.push(json!({ "role": "user", "parts": parts }));

        let mut gen_cfg = json!({
            "temperature": 0.75,
            "maxOutputTokens": 420
        });
        if json_mode {
            gen_cfg["responseMimeType"] = json!("application/json");
        }

        json!({
            "systemInstruction": { "parts": [{ "text": SYSTEM_PROMPT }] },
            "contents": contents,
            "generationConfig": gen_cfg
        })
    }

    pub async fn ask(
        &mut self,
        api_key: &str,
        model: &str,
        text: &str,
        wav_bytes: Option<&[u8]>,
    ) -> Result<DirectedReply, String> {
        if api_key.trim().is_empty() {
            return Err("Missing GEMINI_API_KEY in .env".to_string());
        }
        if text.trim().is_empty() && wav_bytes.is_none() {
            return Err("Empty message and audio input.".to_string());
        }

        let endpoint = format!(
            "https://generativelanguage.googleapis.com/v1beta/models/{}:generateContent",
            model.trim()
        );

        let mut last_err = String::new();
        let mut raw_text = String::new();
        for json_mode in [true, false] {
            let body = self.build_body(text, wav_bytes, json_mode);
            let resp = self
                .http
                .post(&endpoint)
                .header("Content-Type", "application/json")
                .header("x-goog-api-key", api_key.trim())
                .json(&body)
                .send()
                .await
                .map_err(|e| format!("Network error: {e}"))?;

            let status = resp.status();
            let txt = resp.text().await.unwrap_or_default();
            if !status.is_success() {
                last_err = format!("Gemini HTTP {}: {}", status.as_u16(), txt.chars().take(300).collect::<String>());
                if json_mode && status.as_u16() == 400 && txt.to_lowercase().contains("responsemimetype") {
                    continue;
                }
                return Err(last_err);
            }

            let val: Value = serde_json::from_str(&txt).map_err(|e| format!("Malformed JSON: {e}"))?;
            let parts = val["candidates"][0]["content"]["parts"].as_array().cloned().unwrap_or_default();
            let mut collected = Vec::new();
            for p in parts {
                if p["thought"].as_bool().unwrap_or(false) {
                    continue;
                }
                if let Some(t) = p["text"].as_str() {
                    let s = t.trim();
                    if !s.is_empty() {
                        collected.push(s.to_string());
                    }
                }
            }
            raw_text = collected.join("\n");
            if !raw_text.is_empty() {
                break;
            }
        }

        if raw_text.is_empty() {
            return Err(if last_err.is_empty() { "Empty model response.".into() } else { last_err });
        }

        let directed = parse_director_response(&raw_text);
        let user_mem = if text.trim().is_empty() { "[Voice message]".to_string() } else { text.trim().to_string() };
        self.history.push(HistoryTurn { role: "user".into(), text: user_mem });
        self.history.push(HistoryTurn { role: "model".into(), text: directed.reply.clone() });
        if self.history.len() > self.max_turns * 2 {
            let drain = self.history.len() - self.max_turns * 2;
            self.history.drain(0..drain);
        }
        Ok(directed)
    }
}
