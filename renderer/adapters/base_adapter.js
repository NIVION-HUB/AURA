// Abstract AvatarAdapter contract implemented by VRM, GLB, Live2D, and 2D PNG adapters.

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
      textures_resized: 0,
    };
    this.rigCalibration = null;
  }

  async load(_url, _scene, _context) {
    throw new Error("load() not implemented");
  }

  setRigCalibration(cal) {
    this.rigCalibration = cal || null;
  }

  setTalkingPoseObj(_pose0, _clip) {}

  getBoneWorldPositions() {
    return [];
  }

  getBoneObject(_boneId) {
    return null;
  }

  getCustomParams() {
    return [];
  }

  setCustomParam(_id, _val) {}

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
