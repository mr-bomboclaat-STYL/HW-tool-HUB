use serde::{Deserialize, Serialize};
use std::collections::HashMap;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Tool {
    pub dia: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DrillHit {
    pub tool: String,
    pub x: f64,
    pub y: f64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub hit_type: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct ExcellonResult {
    pub tools: HashMap<String, Tool>,
    pub hits: Vec<DrillHit>,
    pub unit: String,
    pub bounds: super::gerber::Bounds,
}

pub fn parse(text: &str) -> ExcellonResult {
    let mut result = ExcellonResult {
        unit: "mm".into(),
        ..Default::default()
    };
    let mut fmt = ([2u8, 4], [2u8, 4]);
    let mut current_tool: Option<String> = None;
    let mut in_header = true;

    let text = text.replace("\r\n", "\n").replace('\r', "\n");
    for line in text.lines().map(str::trim).filter(|s| !s.is_empty()) {
        if line == "%" || line == "M95" { in_header = false; continue; }
        if line == "M30" { break; }
        if line == "G90" { continue; }
        if line == "M00" {
            if let Some(ref t) = current_tool {
                if let Ok(n) = t.parse::<u32>() {
                    current_tool = Some((n + 1).to_string());
                }
            }
            continue;
        }

        if line.starts_with("METRIC") || line.contains("METRIC") {
            result.unit = "mm".into();
            fmt = ([3, 3], [3, 3]);
            continue;
        }
        if line.starts_with("INCH") || line.contains("INCH") {
            result.unit = "inch".into();
            fmt = ([2, 5], [2, 5]);
            continue;
        }

        // Tool def: T01C0.300
        if let Some((code, dia)) = parse_tool_def(line) {
            result.tools.insert(code, Tool { dia });
            continue;
        }

        // Holesize comment (Cadence Allegro)
        if let Some((code, dia)) = parse_holesize_comment(line) {
            result.tools.insert(code, Tool { dia });
            continue;
        }

        // Tool select: T01
        if let Some(code) = parse_tool_select(line) {
            current_tool = Some(code);
            continue;
        }

        // Coordinate hit: X123456Y654321
        if let Some((hx, hy)) = parse_hit_coord(line, fmt) {
            let tool = current_tool.clone().unwrap_or_else(|| "1".into());
            let r = result.tools.get(&tool).map(|t| t.dia / 2.0).unwrap_or(0.15);
            result.bounds.update(hx, hy, r);
            result.hits.push(DrillHit { tool, x: hx, y: hy, hit_type: None });
        }
    }

    result.bounds.finalize();
    result
}

fn parse_tool_def(line: &str) -> Option<(String, f64)> {
    if !line.starts_with('T') { return None; }
    let rest = &line[1..];
    let code_end = rest.find('C')?;
    let code: String = rest[..code_end].chars().take_while(|c| c.is_ascii_digit()).collect();
    if code.is_empty() { return None; }
    let dia_str: String = rest[code_end + 1..].chars().take_while(|c| c.is_ascii_digit() || *c == '.').collect();
    let dia = dia_str.parse().ok()?;
    Some((code, dia))
}

fn parse_holesize_comment(line: &str) -> Option<(String, f64)> {
    if !line.starts_with(';') { return None; }
    if !line.contains("Holesize") { return None; }
    // ;   Holesize 1. = 8.000000 ... MILS
    let after = line.find("Holesize")? + 8;
    let rest = line[after..].trim();
    let code: String = rest.chars().take_while(|c| c.is_ascii_digit()).collect();
    let eq = rest.find('=')?;
    let val_str: String = rest[eq + 1..].trim().chars().take_while(|c| c.is_ascii_digit() || *c == '.').collect();
    let mut dia: f64 = val_str.parse().ok()?;
    let upper = rest.to_uppercase();
    if upper.contains("MILS") { dia /= 1000.0; }
    else if upper.contains("MM") { dia *= 0.0393701; }
    Some((code, dia))
}

fn parse_tool_select(line: &str) -> Option<String> {
    if !line.starts_with('T') || line.contains('C') { return None; }
    let code: String = line[1..].chars().take_while(|c| c.is_ascii_digit()).collect();
    if code.is_empty() || line.len() != code.len() + 1 { return None; }
    Some(code)
}

fn parse_hit_coord(line: &str, fmt: ([u8; 2], [u8; 2])) -> Option<(f64, f64)> {
    if !line.starts_with('X') { return None; }
    let y_pos = line.find('Y')?;
    let x_str = &line[1..y_pos];
    let y_str: String = line[y_pos + 1..].chars().take_while(|c| c.is_ascii_digit() || *c == '.' || *c == '-').collect();

    let hx = if x_str.contains('.') {
        x_str.parse().ok()?
    } else {
        x_str.parse::<f64>().ok()? / 10f64.powi(fmt.0[1] as i32)
    };
    let hy = if y_str.contains('.') {
        y_str.parse().ok()?
    } else {
        y_str.parse::<f64>().ok()? / 10f64.powi(fmt.1[1] as i32)
    };
    Some((hx, hy))
}
