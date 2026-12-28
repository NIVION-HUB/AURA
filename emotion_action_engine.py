"""3-layer automatic emotion & humanoid action director for Sendagaya Shino VRM."""

from __future__ import annotations

from dataclasses import dataclass
import json
import re
from typing import Any, Dict, List, Optional, Tuple


VALID_EMOTIONS = ("neutral", "joy", "fun", "sorrow", "angry", "surprised", "shy")
VALID_ACTIONS = (
    "idle",
    "talk_active",
    "wave",
    "nod",
    "shake_head",
    "think",
    "celebrate",
    "shrug",
    "bow",
    "lean_in",
    "tilt_curious",
    "sigh",
    "point",
)

EMOTION_ALIASES = {
    "happy": "joy",
    "excited": "joy",
    "cheerful": "joy",
    "glad": "joy",
    "delighted": "joy",
    "love": "shy",
    "blush": "shy",
    "embarrassed": "shy",
    "playful": "fun",
    "warm": "fun",
    "smile": "fun",
    "amused": "fun",
    "sad": "sorrow",
    "sorry": "sorrow",
    "empathetic": "sorrow",
    "disappointed": "sorrow",
    "worried": "sorrow",
    "mad": "angry",
    "frustrated": "angry",
    "annoyed": "angry",
    "firm": "angry",
    "serious": "angry",
    "wow": "surprised",
    "amazed": "surprised",
    "shocked": "surprised",
    "curious": "surprised",
    "confused": "surprised",
    "calm": "neutral",
    "thinking": "neutral",
}

ACTION_ALIASES = {
    "hello": "wave",
    "greet": "wave",
    "bye": "wave",
    "yes": "nod",
    "agree": "nod",
    "no": "shake_head",
    "disagree": "shake_head",
    "thinking": "think",
    "ponder": "think",
    "cheer": "celebrate",
    "yay": "celebrate",
    "sorry": "bow",
    "thank": "bow",
    "apologize": "bow",
    "unsure": "shrug",
    "idk": "shrug",
    "listen": "lean_in",
    "curious": "tilt_curious",
    "tilt": "tilt_curious",
    "talk": "talk_active",
    "explain": "point",
}

_KEYWORD_RULES: List[Tuple[re.Pattern[str], str, str, float]] = [
    (re.compile(r"\b(hi|hello|hey|good morning|good evening|good afternoon|welcome back|goodbye|bye|see you)\b", re.I), "joy", "wave", 0.56),
    (re.compile(r"\b(thank you|thanks|grateful|my pleasure|apologies|excuse me)\b", re.I), "fun", "bow", 0.52),
    (re.compile(r"\b(sorry|sad|unfortunately|regret|miss you|heartbroken|tough day|feel bad)\b", re.I), "sorrow", "sigh", 0.55),
    (re.compile(r"\b(awesome|amazing|congrats|congratulations|hurray|yay|brilliant|fantastic|we did it|celebrate|love it)\b", re.I), "joy", "celebrate", 0.68),
    (re.compile(r"\b(angry|furious|annoyed|unacceptable|frustrat|hate that|terrible|stop that)\b", re.I), "angry", "shake_head", 0.55),
    (re.compile(r"\b(wow|whoa|no way|unexpected|surpris|shock|incredible)\b", re.I), "surprised", "tilt_curious", 0.58),
    (re.compile(r"\b(blush|cute|flatter|sweet|shy|embarrass|aww)\b", re.I), "shy", "tilt_curious", 0.52),
    (re.compile(r"\b(hmm|let me think|wonder|analyze|consider|calculate|figure out|perhaps|maybe)\b", re.I), "neutral", "think", 0.50),
    (re.compile(r"\b(not sure|don't know|dunno|hard to say|depends|it varies)\b", re.I), "neutral", "shrug", 0.48),
    (re.compile(r"\b(nope|cannot|can't do|incorrect|wrong|definitely not|disagree)\b", re.I), "neutral", "shake_head", 0.52),
    (re.compile(r"\b(yes|sure|absolutely|of course|got it|understood|agreed|right away|okay|ok)\b", re.I), "fun", "nod", 0.48),
    (re.compile(r"\b(look at|notice|here is|step one|first,|second,|remember|important)\b", re.I), "neutral", "point", 0.50),
    (re.compile(r"\b(happy|great|glad|nice|smile|laugh|haha|hehe|fun|enjoy|wonderful)\b", re.I), "joy", "nod", 0.50),
]


@dataclass(frozen=True)
class CueEvent:
    """Timed emotion and action cue aligned to TTS playback."""

    start_sec: float
    end_sec: float
    emotion: str
    action: str
    intensity: float
    text: str


@dataclass(frozen=True)
class DirectedReply:
    """Normalized LLM or fallback reply ready for TTS and avatar animation."""

    reply: str
    emotion: str
    action: str
    intensity: float
    segments: Tuple[Dict[str, Any], ...]
    source: str  # "gemini_json" | "fallback_text"


def normalize_emotion(raw: Any, default: str = "neutral") -> str:
    val = str(raw or "").strip().lower()
    if val in VALID_EMOTIONS:
        return val
    return EMOTION_ALIASES.get(val, default)


def normalize_action(raw: Any, default: str = "talk_active") -> str:
    val = str(raw or "").strip().lower().replace("-", "_").replace(" ", "_")
    if val in VALID_ACTIONS:
        return val
    return ACTION_ALIASES.get(val, default)


def sanitize_spoken_text(text: str) -> str:
    """Remove markdown symbols so TTS speaks smoothly."""
    clean = str(text or "").strip()
    clean = re.sub(r"```.*?```", " ", clean, flags=re.S)
    clean = re.sub(r"`([^`]+)`", r"\1", clean)
    clean = re.sub(r"[*_~#>]+", "", clean)
    clean = re.sub(r"\[([^\]]+)\]\([^\)]+\)", r"\1", clean)
    clean = re.sub(r"\s+", " ", clean).strip()
    return clean


def split_sentences(text: str) -> List[str]:
    clean = sanitize_spoken_text(text)
    if not clean:
        return []
    parts = [p.strip() for p in re.split(r"(?<=[.!?])\s+", clean) if p.strip()]
    return parts if parts else [clean]


def classify_text_cue(text: str, default_emotion: str = "neutral") -> Tuple[str, str, float]:
    """Automatic local emotion/action inference from words and punctuation."""
    clean = sanitize_spoken_text(text)
    if not clean:
        return normalize_emotion(default_emotion), "idle", 0.35

    emotion = normalize_emotion(default_emotion)
    action = "talk_active"
    intensity = 0.42

    for pattern, em, act, inten in _KEYWORD_RULES:
        if pattern.search(clean):
            emotion, action, intensity = em, act, inten
            break

    excl = clean.count("!")
    if excl >= 1:
        intensity = min(0.85, intensity + 0.08 * min(excl, 2))
    if clean.endswith("?") and action == "talk_active":
        # Subtle curious head tilt without forcing a shocked face on ordinary questions.
        action = "tilt_curious"
        intensity = max(intensity, 0.44)
    if "..." in clean and emotion == "neutral":
        action = "think"
        intensity = max(intensity, 0.45)

    return emotion, action, round(max(0.25, min(0.85, intensity)), 2)


def _extract_json_object(raw_text: str) -> Optional[Dict[str, Any]]:
    text = (raw_text or "").strip()
    if not text:
        return None
    fenced = re.search(r"```(?:json)?\s*(\{.*?\})\s*```", text, flags=re.S | re.I)
    candidates = [fenced.group(1)] if fenced else []
    candidates.append(text)
    start = text.find("{")
    end = text.rfind("}")
    if start != -1 and end > start:
        candidates.append(text[start : end + 1])

    for cand in candidates:
        try:
            obj = json.loads(cand)
            if isinstance(obj, dict):
                return obj
        except Exception:
            continue
    return None


def parse_director_response(raw_text: str) -> DirectedReply:
    """Parse Gemini structured JSON reply; gracefully fall back to local classification."""
    obj = _extract_json_object(raw_text)
    if obj is not None and isinstance(obj.get("reply"), str) and obj.get("reply", "").strip():
        reply = sanitize_spoken_text(obj["reply"])
        fb_em, fb_act, fb_int = classify_text_cue(reply)
        emotion = normalize_emotion(obj.get("emotion"), default=fb_em)
        action = normalize_action(obj.get("action"), default=fb_act)
        try:
            intensity = float(obj.get("intensity", fb_int))
        except Exception:
            intensity = fb_int
        intensity = round(max(0.2, min(1.0, intensity)), 2)

        raw_segs = obj.get("segments")
        segs: List[Dict[str, Any]] = []
        if isinstance(raw_segs, list):
            for seg in raw_segs:
                if not isinstance(seg, dict):
                    continue
                stext = sanitize_spoken_text(str(seg.get("text") or ""))
                if not stext:
                    continue
                s_em, s_act, s_int = classify_text_cue(stext, default_emotion=emotion)
                try:
                    seg_intensity = float(seg.get("intensity", s_int))
                except Exception:
                    seg_intensity = s_int
                segs.append(
                    {
                        "text": stext,
                        "emotion": normalize_emotion(seg.get("emotion"), default=s_em),
                        "action": normalize_action(seg.get("action"), default=s_act),
                        "intensity": round(max(0.2, min(1.0, seg_intensity)), 2),
                    }
                )
        if not segs:
            segs = [{"text": reply, "emotion": emotion, "action": action, "intensity": intensity}]
        return DirectedReply(
            reply=reply,
            emotion=emotion,
            action=action,
            intensity=intensity,
            segments=tuple(segs),
            source="gemini_json",
        )

    # Fallback: plain text reply
    reply = sanitize_spoken_text(raw_text)
    sentences = split_sentences(reply)
    segs_fb: List[Dict[str, Any]] = []
    for sent in sentences:
        em, act, inten = classify_text_cue(sent)
        segs_fb.append({"text": sent, "emotion": em, "action": act, "intensity": inten})
    if segs_fb:
        top_em = segs_fb[0]["emotion"]
        top_act = segs_fb[0]["action"]
        top_int = max(float(s["intensity"]) for s in segs_fb)
    else:
        top_em, top_act, top_int = "neutral", "idle", 0.35
    return DirectedReply(
        reply=reply,
        emotion=top_em,
        action=top_act,
        intensity=round(top_int, 2),
        segments=tuple(segs_fb),
        source="fallback_text",
    )


def build_cue_timeline(
    reply: str,
    total_duration_sec: float,
    segments: Optional[List[Dict[str, Any]]] = None,
    rms_peak_hint: float = 0.6,
) -> List[CueEvent]:
    """Map emotion/action segments to exact playback timestamps for TTS sync."""
    dur = max(0.2, float(total_duration_sec))
    seg_list = list(segments) if segments else []
    if not seg_list:
        for sent in split_sentences(reply):
            em, act, inten = classify_text_cue(sent)
            seg_list.append({"text": sent, "emotion": em, "action": act, "intensity": inten})
    if not seg_list:
        return [CueEvent(0.0, dur, "neutral", "idle", 0.3, "")]

    weights = [max(1, len(re.sub(r"[^a-zA-Z0-9]", "", str(s.get("text", ""))) or "x")) for s in seg_list]
    total_w = float(sum(weights))
    energy_boost = max(0.0, min(0.15, (float(rms_peak_hint) - 0.5) * 0.25))

    cues: List[CueEvent] = []
    cursor = 0.0
    for idx, (seg, wt) in enumerate(zip(seg_list, weights)):
        span = dur * (wt / total_w)
        end = dur if idx == len(seg_list) - 1 else min(dur, cursor + span)
        em = normalize_emotion(seg.get("emotion"))
        act = normalize_action(seg.get("action"))
        try:
            inten = float(seg.get("intensity", 0.65))
        except Exception:
            inten = 0.65
        inten = round(max(0.25, min(1.0, inten + energy_boost)), 2)
        cues.append(
            CueEvent(
                start_sec=round(cursor, 3),
                end_sec=round(max(cursor + 0.05, end), 3),
                emotion=em,
                action=act,
                intensity=inten,
                text=str(seg.get("text") or ""),
            )
        )
        cursor = end
    return cues
