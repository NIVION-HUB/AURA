// Load-time GPU texture downscaler cutting WebView2 VRAM/USS by ~150-200 MB on 2K/4K models.
import * as THREE from "three";

const TEX_SLOTS = [
  "map",
  "shadeMultiplyTexture",
  "normalMap",
  "emissiveMap",
  "matcapTexture",
  "rimMultiplyTexture",
  "outlineWidthMultiplyTexture",
  "uvAnimationMaskTexture",
  "roughnessMap",
  "metalnessMap",
];

function resizeImageElement(img, maxDim) {
  const w = Number(img?.width || img?.videoWidth || 0);
  const h = Number(img?.height || img?.videoHeight || 0);
  if (!w || !h || (w <= maxDim && h <= maxDim)) return null;

  const scale = maxDim / Math.max(w, h);
  const nw = Math.max(16, Math.round(w * scale));
  const nh = Math.max(16, Math.round(h * scale));

  const cnv = typeof OffscreenCanvas !== "undefined"
    ? new OffscreenCanvas(nw, nh)
    : document.createElement("canvas");
  cnv.width = nw;
  cnv.height = nh;
  const ctx = cnv.getContext("2d");
  if (!ctx) return null;
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(img, 0, 0, nw, nh);
  return cnv;
}

export function compressSceneTextures(root, maxDim = 1024) {
  if (!root || !maxDim || maxDim >= 4096) return { resized: 0, total: 0 };
  const seen = new Set();
  let resized = 0;

  const processMat = (mat) => {
    if (!mat) return;
    for (const slot of TEX_SLOTS) {
      const tex = mat[slot];
      if (!tex || !tex.isTexture || seen.has(tex)) continue;
      seen.add(tex);
      try {
        const scaled = resizeImageElement(tex.image, maxDim);
        if (scaled) {
          if (typeof tex.image?.close === "function") {
            try { tex.image.close(); } catch {}
          }
          tex.image = scaled;
          tex.generateMipmaps = false;
          tex.minFilter = THREE.LinearFilter;
          tex.needsUpdate = true;
          resized++;
        }
      } catch {}
    }
  };

  root.traverse((obj) => {
    if (!obj.isMesh || !obj.material) return;
    const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
    for (const m of mats) processMat(m);
  });

  return { resized, total: seen.size };
}
