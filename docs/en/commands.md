# Cocos CLI Commands

This directory contains all command implementations for Cocos CLI.

## Available Commands

### `cocos create`

Create a new Cocos **project**

**Usage:**

```bash
cocos create --project <target-path> [options]
```

**Required Parameters:**

- `--project <path>` - Target project directory (will be created at this path)

**Optional Parameters:**

- `-t, --type <type>` - Project type (`2d` or `3d`, default: `3d`)

**Examples:**

```bash
cocos create --project /path/to/MyGame --type 3d
cocos create --project ./My2dGame --type 2d
```

### `cocos build`

Build Cocos project

**Usage:**

```bash
cocos build --project <project-path> [options]
```

**Required Parameters:**

- `--project <path>` - Cocos project path

**Optional Parameters:**

- `-p, --platform <platform>` - Target platform (web-desktop, web-mobile, android, ios, etc.)
- `--config <path>` - Specify configuration file path
- `--log-dest <path>` - Specify log file path
- `--skip-check` - Skip option validation
- `--stage <stage>` - Build stage (compile, bundle, etc.)

**Examples:**

```bash
cocos build --project /path/to/project --platform web-mobile
```

### `cocos start-mcp-server`

Start MCP (Model Context Protocol) server

**Usage:**

```bash
cocos start-mcp-server --project <project-path> [options]
```

**Required Parameters:**

- `--project <path>` - Cocos project path

**Optional Parameters:**

- `-p, --port <number>` - Fixed MCP server port (default 9527). Match `mcpServers.cocos.url` in the project root `.mcp.json`. A busy port fails startup. Preview still tries other ports.

If the scene worker fails to start or crashes, the CLI retries up to three times at two-second intervals. Stopping cancels pending retries. On initial startup, the CLI reports MCP readiness once the worker is ready or retries are exhausted. In the latter case, it prints a warning and keeps independent tools such as asset queries available.

The standalone server keeps the 405 response for `GET /mcp` and reports `ready`, `recovering`, or `unavailable` in the `X-Cocos-Scene` header. Node.js assigns each worker a loopback debugger port. Find its address in the `Debugger listening on` log entry.

For slow starts, check the project's `temp/logs/cocos.log`. Durations are in milliseconds.

- `[MCP] CLI` measures process startup through the service announcement, including module loading. `[MCP] startServer` breaks down preparation, project launch (including scene retries and delays), and final verification and registration.
- `launcher:` and `asset-db:` cover the project, engine, scripts, databases and builder. `asset-db:start-database` includes individual databases, effect processing and script registration.
- `[Scene] retry=0` identifies the initial attempt. Each attempt measures the child ready message (`childReadyMs`) and parent listener registration (`listenersMs`) from the same start time. These durations overlap. A dash means completion was not observed by the end of that attempt. Its `totalMs` excludes the preceding retry delay.

**Examples:**

```bash
cocos start-mcp-server --project /path/to/project --port 3000
```

### `cocos wizard`

Start interactive wizard

**Usage:**

```bash
cocos wizard
```

**Description:**
Start interactive wizard to guide you through project setup and operations. Provides a friendly user interface to perform various CLI operations.

**Features:**

- 🏗️ Build project wizard
- 🚀 Start MCP server wizard
- ❓ Help information viewer

**Examples:**

```bash
cocos wizard
```

## Global Options

All commands support the following global options:

- `--config <path>` - Specify configuration file path
- `--debug` - Enable debug mode
- `--no-interactive` - Disable interactive mode (for CI, interactive mode enabled by default)
