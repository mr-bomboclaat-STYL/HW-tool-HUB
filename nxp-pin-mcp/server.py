"""
NXP Config Tool MCP Server
Parses .mex files and CSV/Excel pin exports to provide pin map tools
for HW layout and FW teams.
"""

import json
import csv
import io
from pathlib import Path
from typing import Any
import defusedxml.ElementTree as ET  # safe against XXE / billion-laughs attacks

try:
    import openpyxl
    XLSX_SUPPORT = True
except ImportError:
    XLSX_SUPPORT = False

from mcp.server import Server
from mcp.server.stdio import stdio_server
from mcp import types

app = Server("nxp-pin-mcp")

# In-memory state: loaded pin data
_state: dict[str, Any] = {
    "device": None,
    "package": None,
    "source_file": None,
    "functions": {},   # function_name -> list of pin dicts
    "all_pins": [],    # flat list across all functions
}


# ---------------------------------------------------------------------------
# .mex parser
# ---------------------------------------------------------------------------

def parse_mex(path: str) -> dict:
    """Parse an NXP MCUXpresso Config Tools .mex file."""
    tree = ET.parse(path)
    root = tree.getroot()

    # Strip namespaces for easier XPath
    for elem in root.iter():
        if "}" in elem.tag:
            elem.tag = elem.tag.split("}", 1)[1]

    result = {"device": None, "package": None, "functions": {}}

    # Device / package info (varies by .mex version)
    for tag in ("processor", "device", "mcu"):
        node = root.find(f".//{tag}")
        if node is not None:
            result["device"] = node.get("name") or node.text or node.get("id")
            break

    for tag in ("package", "pkg"):
        node = root.find(f".//{tag}")
        if node is not None:
            result["package"] = node.get("name") or node.text
            break

    # Also check common attribute patterns on the root or processorVersion
    if not result["device"]:
        pv = root.find(".//processor_version")
        if pv is not None:
            result["device"] = pv.get("id") or pv.text

    # Walk all <function> elements inside a <pins> tool
    for func_elem in root.findall(".//function"):
        func_name = func_elem.get("name", "unnamed")
        pins = []
        for pin_elem in func_elem.findall(".//pin"):
            entry = {
                "pin_num":    pin_elem.get("pin_num") or pin_elem.get("number") or "",
                "pin_signal": pin_elem.get("pin_signal") or pin_elem.get("signal") or "",
                "peripheral": pin_elem.get("peripheral") or "",
                "signal":     pin_elem.get("signal") or "",
                "label":      pin_elem.get("label") or "",
                "function":   func_name,
            }
            # Derive a friendly signal name: "peripheral.signal" or fallback to pin_signal
            if entry["peripheral"] and entry["signal"]:
                entry["mux"] = f"{entry['peripheral']}_{entry['signal']}"
            else:
                entry["mux"] = entry["pin_signal"].split("/")[0] if entry["pin_signal"] else ""
            pins.append(entry)
        if pins:
            result["functions"][func_name] = pins

    return result


# ---------------------------------------------------------------------------
# CSV / Excel parser
# ---------------------------------------------------------------------------

EXPECTED_COLS = {
    "pin": ["pin", "pin_num", "pin number", "ball", "pad"],
    "signal": ["signal", "mux", "function", "pin_signal", "alternate"],
    "peripheral": ["peripheral", "ip", "module"],
    "label": ["label", "net", "name", "description"],
}

def _detect_col(headers: list[str], candidates: list[str]) -> int | None:
    for i, h in enumerate(headers):
        if h.strip().lower() in candidates:
            return i
    return None

def parse_csv_bytes(data: bytes, filename: str) -> dict:
    text = data.decode("utf-8-sig", errors="replace")
    reader = csv.reader(io.StringIO(text))
    rows = list(reader)
    if not rows:
        return {"functions": {}}

    headers = [h.lower() for h in rows[0]]
    ci = {k: _detect_col(headers, v) for k, v in EXPECTED_COLS.items()}

    pins = []
    for row in rows[1:]:
        if not any(row):
            continue
        def g(key):
            idx = ci.get(key)
            return row[idx].strip() if idx is not None and idx < len(row) else ""
        entry = {
            "pin_num":    g("pin"),
            "pin_signal": g("signal"),
            "peripheral": g("peripheral"),
            "signal":     g("signal"),
            "label":      g("label"),
            "function":   "CSV_Import",
            "mux":        g("signal"),
        }
        pins.append(entry)

    return {"functions": {"CSV_Import": pins}}

def parse_xlsx_bytes(data: bytes) -> dict:
    if not XLSX_SUPPORT:
        raise RuntimeError("openpyxl not installed; run: pip install openpyxl")
    wb = openpyxl.load_workbook(io.BytesIO(data), read_only=True)
    ws = wb.active
    rows = list(ws.iter_rows(values_only=True))
    if not rows:
        return {"functions": {}}
    headers = [str(h).lower() if h else "" for h in rows[0]]
    ci = {k: _detect_col(headers, v) for k, v in EXPECTED_COLS.items()}

    pins = []
    for row in rows[1:]:
        if not any(row):
            continue
        def g(key):
            idx = ci.get(key)
            return str(row[idx]).strip() if idx is not None and row[idx] is not None else ""
        entry = {
            "pin_num":    g("pin"),
            "pin_signal": g("signal"),
            "peripheral": g("peripheral"),
            "signal":     g("signal"),
            "label":      g("label"),
            "function":   "XLSX_Import",
            "mux":        g("signal"),
        }
        pins.append(entry)

    return {"functions": {"XLSX_Import": pins}}


# ---------------------------------------------------------------------------
# State helpers
# ---------------------------------------------------------------------------

def _apply_parsed(parsed: dict, source: str):
    _state["device"]      = parsed.get("device")
    _state["package"]     = parsed.get("package")
    _state["source_file"] = source
    _state["functions"]   = parsed.get("functions", {})
    _state["all_pins"]    = [p for pins in _state["functions"].values() for p in pins]

def _require_loaded():
    if not _state["all_pins"]:
        raise ValueError("No pin file loaded. Use load_mex_file or load_pin_table first.")


# ---------------------------------------------------------------------------
# MCP Tools
# ---------------------------------------------------------------------------

@app.list_tools()
async def list_tools() -> list[types.Tool]:
    return [
        types.Tool(
            name="load_mex_file",
            description="Load and parse an NXP .mex Config Tools project file. Returns device info and number of pins loaded.",
            inputSchema={
                "type": "object",
                "properties": {
                    "path": {"type": "string", "description": "Absolute or relative path to the .mex file"}
                },
                "required": ["path"],
            },
        ),
        types.Tool(
            name="load_pin_table",
            description="Load a pin table exported from NXP Config Tool as CSV or Excel (.xlsx). Returns number of pins loaded.",
            inputSchema={
                "type": "object",
                "properties": {
                    "path": {"type": "string", "description": "Path to the .csv or .xlsx file"}
                },
                "required": ["path"],
            },
        ),
        types.Tool(
            name="get_device_info",
            description="Return device/MCU name, package, and loaded file info.",
            inputSchema={"type": "object", "properties": {}},
        ),
        types.Tool(
            name="get_pin_map",
            description=(
                "Return the full pin map. Optionally filter by function group name. "
                "Each entry has: pin_num, mux (peripheral_signal), label, function."
            ),
            inputSchema={
                "type": "object",
                "properties": {
                    "function": {
                        "type": "string",
                        "description": "Filter to a specific init function group (e.g. BOARD_InitPins). Omit for all pins."
                    }
                },
            },
        ),
        types.Tool(
            name="list_functions",
            description="List all pin-init function groups defined in the loaded file.",
            inputSchema={"type": "object", "properties": {}},
        ),
        types.Tool(
            name="search_pins",
            description="Search pins by peripheral, signal name, pin number, or label (case-insensitive substring).",
            inputSchema={
                "type": "object",
                "properties": {
                    "query": {"type": "string", "description": "Search term, e.g. 'UART', 'SPI0', 'PTA1', 'TXD'"}
                },
                "required": ["query"],
            },
        ),
        types.Tool(
            name="export_pin_table",
            description=(
                "Export the pin map as a Markdown table or CSV string ready to paste into docs or share with the team. "
                "Format: 'markdown' (default) or 'csv'."
            ),
            inputSchema={
                "type": "object",
                "properties": {
                    "format":   {"type": "string", "enum": ["markdown", "csv"], "default": "markdown"},
                    "function": {"type": "string", "description": "Limit to one function group. Omit for all."},
                },
            },
        ),
    ]


@app.call_tool()
async def call_tool(name: str, arguments: dict) -> list[types.TextContent]:
    try:
        result = _dispatch(name, arguments)
    except Exception as e:
        result = {"error": str(e)}
    return [types.TextContent(type="text", text=json.dumps(result, indent=2, ensure_ascii=False))]


def _dispatch(name: str, args: dict) -> Any:
    if name == "load_mex_file":
        path = Path(args["path"])
        if not path.exists():
            raise FileNotFoundError(f"File not found: {path}")
        parsed = parse_mex(str(path))
        _apply_parsed(parsed, str(path))
        total = len(_state["all_pins"])
        return {
            "status": "ok",
            "device": _state["device"],
            "package": _state["package"],
            "functions": list(_state["functions"].keys()),
            "total_pins": total,
        }

    elif name == "load_pin_table":
        path = Path(args["path"])
        if not path.exists():
            raise FileNotFoundError(f"File not found: {path}")
        data = path.read_bytes()
        suffix = path.suffix.lower()
        if suffix == ".xlsx":
            parsed = parse_xlsx_bytes(data)
        else:
            parsed = parse_csv_bytes(data, path.name)
        _apply_parsed(parsed, str(path))
        return {"status": "ok", "total_pins": len(_state["all_pins"])}

    elif name == "get_device_info":
        return {
            "device": _state.get("device"),
            "package": _state.get("package"),
            "source_file": _state.get("source_file"),
            "total_pins": len(_state["all_pins"]),
            "functions": list(_state["functions"].keys()),
        }

    elif name == "list_functions":
        _require_loaded()
        return {
            "functions": [
                {"name": fn, "pin_count": len(pins)}
                for fn, pins in _state["functions"].items()
            ]
        }

    elif name == "get_pin_map":
        _require_loaded()
        fn_filter = args.get("function")
        if fn_filter:
            if fn_filter not in _state["functions"]:
                raise ValueError(f"Function '{fn_filter}' not found. Available: {list(_state['functions'].keys())}")
            pins = _state["functions"][fn_filter]
        else:
            pins = _state["all_pins"]
        return {
            "total": len(pins),
            "pins": [
                {
                    "pin_num":  p["pin_num"],
                    "mux":      p["mux"],
                    "label":    p["label"],
                    "function": p["function"],
                }
                for p in pins
            ],
        }

    elif name == "search_pins":
        _require_loaded()
        q = args["query"].lower()
        matches = [
            p for p in _state["all_pins"]
            if q in p["pin_num"].lower()
            or q in p["mux"].lower()
            or q in p["peripheral"].lower()
            or q in p["signal"].lower()
            or q in p["label"].lower()
            or q in p["pin_signal"].lower()
        ]
        return {
            "query": args["query"],
            "count": len(matches),
            "pins": [
                {
                    "pin_num":  m["pin_num"],
                    "mux":      m["mux"],
                    "label":    m["label"],
                    "function": m["function"],
                }
                for m in matches
            ],
        }

    elif name == "export_pin_table":
        _require_loaded()
        fmt = args.get("format", "markdown")
        fn_filter = args.get("function")
        pins = _state["functions"].get(fn_filter, _state["all_pins"]) if fn_filter else _state["all_pins"]

        if fmt == "csv":
            out = io.StringIO()
            w = csv.writer(out)
            w.writerow(["Pin #", "Mux / Signal", "Label", "Function Group"])
            for p in pins:
                w.writerow([p["pin_num"], p["mux"], p["label"], p["function"]])
            return {"format": "csv", "content": out.getvalue()}
        else:
            lines = ["| Pin # | Mux / Signal | Label | Function Group |",
                     "|-------|-------------|-------|----------------|"]
            for p in pins:
                lines.append(f"| {p['pin_num']} | {p['mux']} | {p['label']} | {p['function']} |")
            return {"format": "markdown", "content": "\n".join(lines)}

    else:
        raise ValueError(f"Unknown tool: {name}")


# ---------------------------------------------------------------------------
# Entry point
# ---------------------------------------------------------------------------

async def main():
    async with stdio_server() as (read_stream, write_stream):
        await app.run(read_stream, write_stream, app.create_initialization_options())

if __name__ == "__main__":
    import asyncio
    asyncio.run(main())
