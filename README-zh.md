# 🎮 Cocos CLI

[![Node.js](https://img.shields.io/badge/Node.js-22.17.0-green.svg)](https://nodejs.org/)
[![Cocos Engine](https://img.shields.io/badge/Cocos-Engine-orange.svg)](https://github.com/cocos/cocos4)
[![License](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

![cli logo](./static/image.png)
> 🚀 专为 Cocos Engine 开发设计的强大命令行界面工具

## ✨ 功能

- 🏗️ **项目管理**：创建、导入、构建 Cocos 项目
- 📦 **资源管理**：导入导出资源，批量处理
- ⚡ **构建系统**：多平台构建支持
- 🖥️ **模拟器预览**：从 CLI 构建并启动 Cocos 模拟器
- 🎨 **交互式界面**：向导式操作流程

## 📋 环境要求

- Node.js >= 22.17.0
- Git

Windows x64 和 macOS 12+（Intel、Apple Silicon）使用 Node.js 22、24、26 时，`gl` 默认下载匹配的预编译包。无需全局安装 `node-gyp`。若缺少匹配包或下载失败，npm 会尝试本机编译，此时需要 Python 和 Windows 的 Visual Studio C++ 构建工具或 macOS 的 Xcode 命令行工具。

升级 Node.js、切换 Node.js 架构或安装中断后，在源码目录重新运行 `npm install`，也可以在 Manager 中更新 cocos-cli。安装脚本会用当前 Node.js 加载 `gl` 和 `sharp`，无需显示器或创建图形上下文。可加载的模块直接复用，原生绑定缺失或不兼容时仅对受影响的模块执行一次 `npm rebuild` 并复验。请保持 npm 安装脚本启用。同一目录的 `gl` 绑定供当前架构和 Node.js ABI 使用。

原生开发请参考 [原生开发环境搭建指南](https://docs.cocos.com/creator/3.8/manual/en/editor/publish/setup-native-development.html) 获取详细的搭建说明。

## 🛠️ 安装

1. **克隆仓库**

   ```bash
   git clone <repository-url>
   cd cocos-cli
   ```

2. **安装依赖并链接到全局**

   ```bash
   npm run init
   npm install --include=dev --include=optional
   npm run resolve-engine
   npm link --ignore-scripts
   ```

   源码构建需要开发依赖和当前平台的可选包。`install:engine` 使用 `--production=false` 将开发依赖限定在构建引擎本身，避免 `--include=dev` 传给内部仅需生产依赖的 Xcode 工具。npm 12 使用根目录 `package.json` 的 `allowScripts`，升级 `gl`、`sharp` 或 macOS 的 ffprobe 包时请一并审核安装脚本和锁定版本。

   Manager 安装或更新使用 `npm run init:ensure`。首次初始化中断时也可以用它重试。命令按 `repo.json` 补齐缺失的构建依赖仓库，已有仓库保留本地改动。构建引擎的声明或原生打包工具缺失时会重新执行 `npm run install:engine`。原有 `npm run init` 仍会强制更新依赖仓库，不能用于保留开发改动的重试。

   Manager 首次配置引擎时，等待同步完成并按运行时规则检查两个 Node 适配器，成功后才保存引擎路径。检查失败可在 Creator 中改选兼容引擎再重试。自动更新保留已有路径。要主动切换到 Creator 当前选择的引擎，请执行 `npm run resolve-engine`。已有构建依赖仓库无法验证提交时会保留原目录，请检查或移走后再重试。

   `npm run resolve-engine` 读取本机 Cocos Creator 当前选中的 3.8.8 JavaScript 引擎，写入 `config.local.json` 的 `engine`。自定义引擎使用 Git 时，命令只快进当前分支。首次迁移请用新版 CLI 更新，以保留本机缓存和日志。

   安装依赖不会编译引擎。使用自定义引擎时，在配置好 `config.local.json` 的 `engine` 后运行 `npm run compiler:engine`。它使用 Dashboard 登记的 Creator 3.8.8，输入和产物未变化时跳过。内置引擎直接使用已有产物。

   用 `cocos engine-check --project "<工程目录>" --json` 只读检查 CLI 配置的引擎。省略工程时使用默认模块。默认检查 MCP 使用的 Editor，加 `--all` 同时检查 Creator Preview。命令报告 Creator 选择的目录是否一致，分别计算源码、磁盘产物和工程映射摘要。有可信编译记录时再用 Creator 核对实际编译输入。请按需调用，避免在状态轮询中扫描引擎。

   检查完成返回 0，调用方应读取 `state` 和 `reason`。只有 `reusable` 表示已验证可复用。`unverified` 表示证据不足（包括手动编译、旧工程待迁移或缺少 Creator），`missing` 和 `invalid` 表示所需文件缺失或异常，`incremental` 和 `rebuild` 表示检测到输入变化。配置错误等无法完成检查的情况返回非零。查询不会启动 MCP、拉取仓库、写入编译记录或执行编译。结果只描述磁盘状态，不能证明已启动进程加载了相同版本。

   运行 `cocos engine-prepare --project "<工程目录>" --json` 按需准备自定义引擎，同样支持省略工程和添加 `--all`。仅在验证通过时返回 0，`action` 为 `reuse`、`incremental` 或 `rebuild`。手动准备会保留无法核实的已有产物。通过新版工程安装脚本或 Manager 安装更新时，若选中同一自定义引擎，记录缺失、损坏或产物实际变化的 Creator 缓存会自动备份并重建。详见[编译与加载](src/core/engine/readme.md)。

   日常 `npm run build` 复用 `npm run compile`，包含 CLI、预览、平台资源和服务清单。默认 `npm install` 已执行该构建。仅在验证或发布类型包时另行执行 `npm run generate:dts:ci`。确认需要更新 API 快照时运行 `npm run generate:dts`，审查差异后再提交。

   浏览器预览的 SystemJS 随 CLI 构建到 `dist/preview/systemjs`，各工程共享加载器，脚本和导入映射仍按工程生成。修改加载器依赖或构建参数后运行 `npm run build`，再重启服务。

3. **更新**

   ```bash
   git pull --ff-only
   npm install
   npm run resolve-engine
   npm link --ignore-scripts
   ```

## 🚀 快速开始

查看 [快速开始指南](docs/zh/quick-start.md) 了解详细使用步骤。

## 📚 基本命令

```bash
# 创建项目
cocos create --project ./my-project

# 构建项目
cocos build --project ./my-project --platform web-mobile

# 导入项目
cocos import --project ./my-project

# 显示项目信息
cocos info --project ./my-project

# 启动 MCP 服务器
cocos start-mcp-server --project ./my-project --port 9527

# 交互式向导
cocos wizard

# 显示帮助
cocos --help
```

详细命令说明请查看 [Commands 文档](docs/zh/commands.md)。

## 🖥️ 模拟器预览

模拟器构建不在 `npm run build` 内 —— `npm run release` 会自动构建，也可以单独构建：

```bash
# 构建模拟器 native 可执行程序 + runtime 产物
npm run build:simulator

# 只构建 native 可执行程序
npm run build:simulator:native

# 只构建 runtime 产物
npm run build:simulator:runtime
```

对外接口在 `src/lib/simulator/simulator.ts`（类型声明生成在 `packages/cocos-cli-types/simulator.d.ts`）。简介见 [docs/zh/simulator.md](docs/zh/simulator.md)。

## 🛠️ 开发

### 开发模式

```bash
# 构建项目
npm run build

# 链接到全局
npm link

# 测试命令
cocos --help
```

### 故障排除

1. **命令找不到**

   ```bash
   npm list -g --depth=0
   npm unlink -g cocos-cli
   npm link
   ```

2. **编译错误**

   ```bash
   npm run build:clear
   npm run build
   ```

3. **调试模式**

   ```bash
   cocos --debug build --project ./my-project
   ```

## 🔧 开发工具

```bash
# 下载开发工具
npm run download-tools

# 更新仓库依赖
npm run update:repos
```

## 🧪 测试

### 单元测试

```bash
# 运行所有单元测试
npm test

# 运行 asset-db workspace 测试
npm run test:asset-db

# 监听模式运行测试
npm run test:watch

# 生成覆盖率报告
npm run test:coverage

# 静默运行测试
npm run test:quiet
```

### E2E 测试

```bash
# 运行 E2E 测试
npm run test:e2e

# 调试模式运行 E2E 测试（保留测试项目）
npm run test:e2e:debug

# 检查 E2E 测试覆盖率
npm run check:e2e-coverage

# 生成 E2E 覆盖率 HTML 报告
npm run check:e2e-coverage:report
```

### 运行所有测试

```bash
# 运行所有测试（单元 + E2E）
npm run test:all
```

查看更多测试详情：

- [单元测试文档](tests/README.md)
- [E2E 测试文档](e2e/README.md)

## 📖 文档

- [快速开始指南](docs/zh/quick-start.md)
- [工具下载指南](docs/zh/download-tools.md)
- [Commands 文档](docs/zh/commands.md)
- [构建平台适配包开发指南](docs/zh/build-platform.md)

## 🤝 贡献代码

我们欢迎贡献！请查看我们的[贡献指南](CONTRIBUTING.md)开始参与。

该指南涵盖：

- 开发工作流和项目构建
- 运行和编写测试
- 代码风格和格式化
- 调试技巧
- 提交 Pull Request

## 📄 许可证

MIT License - 查看 [LICENSE](LICENSE) 文件了解详情。
