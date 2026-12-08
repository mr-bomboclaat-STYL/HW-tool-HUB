# NXP Pin Map MCP Server

MCP server for NXP MCUXpresso Config Tools. Reads `.mex` project files and
exported CSV/Excel pin tables, then exposes pin map tools for HW layout and
FW teams.

## Setup

```powershell
cd nxp-pin-mcp
python -m venv .venv
.venv\Scripts\Activate.ps1
pip install -r requirements.txt
```

## Register with Claude Desktop

Edit `%APPDATA%\Claude\claude_desktop_config.json` and add:

```json
{
  "mcpServers": {
    "nxp-pin-mcp": {
      "command": "C:/path/to/nxp-pin-mcp/.venv/Scripts/python.exe",
      "args": ["C:/path/to/nxp-pin-mcp/server.py"]
    }
  }
}
```

Replace `C:/path/to/nxp-pin-mcp` with the actual folder path, then restart
Claude Desktop.

## Available Tools

| Tool | Description |
|------|-------------|
| `load_mex_file` | Load a `.mex` project file |
| `load_pin_table` | Load exported `.csv` or `.xlsx` pin table |
| `get_device_info` | Show MCU name, package, loaded file |
| `list_functions` | List all pin-init function groups |
| `get_pin_map` | Full pin map (optionally filter by function group) |
| `search_pins` | Search by peripheral, signal, pin number, or label |
| `export_pin_table` | Export as Markdown table or CSV for the team |

## Example Workflow

```
1. Load: load_mex_file("path/to/BOARD.mex")
2. Check device: get_device_info()
3. See all pins: get_pin_map()
4. Find UART pins: search_pins("UART")
5. Export for layout team: export_pin_table(format="csv")
6. Export for FW team: export_pin_table(format="markdown")
```

## .mex File Format Notes

The parser handles both old and new MCUXpresso Config Tools `.mex` XML
schemas. It extracts:
- **pin_num** — physical ball/pad (e.g. `A1`, `B3`)
- **mux** — peripheral + signal (e.g. `UART0_TX`, `SPI1_SCK`)
- **label** — net name or user label
- **function** — which init group this pin belongs to (e.g. `BOARD_InitPins`)
