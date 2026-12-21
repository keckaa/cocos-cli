# Tool Download Script Documentation

This script downloads and extracts development tools from Cocos official servers, supporting Windows, macOS, and Linux platforms.

## Usage

### Using npm script (Recommended)

```bash
npm run download-tools
```

### Run script directly

```bash
node workflow/download-tools.js
```

## Script Description

### download-tools.js

- **Cross-platform Support**: Windows, macOS, Linux
- **Features**: Download, extract, progress display, error handling
- **Characteristics**:
  - Automatically detect platform and download corresponding tools
  - Display download progress and file size
  - Automatically handle redirects
  - Reuse tools after checking their entry files
  - Automatically clean temporary files
  - Detailed error information and statistics

## Download scope

- A regular source installation or `npm run download-tools` prepares the full tool set by default.
- Cocos MCP Manager sets `COCOS_CLI_TOOL_PROFILE=mcp` only during dependency installation. This passes `--mcp` to the downloader, equivalent to `npm run download-tools -- --mcp`. It skips Xiaomi, Quick Game and Huawei packaging tools, OpenSSL and Python 2.7 on Windows, and process-info on macOS. Existing extra tools and their manifest entries are preserved.
- CI continues to use `--minimal` for the base tools. MCP also includes the debug keystore and, on Windows, `static/tools/unzip.exe/unzip.exe` for asset imports.

## Full tool set

### Windows Platform Tools

- unzip.exe - Extraction tool
- PVRTexTool_win32 - Texture compression tool
- mali_win32 - Mali GPU tool
- libwebp_win32 - WebP image processing
- openSSLWin64 - SSL encryption library
- Python27-win32 - Python 2.7
- astc-encoder - ASTC texture encoder
- xiaomi-pack-tools - Xiaomi packaging tools
- lightmap-tools - Lightmap tools
- LightFX - UV unwrapping tool
- cmft - Cubemap tool
- cmake - Build tool

### macOS Platform Tools

- PVRTexTool_darwin - Texture compression tool
- mali_darwin - Mali GPU tool
- libwebp_darwin - WebP image processing
- astc-encoder - ASTC texture encoder
- xiaomi-pack-tools - Xiaomi packaging tools
- lightmap-tools - Lightmap tools
- LightFX - UV unwrapping tool
- cmft - Cubemap tool
- cmake - Build tool
- process-info - Process information tool

### Universal Tools

- quickgame-toolkit - Quick game toolkit
- huawei-rpk-tools - Huawei RPK tools
- keystore - Debug keystore

## Directory Structure

```
static/tools/
├── unzip.exe/
│   └── unzip.exe
├── PVRTexTool_win32/
├── mali_win32/
├── libwebp_win32/
├── openSSLWin64/
├── Python27-win32/
├── astc-encoder/
├── xiaomi-pack-tools/
├── lightmap-tools/
├── LightFX/
├── cmft/
├── cmake/
├── quickgame-toolkit/
├── huawei-rpk-tools/
└── keystore/
```

## Notes

1. **Network Requirements**: Need access to `download.cocos.com`
2. **Disk Space**: Ensure sufficient disk space (approximately 2-3GB)
3. **Permissions**: Need write permissions to `static/tools` directory
4. Repeat runs check entry files and the URL in `static/tools/manifest.json`. Legacy installations with complete entries are adopted. Missing or empty entries trigger a download. This check does not hash every file.
5. Downloads use `.temp`. Extraction and entry checks finish before replacement. On failure the previous tool remains available. A retry restores it if interrupted between directory renames.
6. Local installs report individual failures and allow retries. CI sets `COCOS_STRICT_TOOL_DOWNLOADS=true` to fail the job on any failed tool.

## Troubleshooting

### Download Failures

- Check network connection
- Confirm firewall settings
- Try using proxy
- Re-run script to retry

### Extraction Failures

- Check disk space
- Confirm file permissions
- Test manual extraction

### Missing Extraction Tools

- **Windows** uses the built-in `%SystemRoot%\System32\tar.exe` for ZIP extraction. PowerShell's `Expand-Archive` is used only when the system executable is absent. Extraction failures discard staged files and preserve the installed tool.
- **macOS/Linux**: Install unzip tool

  ```bash
  # macOS
  brew install unzip
  
  # Ubuntu/Debian
  sudo apt-get install unzip
  
  # CentOS/RHEL
  sudo yum install unzip
  ```

## Update Tools

To update tool versions, modify the URL addresses in `workflow/download-tools.js`, then re-run the download script.
