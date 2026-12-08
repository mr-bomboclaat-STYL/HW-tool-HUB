use serde::{Deserialize, Serialize};
use std::collections::HashMap;

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct Format {
    pub x: [u8; 2],
    pub y: [u8; 2],
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Aperture {
    pub shape: String,
    pub params: Vec<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "type")]
pub enum GerberObject {
    #[serde(rename = "line")]
    Line {
        x1: f64, y1: f64, x2: f64, y2: f64,
        aperture: String,
        polarity: String,
    },
    #[serde(rename = "arc")]
    Arc {
        x1: f64, y1: f64, x2: f64, y2: f64,
        cx: f64, cy: f64, cw: bool,
        aperture: String,
        polarity: String,
    },
    #[serde(rename = "flash")]
    Flash {
        x: f64, y: f64,
        aperture: String,
        polarity: String,
    },
    #[serde(rename = "region")]
    Region {
        polarity: String,
        points: Vec<RegionPoint>,
    },
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RegionPoint {
    pub x: f64,
    pub y: f64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub arc: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cx: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cy: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cw: Option<bool>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Bounds {
    #[serde(rename = "minX")]
    pub min_x: f64,
    #[serde(rename = "minY")]
    pub min_y: f64,
    #[serde(rename = "maxX")]
    pub max_x: f64,
    #[serde(rename = "maxY")]
    pub max_y: f64,
}

impl Default for Bounds {
    fn default() -> Self {
        Self { min_x: f64::INFINITY, min_y: f64::INFINITY, max_x: f64::NEG_INFINITY, max_y: f64::NEG_INFINITY }
    }
}

impl Bounds {
    fn update(&mut self, x: f64, y: f64, r: f64) {
        self.min_x = self.min_x.min(x - r);
        self.min_y = self.min_y.min(y - r);
        self.max_x = self.max_x.max(x + r);
        self.max_y = self.max_y.max(y + r);
    }

    fn finalize(&mut self) {
        if !self.min_x.is_finite() {
            *self = Self { min_x: 0.0, min_y: 0.0, max_x: 100.0, max_y: 100.0 };
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct Layer {
    pub format: Format,
    pub unit: String,
    pub polarity: String,
    pub apertures: HashMap<String, Aperture>,
    pub objects: Vec<GerberObject>,
    pub bounds: Bounds,
    pub attributes: HashMap<String, String>,
}

fn coord(s: &str, fmt: [u8; 2]) -> f64 {
    let (neg, digits) = if s.starts_with('-') { (true, &s[1..]) } else { (false, s) };
    let total_len = (fmt[0] + fmt[1]) as usize;
    let padded = format!("{:0>width$}", digits, width = total_len);
    let val = padded.parse::<i64>().unwrap_or(0) as f64 / 10f64.powi(fmt[1] as i32);
    if neg { -val } else { val }
}

fn ap_radius(ap: &Aperture) -> f64 {
    match ap.shape.as_str() {
        "C" => ap.params.first().copied().unwrap_or(0.0) / 2.0,
        "R" | "O" => {
            let w = ap.params.first().copied().unwrap_or(0.0);
            let h = ap.params.get(1).copied().unwrap_or(0.0);
            w.max(h) / 2.0
        }
        "P" => ap.params.first().copied().unwrap_or(0.0) / 2.0,
        _ => 0.0,
    }
}

struct ParseState {
    x: f64,
    y: f64,
    current_ap: String,
    interp_mode: u8,
    region_mode: bool,
    region_poly: Vec<RegionPoint>,
    polarity: String,
}

pub fn parse(text: &str) -> Layer {
    let mut layer = Layer {
        format: Format { x: [2, 4], y: [2, 4] },
        unit: "mm".into(),
        polarity: "dark".into(),
        ..Default::default()
    };

    let mut st = ParseState {
        x: 0.0, y: 0.0,
        current_ap: String::new(),
        interp_mode: 1,
        region_mode: false,
        region_poly: Vec::new(),
        polarity: "dark".into(),
    };

    let text = text.replace("\r\n", "\n").replace('\r', "\n");
    let tokens: Vec<&str> = text.split(|c| c == '*' || c == '\n')
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .collect();

    // Pre-scan for unit commands
    for tok in &tokens {
        if *tok == "MOIN" { layer.unit = "inch".into(); }
        if *tok == "MOMM" { layer.unit = "mm".into(); }
    }

    for tok in &tokens {
        let line = *tok;

        // Format spec
        if line.starts_with("%FS") {
            if let Some(caps) = regex_lite(line, r"%FS[LT][AI]X(\d)(\d)Y(\d)(\d)") {
                layer.format.x = [caps[0].parse().unwrap_or(2), caps[1].parse().unwrap_or(4)];
                layer.format.y = [caps[2].parse().unwrap_or(2), caps[3].parse().unwrap_or(4)];
            }
            continue;
        }

        if line.starts_with("%MO") {
            layer.unit = if line.contains("MM") { "mm" } else { "inch" }.into();
            continue;
        }

        if line.starts_with("%IP") {
            layer.polarity = if line.contains("POS") { "dark" } else { "clear" }.into();
            continue;
        }

        if line.starts_with("%LP") {
            st.polarity = if line.chars().nth(3) == Some('D') { "dark" } else { "clear" }.into();
            continue;
        }

        // Aperture definition
        if line.starts_with("%ADD") || line.starts_with("%AD") {
            if let Some(caps) = regex_lite(line, r"%ADD?(\d+)([CROP])(?:,([^%]*))?") {
                let code = caps[0].to_string();
                let shape = caps[1].to_string();
                let params: Vec<f64> = caps.get(2)
                    .map(|s| s.split(|c| c == 'X' || c == 'x' || c == ',')
                        .filter_map(|v| v.parse().ok())
                        .collect())
                    .unwrap_or_default();
                layer.apertures.insert(code, Aperture { shape, params, name: None });
            } else if let Some(caps) = regex_lite(line, r"%ADD?(\d+)([A-Za-z_]\w*)(?:,([^%]*))?") {
                let code = caps[0].to_string();
                let macro_name = caps[1].to_string();
                let params: Vec<f64> = caps.get(2)
                    .map(|s| s.split(|c| c == 'X' || c == 'x' || c == ',')
                        .filter_map(|v| v.parse().ok())
                        .collect())
                    .unwrap_or_default();
                layer.apertures.insert(code, Aperture { shape: "macro".into(), params, name: Some(macro_name) });
            }
            continue;
        }

        // Attributes
        if line.starts_with("%TF.") || line.starts_with("%TA.") || line.starts_with("%TO.") || line.starts_with("%TD") {
            if let Some(caps) = regex_lite(line, r"%T[FAO]\.([^,*%]+)(?:,([^%]*))?") {
                layer.attributes.insert(caps[0].to_string(), caps.get(1).unwrap_or(&"true").to_string());
            }
            continue;
        }

        if line.starts_with('%') { continue; }

        // G-codes
        if let Some(g) = extract_gcode(line) {
            match g {
                1 => st.interp_mode = 1,
                2 => st.interp_mode = 2,
                3 => st.interp_mode = 3,
                36 => { st.region_mode = true; st.region_poly.clear(); continue; }
                37 => {
                    if st.region_poly.len() > 1 {
                        for p in &st.region_poly {
                            layer.bounds.update(p.x, p.y, 0.0);
                        }
                        layer.objects.push(GerberObject::Region {
                            polarity: st.polarity.clone(),
                            points: std::mem::take(&mut st.region_poly),
                        });
                    }
                    st.region_mode = false;
                    continue;
                }
                74 | 75 | 4 => continue,
                _ => {}
            }
        }

        // Aperture select (D10+, no coords)
        if let Some(d) = extract_dcode_select(line) {
            if d >= 10 { st.current_ap = d.to_string(); continue; }
        }

        // Parse coordinates
        let cx = extract_coord(line, 'X').map(|s| coord(&s, layer.format.x));
        let cy = extract_coord(line, 'Y').map(|s| coord(&s, layer.format.y));
        let ci = extract_coord(line, 'I').map(|s| coord(&s, layer.format.x));
        let cj = extract_coord(line, 'J').map(|s| coord(&s, layer.format.y));

        let op = extract_opcode(line);
        if op.is_none() && cx.is_none() && cy.is_none() { continue; }

        let nx = cx.unwrap_or(st.x);
        let ny = cy.unwrap_or(st.y);

        match op.unwrap_or(2) {
            2 => {
                st.x = nx; st.y = ny;
                if st.region_mode && st.region_poly.is_empty() {
                    st.region_poly.push(RegionPoint { x: st.x, y: st.y, arc: None, cx: None, cy: None, cw: None });
                }
            }
            1 => {
                if st.region_mode {
                    if st.region_poly.is_empty() {
                        st.region_poly.push(RegionPoint { x: st.x, y: st.y, arc: None, cx: None, cy: None, cw: None });
                    }
                    if st.interp_mode == 1 {
                        st.region_poly.push(RegionPoint { x: nx, y: ny, arc: None, cx: None, cy: None, cw: None });
                    } else {
                        st.region_poly.push(RegionPoint {
                            x: nx, y: ny, arc: Some(true),
                            cx: Some(st.x + ci.unwrap_or(0.0)),
                            cy: Some(st.y + cj.unwrap_or(0.0)),
                            cw: Some(st.interp_mode == 2),
                        });
                    }
                } else {
                    let r = layer.apertures.get(&st.current_ap).map(ap_radius).unwrap_or(0.0);
                    if st.interp_mode == 1 {
                        layer.bounds.update(st.x, st.y, r);
                        layer.bounds.update(nx, ny, r);
                        layer.objects.push(GerberObject::Line {
                            x1: st.x, y1: st.y, x2: nx, y2: ny,
                            aperture: st.current_ap.clone(),
                            polarity: st.polarity.clone(),
                        });
                    } else {
                        let acx = st.x + ci.unwrap_or(0.0);
                        let acy = st.y + cj.unwrap_or(0.0);
                        let ar = ((st.x - acx).powi(2) + (st.y - acy).powi(2)).sqrt() + r;
                        layer.bounds.update(acx, acy, ar);
                        layer.objects.push(GerberObject::Arc {
                            x1: st.x, y1: st.y, x2: nx, y2: ny,
                            cx: acx, cy: acy, cw: st.interp_mode == 2,
                            aperture: st.current_ap.clone(),
                            polarity: st.polarity.clone(),
                        });
                    }
                }
                st.x = nx; st.y = ny;
            }
            3 => {
                let r = layer.apertures.get(&st.current_ap).map(ap_radius).unwrap_or(0.0);
                layer.bounds.update(nx, ny, r);
                layer.objects.push(GerberObject::Flash {
                    x: nx, y: ny,
                    aperture: st.current_ap.clone(),
                    polarity: st.polarity.clone(),
                });
                st.x = nx; st.y = ny;
            }
            _ => {}
        }
    }

    layer.bounds.finalize();
    layer
}

// Minimal regex-like helpers (no regex crate needed for simple patterns)
fn regex_lite(input: &str, _pattern: &str) -> Option<Vec<String>> {
    // Hand-rolled extractors for the specific patterns we need
    if _pattern.contains("FS") {
        let start = input.find('X')?;
        let rest = &input[start + 1..];
        if rest.len() >= 6 {
            let d: Vec<String> = rest[..6].chars()
                .filter(|c| c.is_ascii_digit())
                .map(|c| c.to_string())
                .collect();
            if d.len() >= 4 { return Some(d); }
        }
        return None;
    }
    if _pattern.contains("ADD") {
        let start = input.find("AD").unwrap_or(0) + 2;
        if input.get(start..start+1) == Some("D") {
            return parse_aperture_def(&input[start + 1..]);
        }
        return parse_aperture_def(&input[start..]);
    }
    if _pattern.contains("T[FAO]") {
        let start = input.find(".").unwrap_or(0) + 1;
        let end = input.find('%').unwrap_or(input.len());
        let body = &input[start..end.min(input.len())];
        let parts: Vec<&str> = body.splitn(2, ',').collect();
        let mut result = vec![parts[0].to_string()];
        if parts.len() > 1 { result.push(parts[1].to_string()); }
        return Some(result);
    }
    None
}

fn parse_aperture_def(s: &str) -> Option<Vec<String>> {
    let mut code = String::new();
    let mut chars = s.chars().peekable();
    while let Some(&c) = chars.peek() {
        if c.is_ascii_digit() { code.push(c); chars.next(); } else { break; }
    }
    if code.is_empty() { return None; }
    let mut shape = String::new();
    while let Some(&c) = chars.peek() {
        if c == ',' || c == '%' || c == '*' { break; }
        shape.push(c); chars.next();
    }
    if shape.is_empty() { return None; }
    let mut result = vec![code, shape];
    if chars.peek() == Some(&',') {
        chars.next();
        let rest: String = chars.take_while(|&c| c != '%' && c != '*').collect();
        result.push(rest);
    }
    Some(result)
}

fn extract_gcode(line: &str) -> Option<u8> {
    if !line.starts_with('G') { return None; }
    let digits: String = line[1..].chars().take_while(|c| c.is_ascii_digit()).collect();
    digits.parse().ok()
}

fn extract_dcode_select(line: &str) -> Option<u32> {
    if !line.starts_with('D') || line.contains('X') || line.contains('Y') { return None; }
    let digits: String = line[1..].chars().take_while(|c| c.is_ascii_digit()).collect();
    digits.parse().ok()
}

fn extract_coord(line: &str, axis: char) -> Option<String> {
    let pos = line.find(axis)?;
    let rest = &line[pos + 1..];
    let val: String = rest.chars().take_while(|c| c.is_ascii_digit() || *c == '-').collect();
    if val.is_empty() { None } else { Some(val) }
}

fn extract_opcode(line: &str) -> Option<u8> {
    // Match D01, D02, D03 at end of line
    let trimmed = line.trim_end_matches(|c: char| c.is_whitespace() || c == '*');
    if trimmed.ends_with("D01") || trimmed.ends_with("D1") { return Some(1); }
    if trimmed.ends_with("D02") || trimmed.ends_with("D2") { return Some(2); }
    if trimmed.ends_with("D03") || trimmed.ends_with("D3") { return Some(3); }
    None
}
