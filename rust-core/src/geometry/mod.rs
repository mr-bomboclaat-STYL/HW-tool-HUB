use serde::{Deserialize, Serialize};
use crate::gerber::{Layer, GerberObject, Aperture};

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct StackupLayer {
    pub name: String,
    pub thickness: f64,
    pub z_offset: f64,
    pub layer_type: String, // copper, mask, silk, substrate, paste
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct Stackup {
    pub layers: Vec<StackupLayer>,
    pub board_thickness: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct Mesh3D {
    pub positions: Vec<f32>,
    pub normals: Vec<f32>,
    pub indices: Vec<u32>,
    pub layer_ranges: Vec<MeshRange>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MeshRange {
    pub name: String,
    pub layer_type: String,
    pub start_index: u32,
    pub count: u32,
    pub z_offset: f32,
    pub thickness: f32,
}

pub fn generate_mesh(layers: &[Layer], stackup: &Stackup) -> Mesh3D {
    let mut mesh = Mesh3D::default();

    for (i, sl) in stackup.layers.iter().enumerate() {
        let gerber_layer = layers.get(i);
        let start = mesh.indices.len() as u32;

        match sl.layer_type.as_str() {
            "copper" => {
                if let Some(layer) = gerber_layer {
                    extrude_copper_layer(&mut mesh, layer, sl.z_offset as f32, sl.thickness as f32);
                }
            }
            "substrate" => {
                if let Some(layer) = layers.first() {
                    extrude_board_outline(&mut mesh, layer, sl.z_offset as f32, sl.thickness as f32);
                }
            }
            "mask" => {
                if let Some(layer) = gerber_layer {
                    extrude_copper_layer(&mut mesh, layer, sl.z_offset as f32, sl.thickness as f32);
                }
            }
            "silk" => {
                if let Some(layer) = gerber_layer {
                    extrude_copper_layer(&mut mesh, layer, sl.z_offset as f32, sl.thickness as f32);
                }
            }
            _ => {}
        }

        let count = mesh.indices.len() as u32 - start;
        mesh.layer_ranges.push(MeshRange {
            name: sl.name.clone(),
            layer_type: sl.layer_type.clone(),
            start_index: start,
            count,
            z_offset: sl.z_offset as f32,
            thickness: sl.thickness as f32,
        });
    }

    mesh
}

fn extrude_copper_layer(mesh: &mut Mesh3D, layer: &Layer, z: f32, thickness: f32) {
    for obj in &layer.objects {
        match obj {
            GerberObject::Line { x1, y1, x2, y2, aperture, .. } => {
                if let Some(ap) = layer.apertures.get(aperture) {
                    let width = ap_width(ap) as f32;
                    extrude_trace(mesh, *x1 as f32, *y1 as f32, *x2 as f32, *y2 as f32, width, z, thickness);
                }
            }
            GerberObject::Flash { x, y, aperture, .. } => {
                if let Some(ap) = layer.apertures.get(aperture) {
                    extrude_pad(mesh, *x as f32, *y as f32, ap, z, thickness);
                }
            }
            GerberObject::Region { points, .. } => {
                extrude_region(mesh, points, z, thickness);
            }
            GerberObject::Arc { x1, y1, x2, y2, aperture, .. } => {
                if let Some(ap) = layer.apertures.get(aperture) {
                    let width = ap_width(ap) as f32;
                    extrude_trace(mesh, *x1 as f32, *y1 as f32, *x2 as f32, *y2 as f32, width, z, thickness);
                }
            }
        }
    }
}

fn ap_width(ap: &Aperture) -> f64 {
    match ap.shape.as_str() {
        "C" => ap.params.first().copied().unwrap_or(0.0),
        "R" | "O" => ap.params.first().copied().unwrap_or(0.0).max(ap.params.get(1).copied().unwrap_or(0.0)),
        _ => 0.1,
    }
}

fn extrude_trace(mesh: &mut Mesh3D, x1: f32, y1: f32, x2: f32, y2: f32, width: f32, z: f32, thickness: f32) {
    let dx = x2 - x1;
    let dy = y2 - y1;
    let len = (dx * dx + dy * dy).sqrt();
    if len < 1e-6 { return; }
    let nx = -dy / len * width * 0.5;
    let ny = dx / len * width * 0.5;

    let base = mesh.positions.len() as u32 / 3;
    let z_top = z + thickness;

    // 8 vertices: 4 bottom + 4 top
    let corners = [
        (x1 + nx, y1 + ny), (x2 + nx, y2 + ny),
        (x2 - nx, y2 - ny), (x1 - nx, y1 - ny),
    ];

    for &(cx, cy) in &corners {
        mesh.positions.extend_from_slice(&[cx, cy, z]);
        mesh.normals.extend_from_slice(&[0.0, 0.0, -1.0]);
    }
    for &(cx, cy) in &corners {
        mesh.positions.extend_from_slice(&[cx, cy, z_top]);
        mesh.normals.extend_from_slice(&[0.0, 0.0, 1.0]);
    }

    // Bottom face
    mesh.indices.extend_from_slice(&[base, base + 2, base + 1, base, base + 3, base + 2]);
    // Top face
    let t = base + 4;
    mesh.indices.extend_from_slice(&[t, t + 1, t + 2, t, t + 2, t + 3]);
    // Side faces
    for i in 0..4u32 {
        let j = (i + 1) % 4;
        let b0 = base + i; let b1 = base + j;
        let t0 = base + 4 + i; let t1 = base + 4 + j;
        mesh.indices.extend_from_slice(&[b0, b1, t1, b0, t1, t0]);
    }
}

fn extrude_pad(mesh: &mut Mesh3D, x: f32, y: f32, ap: &Aperture, z: f32, thickness: f32) {
    match ap.shape.as_str() {
        "C" => {
            let r = ap.params.first().copied().unwrap_or(0.0) as f32 / 2.0;
            extrude_circle(mesh, x, y, r, z, thickness, 16);
        }
        "R" => {
            let w = ap.params.first().copied().unwrap_or(0.0) as f32 / 2.0;
            let h = ap.params.get(1).copied().unwrap_or(0.0) as f32 / 2.0;
            extrude_rect(mesh, x, y, w, h, z, thickness);
        }
        "O" => {
            let w = ap.params.first().copied().unwrap_or(0.0) as f32 / 2.0;
            let h = ap.params.get(1).copied().unwrap_or(0.0) as f32 / 2.0;
            extrude_rect(mesh, x, y, w, h, z, thickness);
        }
        _ => {}
    }
}

fn extrude_circle(mesh: &mut Mesh3D, cx: f32, cy: f32, r: f32, z: f32, thickness: f32, segments: u32) {
    let base = mesh.positions.len() as u32 / 3;
    let z_top = z + thickness;

    // Center bottom + center top
    mesh.positions.extend_from_slice(&[cx, cy, z]);
    mesh.normals.extend_from_slice(&[0.0, 0.0, -1.0]);
    mesh.positions.extend_from_slice(&[cx, cy, z_top]);
    mesh.normals.extend_from_slice(&[0.0, 0.0, 1.0]);

    for i in 0..segments {
        let angle = 2.0 * std::f32::consts::PI * i as f32 / segments as f32;
        let px = cx + r * angle.cos();
        let py = cy + r * angle.sin();
        // Bottom rim vertex
        mesh.positions.extend_from_slice(&[px, py, z]);
        mesh.normals.extend_from_slice(&[0.0, 0.0, -1.0]);
        // Top rim vertex
        mesh.positions.extend_from_slice(&[px, py, z_top]);
        mesh.normals.extend_from_slice(&[0.0, 0.0, 1.0]);
    }

    for i in 0..segments {
        let j = (i + 1) % segments;
        let bi = base + 2 + i * 2;
        let bj = base + 2 + j * 2;
        // Bottom fan
        mesh.indices.extend_from_slice(&[base, bj, bi]);
        // Top fan
        mesh.indices.extend_from_slice(&[base + 1, bi + 1, bj + 1]);
        // Side quad
        mesh.indices.extend_from_slice(&[bi, bj, bj + 1, bi, bj + 1, bi + 1]);
    }
}

fn extrude_rect(mesh: &mut Mesh3D, cx: f32, cy: f32, hw: f32, hh: f32, z: f32, thickness: f32) {
    let base = mesh.positions.len() as u32 / 3;
    let z_top = z + thickness;
    let corners = [
        (cx - hw, cy - hh), (cx + hw, cy - hh),
        (cx + hw, cy + hh), (cx - hw, cy + hh),
    ];

    for &(px, py) in &corners {
        mesh.positions.extend_from_slice(&[px, py, z]);
        mesh.normals.extend_from_slice(&[0.0, 0.0, -1.0]);
    }
    for &(px, py) in &corners {
        mesh.positions.extend_from_slice(&[px, py, z_top]);
        mesh.normals.extend_from_slice(&[0.0, 0.0, 1.0]);
    }

    mesh.indices.extend_from_slice(&[base, base + 2, base + 1, base, base + 3, base + 2]);
    let t = base + 4;
    mesh.indices.extend_from_slice(&[t, t + 1, t + 2, t, t + 2, t + 3]);
    for i in 0..4u32 {
        let j = (i + 1) % 4;
        mesh.indices.extend_from_slice(&[base + i, base + j, t + j, base + i, t + j, t + i]);
    }
}

fn extrude_region(mesh: &mut Mesh3D, points: &[crate::gerber::RegionPoint], z: f32, thickness: f32) {
    if points.len() < 3 { return; }
    // Simple ear-clipping for convex-ish regions
    let base = mesh.positions.len() as u32 / 3;
    let z_top = z + thickness;
    let n = points.len();

    for p in points {
        mesh.positions.extend_from_slice(&[p.x as f32, p.y as f32, z]);
        mesh.normals.extend_from_slice(&[0.0, 0.0, -1.0]);
    }
    for p in points {
        mesh.positions.extend_from_slice(&[p.x as f32, p.y as f32, z_top]);
        mesh.normals.extend_from_slice(&[0.0, 0.0, 1.0]);
    }

    // Fan triangulation (works for convex polygons; non-convex needs proper ear clipping)
    for i in 1..(n as u32 - 1) {
        mesh.indices.extend_from_slice(&[base, base + i + 1, base + i]);
        mesh.indices.extend_from_slice(&[base + n as u32, base + n as u32 + i, base + n as u32 + i + 1]);
    }
    // Side walls
    for i in 0..n as u32 {
        let j = (i + 1) % n as u32;
        mesh.indices.extend_from_slice(&[base + i, base + j, base + n as u32 + j, base + i, base + n as u32 + j, base + n as u32 + i]);
    }
}

fn extrude_board_outline(mesh: &mut Mesh3D, layer: &Layer, z: f32, thickness: f32) {
    // Board outline = bounding box extruded as substrate
    let b = &layer.bounds;
    let hw = (b.max_x - b.min_x) as f32 / 2.0;
    let hh = (b.max_y - b.min_y) as f32 / 2.0;
    let cx = (b.min_x + b.max_x) as f32 / 2.0;
    let cy = (b.min_y + b.max_y) as f32 / 2.0;
    extrude_rect(mesh, cx, cy, hw, hh, z, thickness);
}
