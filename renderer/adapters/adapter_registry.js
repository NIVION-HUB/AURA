// Auto-selects the appropriate 2D/3D avatar adapter and manages clean disposal on swap.
import { VrmAvatarAdapter } from "./vrm_adapter.js";
import { GlbAvatarAdapter } from "./glb_adapter.js";
import { Live2DAdapter } from "./live2d_adapter.js";
import { PngSpriteAdapter } from "./png_adapter.js";

export function detectAdapterType(urlOrName) {
  const low = String(urlOrName || "").toLowerCase().split("?")[0];
  if (low.endsWith(".vrm") || low === "/model.vrm") return "vrm";
  if (low.endsWith(".glb") || low.endsWith(".gltf")) return "glb";
  if (low.endsWith(".model3.json")) return "live2d";
  if (low.endsWith(".aura2d.json") || low.endsWith(".png") || low.endsWith(".webp") || low.endsWith(".jpg")) return "png";
  return "vrm";
}

export class AdapterRegistry {
  constructor() {
    this.current = null;
  }

  async loadAvatar(url, scene, context = {}) {
    const kind = context.forceKind || detectAdapterType(context.fileName || url);
    if (this.current) {
      try { this.current.dispose(scene); } catch {}
      this.current = null;
    }
    let adapter;
    if (kind === "glb") adapter = new GlbAvatarAdapter();
    else if (kind === "live2d") adapter = new Live2DAdapter();
    else if (kind === "png") adapter = new PngSpriteAdapter();
    else adapter = new VrmAvatarAdapter();

    await adapter.load(url, scene, context);
    this.current = adapter;
    return adapter;
  }
}
