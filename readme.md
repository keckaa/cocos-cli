# 🎮 COCOS CLI

[![Node.js](https://img.shields.io/badge/Node.js-22.17.0-green.svg)](https://nodejs.org/)
[![Cocos Engine](https://img.shields.io/badge/Cocos-Engine-orange.svg)](https://github.com/cocos/cocos4)
[![License](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

![cli logo](./static/image.png)
> 🚀 A powerful command-line interface tool for Cocos Engine development

## ✨ Features

- 🏗️ **Project Management**: Create, import, and build Cocos projects
- 📦 **Resource Management**: Import/export resources, batch processing
- ⚡ **Build System**: Multi-platform build support
- 🖥️ **Simulator Preview**: Build and launch the Cocos simulator from the CLI
- 🎨 **Interactive Interface**: Wizard-guided operations

## 📋 Prerequisites

- Node.js >= 22.17.0
- Git

On Windows x64 and macOS 12+ (Intel and Apple Silicon), `gl` downloads prebuilt binaries for Node.js 22, 24 and 26. No global `node-gyp` installation is needed. If no matching binary is available or the download fails, building from source requires Python and Visual Studio C++ Build Tools on Windows or Xcode Command Line Tools on macOS.

After a Node.js upgrade, an architecture switch or an interrupted install, run `npm install` again in the source checkout with npm scripts enabled, or update cocos-cli in Manager. The installer loads `gl` and `sharp` under the current Node.js runtime without creating a graphics context. It runs `npm rebuild` once for missing or incompatible native bindings and checks them again. Working modules are reused. Each checkout's `gl` binding serves one architecture and Node.js ABI at a time.

For native development, please refer to the [Native Development Setup Guide](https://docs.cocos.com/creator/3.8/manual/en/editor/publish/setup-native-development.html) for detailed setup instructions.

## 🛠️ Installation

1. **Clone the repository**

   ```bash
   git clone <repository-url>
   cd cocos-cli
   ```

2. **Install, resolve the local engine, and link globally**

   ```bash
   npm run init
   npm install --include=dev --include=optional
   npm run resolve-engine
   npm link --ignore-scripts
   ```

   Source builds need development dependencies and optional packages for the current platform. `install:engine` uses `--production=false` so that the nested Xcode tool retains its production-only install. Passing `--include=dev` to the engine would override that choice. For npm 12, review the root `package.json` allowScripts entries and their install scripts when updating the locked versions of `gl`, `sharp` or macOS ffprobe packages.

   Manager runs `npm run init:ensure` during installation and updates. Use it to retry an interrupted setup. It clones missing build dependencies from `repo.json`, preserves existing checkouts and runs `npm run install:engine` when declarations or the native pack tool are missing. The original `npm run init` still forcibly updates dependency checkouts.

   On first setup, Manager saves the engine path after synchronization and checks for both Node adapters using the runtime lookup rules. If either entry is missing, choose a compatible engine in Creator and retry. Automatic updates preserve existing paths. Use `npm run resolve-engine` to explicitly adopt Creator's selection. If a build dependency has no valid Git commit, inspect or move the preserved directory before retrying.

   `npm run resolve-engine` reads the 3.8.8 JavaScript engine selected in the local Cocos Creator settings and writes it to `engine` in `config.local.json`. Custom engine repositories receive fast-forward updates only. Use the updated CLI for the first migration so it can preserve local caches and logs.

   Installing dependencies does not compile the engine. For a custom engine, set `engine` in `config.local.json` and run `npm run compiler:engine`. This uses Creator 3.8.8 registered in Dashboard and skips unchanged inputs and outputs. The built-in engine comes precompiled.

   Run `cocos engine-check --project "<project path>" --json` to inspect the configured engine without starting MCP, pulling updates, writing build records or compiling. Omit the project for default modules. The default target is Editor, used by MCP. Add `--all` to include Creator Preview. Run on demand, since the check hashes source files, disk artifacts and project maps. These describe disk state only.

   A completed check exits 0. Read `state` and `reason`. Only `reusable` confirms a match with a successful build. `unverified` indicates insufficient evidence, including manual builds or pending project migration. `missing` and `invalid` report artifact problems. `incremental` and `rebuild` indicate input changes. Errors preventing inspection exit nonzero.

   Run `cocos engine-prepare --project "<project path>" --json` to prepare the custom engine on demand. The same optional project and `--all` apply. Only verified results exit 0. The `action` field reports `reuse`, `incremental` or `rebuild`. Manual preparation preserves unverified local builds. When Creator and the CLI select the same custom engine, installation and updates can back up and rebuild recognized Creator caches with missing or damaged records or changed outputs. The last unverified cache is retained per engine. Stop concurrent Creator builds before updating. See [engine compilation](src/core/engine/readme.md).

   The daily `npm run build` command delegates to `npm run compile` for the CLI, preview, platform resources and service manifest. A default `npm install` already runs this build. Use `npm run generate:dts:ci` separately for type package checks. Run `npm run generate:dts` to intentionally update API snapshots and review the diff before committing.

3. **Update**

   ```bash
   git pull --ff-only
   npm install
   npm run resolve-engine
   npm link --ignore-scripts
   ```

## 🚀 Quick Start

See [Quick Start Guide](docs/en/quick-start.md) for detailed usage steps.

## 📚 Commands

```bash
# Create project
cocos create --project ./my-project

# Build project
cocos build --project ./my-project --platform web-mobile

# Import project
cocos import --project ./my-project

# Show project information
cocos info --project ./my-project

# Start MCP server
cocos start-mcp-server --project ./my-project --port 9527

# Interactive wizard
cocos wizard

# Display help
cocos --help
```

For detailed command documentation, see [Commands Documentation](docs/en/commands.md).

## 🖥️ Simulator Preview

The simulator is not part of `npm run build` — `npm run release` builds it automatically, or you can build it directly:

```bash
# Build the native simulator executable + runtime artifacts
npm run build:simulator

# Build only the native executable
npm run build:simulator:native

# Build only the runtime artifacts
npm run build:simulator:runtime
```

The public API lives in `src/lib/simulator/simulator.ts` (generated types in `packages/cocos-cli-types/simulator.d.ts`). See [docs/en/simulator.md](docs/en/simulator.md) for an overview.

## 🧪 Testing

### Unit Tests

```bash
# Run all unit tests (core)
npm test

# Run asset-db workspace tests
npm run test:asset-db

# Run tests in watch mode
npm run test:watch

# Run tests with coverage report
npm run test:coverage
```

### E2E Tests

```bash
# Run E2E tests
npm run test:e2e

# Run E2E tests in debug mode (preserves test projects)
npm run test:e2e:debug

# Check E2E test coverage
npm run check:e2e-coverage

# Generate E2E coverage HTML report
npm run check:e2e-coverage:report
```

### Run All Tests

```bash
# Run all tests (unit + E2E)
npm run test:all
```

For more testing details, see:

- [Unit Tests Documentation](tests/README.md)
- [E2E Tests Documentation](e2e/README.md)

## 📖 Documentation

- [Quick Start Guide](docs/en/quick-start.md)
- [Tool Download Guide](docs/en/download-tools.md)
- [Commands Documentation](docs/en/commands.md)

## 🤝 Contributing

We welcome contributions! Please see our [Contributing Guide](CONTRIBUTING.md) to get started.

The guide covers:

- Development workflow and building the project
- Running and writing tests
- Code style and formatting
- Debugging techniques
- Submitting pull requests

## 📄 License

MIT License - see the [LICENSE](LICENSE) file for details.
