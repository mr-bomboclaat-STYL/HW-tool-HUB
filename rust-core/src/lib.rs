pub mod gerber;
pub mod excellon;
pub mod geometry;

use wasm_bindgen::prelude::*;

#[wasm_bindgen(start)]
pub fn init() {
    #[cfg(feature = "console_error_panic_hook")]
    console_error_panic_hook::set_once();
}

#[wasm_bindgen]
pub fn parse_gerber(text: &str) -> JsValue {
    let layer = gerber::parse(text);
    serde_wasm_bindgen::to_value(&layer).unwrap_or(JsValue::NULL)
}

#[wasm_bindgen]
pub fn parse_excellon(text: &str) -> JsValue {
    let result = excellon::parse(text);
    serde_wasm_bindgen::to_value(&result).unwrap_or(JsValue::NULL)
}

/// Generate 3D mesh from parsed Gerber layer data.
/// Returns { positions: Float32Array, normals: Float32Array, indices: Uint32Array }
#[wasm_bindgen]
pub fn generate_pcb_mesh(layers_json: &str, stackup_json: &str) -> JsValue {
    let layers: Vec<gerber::Layer> = serde_json::from_str(layers_json).unwrap_or_default();
    let stackup: geometry::Stackup = serde_json::from_str(stackup_json).unwrap_or_default();
    let mesh = geometry::generate_mesh(&layers, &stackup);
    serde_wasm_bindgen::to_value(&mesh).unwrap_or(JsValue::NULL)
}
