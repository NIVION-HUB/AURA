use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::fs;
use std::path::Path;

pub const FIXED_BONE_IDS: &[&str] = &[
    "hips", "spine", "chest", "upperChest", "neck", "head",
    "leftShoulder", "leftUpperArm", "leftLowerArm", "leftHand",
    "rightShoulder", "rightUpperArm", "rightLowerArm", "rightHand",
    "leftUpperLeg", "leftLowerLeg", "leftFoot", "leftToes",
    "rightUpperLeg", "rightLowerLeg", "rightFoot", "rightToes",
];

fn bone_limits(bone_id: &str) -> [[f32; 2]; 3] {
    match bone_id {
        "hips" => [[-35., 35.], [-45., 45.], [-25., 25.]],
        "spine" => [[-25., 35.], [-30., 30.], [-20., 20.]],
        "chest" => [[-20., 30.], [-25., 25.], [-18., 18.]],
        "upperChest" => [[-18., 25.], [-20., 20.], [-15., 15.]],
        "neck" => [[-30., 35.], [-45., 45.], [-25., 25.]],
        "head" => [[-32., 35.], [-55., 55.], [-28., 28.]],
        "leftShoulder" => [[-20., 20.], [-20., 20.], [-28., 20.]],
        "leftUpperArm" => [[-95., 75.], [-60., 60.], [-85., 92.]],
        "leftLowerArm" => [[-60., 45.], [-85., 95.], [-145., 20.]],
        "leftHand" => [[-50., 50.], [-40., 40.], [-45., 45.]],
        "rightShoulder" => [[-20., 20.], [-20., 20.], [-20., 28.]],
        "rightUpperArm" => [[-95., 75.], [-60., 60.], [-92., 85.]],
        "rightLowerArm" => [[-60., 45.], [-95., 85.], [-20., 145.]],
        "rightHand" => [[-50., 50.], [-40., 40.], [-45., 45.]],
        "leftUpperLeg" | "rightUpperLeg" => [[-95., 45.], [-40., 40.], [-35., 35.]],
        "leftLowerLeg" | "rightLowerLeg" => [[-10., 120.], [-15., 15.], [-10., 10.]],
        "leftFoot" | "rightFoot" => [[-40., 45.], [-25., 25.], [-20., 20.]],
        "leftToes" | "rightToes" => [[-35., 35.], [-10., 10.], [-10., 10.]],
        _ => [[-90., 90.], [-90., 90.], [-90., 90.]],
    }
}

pub fn clamp_bone_deg(bone_id: &str, xyz: [f32; 3]) -> [f32; 3] {
    let lim = bone_limits(bone_id);
    [
        xyz[0].clamp(lim[0][0], lim[0][1]),
        xyz[1].clamp(lim[1][0], lim[1][1]),
        xyz[2].clamp(lim[2][0], lim[2][1]),
    ]
}

pub fn euler_xyz_deg_to_quat(deg: [f32; 3]) -> [f32; 4] {
    let (rx, ry, rz) = (deg[0].to_radians() * 0.5, deg[1].to_radians() * 0.5, deg[2].to_radians() * 0.5);
    let (s1, c1) = rx.sin_cos();
    let (s2, c2) = ry.sin_cos();
    let (s3, c3) = rz.sin_cos();
    [
        s1 * c2 * c3 + c1 * s2 * s3,
        c1 * s2 * c3 - s1 * c2 * s3,
        c1 * c2 * s3 + s1 * s2 * c3,
        c1 * c2 * c3 - s1 * s2 * s3,
    ]
}

pub fn quat_to_euler_xyz_deg(q: [f32; 4]) -> [f32; 3] {
    let norm = (q[0] * q[0] + q[1] * q[1] + q[2] * q[2] + q[3] * q[3]).sqrt();
    let (x, y, z, w) = if norm > 1e-8 {
        (q[0] / norm, q[1] / norm, q[2] / norm, q[3] / norm)
    } else {
        (0.0, 0.0, 0.0, 1.0)
    };
    let (xx, yy, zz) = (x * x, y * y, z * z);
    let (xy, xz, yz) = (x * y, x * z, y * z);
    let (wx, wy, wz) = (w * x, w * y, w * z);

    let m02 = 2.0 * (xz + wy);
    let m12 = 2.0 * (yz - wx);
    let m22 = 1.0 - 2.0 * (xx + yy);
    let m01 = 2.0 * (xy - wz);
    let m00 = 1.0 - 2.0 * (yy + zz);

    let sy = m02.clamp(-1.0, 1.0);
    let ey = sy.asin();
    let (ex, ez) = if m02.abs() < 0.999999 {
        ((-m12).atan2(m22), (-m01).atan2(m00))
    } else {
        let m21 = 2.0 * (yz + wx);
        let m11 = 1.0 - 2.0 * (xx + zz);
        (m21.atan2(m11), 0.0)
    };
    [ex.to_degrees(), ey.to_degrees(), ez.to_degrees()]
}

#[derive(Debug, Deserialize)]
struct GltfAccessor {
    #[serde(rename = "bufferView")]
    buffer_view: usize,
    #[serde(rename = "byteOffset", default)]
    byte_offset: usize,
    #[serde(default)]
    count: usize,
}

#[derive(Debug, Deserialize)]
struct GltfBufferView {
    #[serde(rename = "byteOffset", default)]
    byte_offset: usize,
    #[serde(rename = "byteStride")]
    byte_stride: Option<usize>,
}

/// Parse full multi-keyframe VRM 1.0 VRMA clip PLUS frame-0 pose dictionary from raw .vrma GLB bytes.
/// Supports looping full talking choreography instead of freezing on keyframe 0.
pub fn parse_vrma_clip_from_bytes(raw: &[u8]) -> Result<Value, String> {
    if raw.len() < 20 || &raw[0..4] != b"glTF" {
        return Err("Not a valid GLB/VRMA binary.".to_string());
    }
    let jlen = u32::from_le_bytes(raw[12..16].try_into().unwrap()) as usize;
    if &raw[16..20] != b"JSON" || raw.len() < 20 + jlen + 8 {
        return Err("Missing JSON chunk in VRMA.".to_string());
    }
    let gltf: Value = serde_json::from_slice(&raw[20..20 + jlen]).map_err(|e| e.to_string())?;
    let bin_off = 20 + jlen;
    let blen = u32::from_le_bytes(raw[bin_off..bin_off + 4].try_into().unwrap()) as usize;
    let bin_start = bin_off + 8;
    if raw.len() < bin_start + blen {
        return Err("Truncated BIN chunk in VRMA.".to_string());
    }
    let bin_data = &raw[bin_start..bin_start + blen];

    let accessors: Vec<GltfAccessor> = serde_json::from_value(gltf["accessors"].clone()).unwrap_or_default();
    let views: Vec<GltfBufferView> = serde_json::from_value(gltf["bufferViews"].clone()).unwrap_or_default();

    let mut node_to_bone: HashMap<usize, String> = HashMap::new();
    if let Some(hb) = gltf["extensions"]["VRMC_vrm_animation"]["humanoid"]["humanBones"].as_object() {
        for (bname, info) in hb {
            if let Some(nid) = info["node"].as_u64() {
                node_to_bone.insert(nid as usize, bname.clone());
            }
        }
    }

    let anims = gltf["animations"].as_array().ok_or("No animations in VRMA")?;
    let anim = anims.first().ok_or("Empty animations array")?;
    let samplers = anim["samplers"].as_array().ok_or("No samplers in VRMA")?;
    let channels = anim["channels"].as_array().ok_or("No channels in VRMA")?;

    let mut pose0 = serde_json::Map::new();
    let mut tracks = serde_json::Map::new();
    let mut max_dur = 0.0f32;

    for ch in channels {
        let path = ch["target"]["path"].as_str().unwrap_or("");
        if path != "rotation" {
            continue;
        }
        let Some(node_id) = ch["target"]["node"].as_u64().map(|n| n as usize) else { continue };
        let Some(bone_id) = node_to_bone.get(&node_id).filter(|b| FIXED_BONE_IDS.contains(&b.as_str())) else { continue };
        let Some(samp_idx) = ch["sampler"].as_u64().map(|s| s as usize) else { continue };
        let Some(samp) = samplers.get(samp_idx) else { continue };

        let in_idx = samp["input"].as_u64().unwrap_or(usize::MAX as u64) as usize;
        let out_idx = samp["output"].as_u64().unwrap_or(usize::MAX as u64) as usize;

        let mut times = Vec::<f32>::new();
        if let Some(in_acc) = accessors.get(in_idx) {
            if let Some(in_bv) = views.get(in_acc.buffer_view) {
                let stride = in_bv.byte_stride.unwrap_or(4).max(4);
                let base = in_bv.byte_offset + in_acc.byte_offset;
                for i in 0..in_acc.count.max(1) {
                    let off = base + i * stride;
                    if off + 4 <= bin_data.len() {
                        let t = f32::from_le_bytes(bin_data[off..off + 4].try_into().unwrap());
                        max_dur = max_dur.max(t);
                        times.push(t);
                    }
                }
            }
        }

        if let Some(out_acc) = accessors.get(out_idx) {
            if let Some(out_bv) = views.get(out_acc.buffer_view) {
                let stride = out_bv.byte_stride.unwrap_or(16).max(16);
                let base = out_bv.byte_offset + out_acc.byte_offset;
                let mut quats = Vec::<[f32; 4]>::new();
                for i in 0..out_acc.count.max(1) {
                    let off = base + i * stride;
                    if off + 16 <= bin_data.len() {
                        let qx = f32::from_le_bytes(bin_data[off..off + 4].try_into().unwrap());
                        let qy = f32::from_le_bytes(bin_data[off + 4..off + 8].try_into().unwrap());
                        let qz = f32::from_le_bytes(bin_data[off + 8..off + 12].try_into().unwrap());
                        let qw = f32::from_le_bytes(bin_data[off + 12..off + 16].try_into().unwrap());
                        quats.push([qx, qy, qz, qw]);
                    }
                }
                if let Some(first_q) = quats.first() {
                    pose0.insert(bone_id.clone(), json!(first_q));
                    if times.len() != quats.len() {
                        times = (0..quats.len()).map(|i| i as f32 * 0.0333).collect();
                    }
                    tracks.insert(
                        bone_id.clone(),
                        json!({
                            "times": times,
                            "quats": quats,
                        }),
                    );
                }
            }
        }
    }

    Ok(json!({
        "pose": pose0,
        "clip": {
            "duration_sec": max_dur,
            "tracks": tracks,
        }
    }))
}

pub fn load_vrma_clip(path: &Path) -> Result<Value, String> {
    let raw = fs::read(path).map_err(|e| format!("Read VRMA failed: {e}"))?;
    parse_vrma_clip_from_bytes(&raw)
}

/// Parse first-frame VRM 1.0 normalized [x,y,z,w] quaternions from raw .vrma GLB bytes.
/// Note: VrmAvatarAdapter on frontend automatically flips (-x, y, -z, w) ONLY for VRM 0.x.
pub fn parse_vrma_quats_from_bytes(raw: &[u8]) -> Result<HashMap<String, [f32; 4]>, String> {
    let clip = parse_vrma_clip_from_bytes(raw)?;
    let mut out = HashMap::new();
    if let Some(obj) = clip["pose"].as_object() {
        for (k, v) in obj {
            if let Ok(q) = serde_json::from_value::<[f32; 4]>(v.clone()) {
                out.insert(k.clone(), q);
            }
        }
    }
    Ok(out)
}

pub fn load_vrma_quats(path: &Path) -> Result<HashMap<String, [f32; 4]>, String> {
    let raw = fs::read(path).map_err(|e| format!("Read VRMA failed: {e}"))?;
    parse_vrma_quats_from_bytes(&raw)
}

pub fn import_vrm_pose_json(raw: &Value) -> HashMap<String, [f32; 3]> {
    let mut out = HashMap::new();
    for &bid in FIXED_BONE_IDS {
        out.insert(bid.to_string(), [0.0, 0.0, 0.0]);
    }
    if let Some(obj) = raw.as_object() {
        for &bid in FIXED_BONE_IDS {
            if let Some(entry) = obj.get(bid) {
                if let Some(rot) = entry.get("rotation").and_then(|v| v.as_array()) {
                    if rot.len() == 4 {
                        let q = [
                            rot[0].as_f64().unwrap_or(0.0) as f32,
                            rot[1].as_f64().unwrap_or(0.0) as f32,
                            rot[2].as_f64().unwrap_or(0.0) as f32,
                            rot[3].as_f64().unwrap_or(1.0) as f32,
                        ];
                        out.insert(bid.to_string(), clamp_bone_deg(bid, quat_to_euler_xyz_deg(q)));
                    }
                } else if let Some(arr) = entry.as_array() {
                    if arr.len() == 3 {
                        let d = [
                            arr[0].as_f64().unwrap_or(0.0) as f32,
                            arr[1].as_f64().unwrap_or(0.0) as f32,
                            arr[2].as_f64().unwrap_or(0.0) as f32,
                        ];
                        out.insert(bid.to_string(), clamp_bone_deg(bid, d));
                    }
                }
            }
        }
    }
    out
}

pub fn export_vrm_pose_json(pose_deg: &HashMap<String, [f32; 3]>, out_path: &Path) -> Result<(), String> {
    let mut map = serde_json::Map::new();
    for &bid in FIXED_BONE_IDS {
        let vals = clamp_bone_deg(bid, pose_deg.get(bid).copied().unwrap_or([0.0, 0.0, 0.0]));
        if vals.iter().any(|v| v.abs() > 0.01) {
            let q = euler_xyz_deg_to_quat(vals);
            map.insert(bid.to_string(), json!({ "rotation": q }));
        }
    }
    if let Some(p) = out_path.parent() {
        let _ = fs::create_dir_all(p);
    }
    let body = serde_json::to_string_pretty(&Value::Object(map)).map_err(|e| e.to_string())?;
    fs::write(out_path, body).map_err(|e| e.to_string())
}
