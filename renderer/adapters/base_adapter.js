// Abstract AvatarAdapter contract implemented by VRM, GLB, Live2D, and PNG adapters.

export class BaseAvatarAdapter {
  constructor() {
    this.capabilities = {
      format: "unknown",
      spec_version: "",
      name: "Avatar",
      bones: [],
      expressions: [],
      spring_joints: 0,
      has_arkit52: false,
      has_vrm_presets: false,
      live2d_params: [],
    };
  }

  async load(_url, _scene, _context) {
    throw new Error("load() not implemented");
  }

  getCapabilities() {
    return this.capabilities;
  }

  getFramingAnchors() {
    return {
      target: { x: 0, y: 1.31, z: 0 },
      camPos: { x: 0, y: 1.36, z: 1.95 },
      framing: { head_y: 1.42, chest_y: 1.10, cam_z: 1.95, target_y: 1.31 },
    };
  }

  applyFrame(_frame, _nowSec, _dt, _context) {}

  setJiggleStrength(_strength) {}

  dispose(_scene) {}
}
