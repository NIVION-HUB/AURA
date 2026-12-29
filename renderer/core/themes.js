// Canonical Open-Source Themes & Offline Stage Background Engine
// Palettes adapted from Catppuccin (MIT), Tokyo Night (MIT), Nord (MIT),
// Rose Pine (MIT), Gruvbox (MIT), Everforest (MIT), and Solarized (MIT).

export const BLEND_MODES = [
  { id: "normal", label: "Normal (Crisp)" },
  { id: "soft-light", label: "Soft Light" },
  { id: "overlay", label: "Overlay" },
  { id: "screen", label: "Screen" },
  { id: "multiply", label: "Multiply" },
];

export const THEME_PRESETS = {
  catppuccin_mocha: {
    id: "catppuccin_mocha",
    name: "Catppuccin Mocha",
    mode: "dark",
    bgDeep: "#181825",
    bgBase: "#1e1e2e",
    bgSurface: "#262637",
    bgHover: "#313244",
    border: "#3b3d54",
    text: "#cdd6f4",
    textSub: "#a6adc8",
    textMuted: "#7f849c",
    accent: "#cba6f7",
    accentFg: "#11111b",
    stageTop: "#2b2940",
    stageMid: "#1e1e2e",
    stageBottom: "#13131f",
    lightKeyColor: "#fdfbff",
    lightKeyInt: 1.28,
    lightAmbColor: "#dcdaf2",
    lightAmbInt: 0.74,
    lightRimColor: "#cba6f7",
    lightRimInt: 0.42,
  },
  tokyo_night: {
    id: "tokyo_night",
    name: "Tokyo Night",
    mode: "dark",
    bgDeep: "#1a1e2e",
    bgBase: "#24283b",
    bgSurface: "#2c3148",
    bgHover: "#363c57",
    border: "#414868",
    text: "#c0caf5",
    textSub: "#9aa5ce",
    textMuted: "#6c759c",
    accent: "#7aa2f7",
    accentFg: "#151824",
    stageTop: "#2e3552",
    stageMid: "#222639",
    stageBottom: "#161926",
    lightKeyColor: "#f7f9ff",
    lightKeyInt: 1.28,
    lightAmbColor: "#d6e0f8",
    lightAmbInt: 0.74,
    lightRimColor: "#7dcfff",
    lightRimInt: 0.42,
  },
  nord: {
    id: "nord",
    name: "Nord Polar",
    mode: "dark",
    bgDeep: "#242933",
    bgBase: "#2e3440",
    bgSurface: "#3b4252",
    bgHover: "#434c5e",
    border: "#4c566a",
    text: "#eceff4",
    textSub: "#d8dee9",
    textMuted: "#9aa5b8",
    accent: "#88c0d0",
    accentFg: "#1d222b",
    stageTop: "#3b4455",
    stageMid: "#2e3440",
    stageBottom: "#212630",
    lightKeyColor: "#fafcff",
    lightKeyInt: 1.30,
    lightAmbColor: "#dce6f2",
    lightAmbInt: 0.76,
    lightRimColor: "#88c0d0",
    lightRimInt: 0.40,
  },
  rose_pine: {
    id: "rose_pine",
    name: "Rosé Pine",
    mode: "dark",
    bgDeep: "#191724",
    bgBase: "#1f1d2e",
    bgSurface: "#26233a",
    bgHover: "#312d4a",
    border: "#403d52",
    text: "#e0def4",
    textSub: "#b8b4d0",
    textMuted: "#817c9c",
    accent: "#ebbcba",
    accentFg: "#191724",
    stageTop: "#322b44",
    stageMid: "#211d30",
    stageBottom: "#14121d",
    lightKeyColor: "#fff8f8",
    lightKeyInt: 1.28,
    lightAmbColor: "#ebddec",
    lightAmbInt: 0.74,
    lightRimColor: "#ebbcba",
    lightRimInt: 0.44,
  },
  gruvbox_dark: {
    id: "gruvbox_dark",
    name: "Gruvbox Warm",
    mode: "dark",
    bgDeep: "#1d2021",
    bgBase: "#282828",
    bgSurface: "#32302f",
    bgHover: "#3c3836",
    border: "#504945",
    text: "#ebdbb2",
    textSub: "#d5c4a1",
    textMuted: "#a89984",
    accent: "#fabd2f",
    accentFg: "#1d2021",
    stageTop: "#3e3730",
    stageMid: "#282725",
    stageBottom: "#1a1918",
    lightKeyColor: "#fff8eb",
    lightKeyInt: 1.28,
    lightAmbColor: "#efe1ca",
    lightAmbInt: 0.74,
    lightRimColor: "#fabd2f",
    lightRimInt: 0.40,
  },
  everforest: {
    id: "everforest",
    name: "Everforest Sage",
    mode: "dark",
    bgDeep: "#232a2e",
    bgBase: "#2d353b",
    bgSurface: "#343f44",
    bgHover: "#3d484d",
    border: "#4f585e",
    text: "#d3c6aa",
    textSub: "#b5bfa8",
    textMuted: "#859289",
    accent: "#a7c080",
    accentFg: "#1e2428",
    stageTop: "#394642",
    stageMid: "#2c3539",
    stageBottom: "#1e2528",
    lightKeyColor: "#fafbf6",
    lightKeyInt: 1.28,
    lightAmbColor: "#dfeadb",
    lightAmbInt: 0.75,
    lightRimColor: "#a7c080",
    lightRimInt: 0.38,
  },
  solarized_dark: {
    id: "solarized_dark",
    name: "Solarized Teal",
    mode: "dark",
    bgDeep: "#002b36",
    bgBase: "#073642",
    bgSurface: "#0b414f",
    bgHover: "#134e5e",
    border: "#1f5a69",
    text: "#eee8d5",
    textSub: "#b9c5c7",
    textMuted: "#839496",
    accent: "#2aa198",
    accentFg: "#00232c",
    stageTop: "#0e4d5c",
    stageMid: "#06333e",
    stageBottom: "#00212a",
    lightKeyColor: "#fafefc",
    lightKeyInt: 1.28,
    lightAmbColor: "#d5e9ea",
    lightAmbInt: 0.74,
    lightRimColor: "#2aa198",
    lightRimInt: 0.40,
  },
  catppuccin_latte: {
    id: "catppuccin_latte",
    name: "Catppuccin Latte",
    mode: "light",
    bgDeep: "#e6e9ef",
    bgBase: "#eff1f5",
    bgSurface: "#ffffff",
    bgHover: "#dce0e8",
    border: "#ccd0da",
    text: "#4c4f69",
    textSub: "#5c5f77",
    textMuted: "#7c7f93",
    accent: "#1e66f5",
    accentFg: "#ffffff",
    stageTop: "#ffffff",
    stageMid: "#ebeef5",
    stageBottom: "#d7dce6",
    lightKeyColor: "#fffdf9",
    lightKeyInt: 1.36,
    lightAmbColor: "#eff3fb",
    lightAmbInt: 0.84,
    lightRimColor: "#93b4f8",
    lightRimInt: 0.34,
  },
};

export function createThemeConfig(presetId = "catppuccin_mocha") {
  const p = THEME_PRESETS[presetId] || THEME_PRESETS.catppuccin_mocha;
  return {
    presetId: p.id,
    bgStyle: "gradient", // gradient | solid | image
    accentOverride: "",
    customStageColor: "",
    customImageUrl: "",
    customImagePath: "",
    customImageName: "",
    blendMode: "normal",
    imageOpacity: 0.90,
    imageBlur: 0,
    syncStageLights: true,
    perfMode: "auto", // auto | quality | eco
  };
}

export function mergeThemeConfig(saved) {
  const base = createThemeConfig(saved?.presetId || "catppuccin_mocha");
  if (!saved || typeof saved !== "object") return base;
  return { ...base, ...saved };
}

function hexToRgbTuple(hex) {
  const m = String(hex || "").trim().match(/^#?([0-9a-f]{6}|[0-9a-f]{3})$/i);
  if (!m) return [203, 166, 247];
  let h = m[1];
  if (h.length === 3) h = h[0] + h[0] + h[1] + h[1] + h[2] + h[2];
  return [
    parseInt(h.slice(0, 2), 16),
    parseInt(h.slice(2, 4), 16),
    parseInt(h.slice(4, 6), 16),
  ];
}

function rgba(hex, a) {
  const [r, g, b] = hexToRgbTuple(hex);
  return `rgba(${r}, ${g}, ${b}, ${Math.max(0, Math.min(1, a)).toFixed(3)})`;
}

export function buildStageBackground(cfg, preset = null) {
  const p = preset || THEME_PRESETS[cfg?.presetId] || THEME_PRESETS.catppuccin_mocha;
  if (cfg?.customStageColor) {
    return cfg.bgStyle === "solid"
      ? cfg.customStageColor
      : `radial-gradient(ellipse 80% 70% at 50% 42%, ${cfg.customStageColor} 0%, ${p.stageMid} 58%, ${p.stageBottom} 100%)`;
  }
  if (cfg?.bgStyle === "solid") {
    return p.stageMid;
  }
  return `radial-gradient(ellipse 80% 70% at 50% 42%, ${p.stageTop} 0%, ${p.stageMid} 58%, ${p.stageBottom} 100%)`;
}

export function applyThemeToDom(cfg, lights = null, isSoftwareGpu = false) {
  const p = THEME_PRESETS[cfg?.presetId] || THEME_PRESETS.catppuccin_mocha;
  const accent = cfg?.accentOverride || p.accent;
  const isLight = p.mode === "light";
  const eco = cfg?.perfMode === "eco" || (cfg?.perfMode === "auto" && isSoftwareGpu);
  const root = document.documentElement;

  root.dataset.theme = p.id;
  root.dataset.themeMode = isLight ? "light" : "dark";
  root.dataset.perfTier = eco ? "eco" : "quality";

  root.style.setProperty("--bg-deep", p.bgDeep);
  root.style.setProperty("--bg-base", p.bgBase);
  root.style.setProperty("--bg-surface", p.bgSurface);
  root.style.setProperty("--bg-hover", p.bgHover);
  root.style.setProperty("--border", p.border);
  root.style.setProperty("--text-main", p.text);
  root.style.setProperty("--text-sub", p.textSub);
  root.style.setProperty("--text-muted", p.textMuted);

  root.style.setProperty("--accent", accent);
  root.style.setProperty("--accent-fg", p.accentFg);
  root.style.setProperty("--accent-soft", rgba(accent, isLight ? 0.12 : 0.16));
  root.style.setProperty("--accent-border", rgba(accent, isLight ? 0.45 : 0.50));
  root.style.setProperty("--chrome-bg", rgba(p.bgDeep, 0.94));
  root.style.setProperty("--bubble-ai-bg", p.bgSurface);
  root.style.setProperty("--bubble-user-bg", rgba(accent, isLight ? 0.11 : 0.14));
  root.style.setProperty("--bubble-user-border", rgba(accent, 0.30));

  root.style.setProperty("--stage-bg", buildStageBackground(cfg, p));
  root.style.setProperty("--vignette-edge", isLight ? "rgba(80, 86, 108, 0.14)" : "rgba(0, 0, 0, 0.36)");
  root.style.setProperty("--aura-color", rgba(accent, isLight ? 0.08 : 0.12));

  const photoEl = document.getElementById("stage-photo");
  if (photoEl) {
    const imgUrl = (cfg?.customImageUrl || "").trim();
    const useImg = Boolean(imgUrl) && cfg?.bgStyle === "image";
    if (useImg && imgUrl) {
      photoEl.style.backgroundImage = `url("${imgUrl.replace(/"/g, "%22")}")`;
      photoEl.style.opacity = String(Math.max(0, Math.min(1, Number(cfg.imageOpacity ?? 0.90))));
      photoEl.style.mixBlendMode = cfg.blendMode || "normal";
      const blurPx = eco ? 0 : Math.max(0, Number(cfg.imageBlur || 0));
      photoEl.style.filter = blurPx > 0 ? `blur(${blurPx}px)` : "none";
      photoEl.hidden = false;
    } else {
      photoEl.style.backgroundImage = "none";
      photoEl.hidden = true;
    }
  }

  if (lights && cfg?.syncStageLights !== false) {
    if (lights.keyLight) {
      lights.keyLight.color.set(p.lightKeyColor);
      lights.keyLight.intensity = p.lightKeyInt;
    }
    if (lights.ambLight) {
      lights.ambLight.color.set(p.lightAmbColor);
      lights.ambLight.intensity = p.lightAmbInt;
    }
    if (lights.rimLight) {
      lights.rimLight.color.set(p.lightRimColor);
      lights.rimLight.intensity = p.lightRimInt;
    }
  }
}
