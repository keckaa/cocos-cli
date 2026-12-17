# Cocos CLI 命令

本目录包含 Cocos CLI 的所有命令实现。

## 可用命令

### `cocos create`

创建一个新的 Cocos 项目

**用法:**

```bash
cocos create --path <target-path> [options]
```

**必需参数:**

- `--path <path>` - 目标项目目录（将创建到该路径）

**可选参数:**

- `-t, --type <type>` - 项目类型 (`2d` 或 `3d`，默认: `3d`)

**示例:**

```bash
cocos create --path /path/to/MyGame --type 3d
cocos create --path ./My2dGame --type 2d
```

### `cocos build`

构建 Cocos 项目

**用法:**

```bash
cocos build --project <project-path> [options]
```

**必需参数:**

- `--project <path>` - Cocos 项目路径

**可选参数:**

- `-p, --platform <platform>` - 目标平台 (web-desktop, web-mobile, android, ios, 等)
- `--config <path>` - 指定配置文件路径
- `--log-dest <path>` - 指定日志文件路径
- `--skip-check` - 跳过选项验证
- `--stage <stage>` - 构建阶段 (compile, bundle, 等)

**示例:**

```bash
cocos build --project /path/to/project --platform web-mobile
```

### `cocos start-mcp-server`

启动 MCP (Model Context Protocol) 服务器

**用法:**

```bash
cocos start-mcp-server --project <project-path> [options]
```

**必需参数:**

- `--project <path>` - Cocos 项目路径

**可选参数:**

- `-p, --port <number>` - MCP 服务器固定端口（默认 9527）。请与工程根目录 `.mcp.json` 的 `mcpServers.cocos.url` 保持一致。端口被占用时启动失败，预览服务仍会自动尝试其他端口。

场景子进程启动失败或运行中异常退出时，每隔 2 秒重试，最多重试 3 次。停止会取消待执行的重试。首次启动等待场景就绪或重试结束后才报告 MCP 服务可用。场景仍不可用时会给出警告，资源查询等独立功能仍可使用。

独立服务的 `GET /mcp` 保留 405 响应，通过 `X-Cocos-Scene` 响应头报告场景状态（`ready`、`recovering` 或 `unavailable`）。每个场景进程由 Node.js 在本机回环地址分配调试端口，连接地址见日志中的 `Debugger listening on`。

排查启动慢时，查看工程的 `temp/logs/cocos.log`。耗时单位为毫秒。

- `[MCP] CLI` 记录进程启动到服务报告可用的耗时，其中包含模块加载。`[MCP] startServer` 细分准备、工程启动和最终校验注册。工程启动包含场景重试及等待。
- `launcher:` 和 `asset-db:` 记录工程、引擎、脚本、资源库与构建器的耗时。`asset-db:start-database` 已包含各库启动、特效处理和脚本登记。
- `[Scene] retry=0` 表示首次尝试。每次尝试的 `childReadyMs` 和 `listenersMs` 从同一时刻起算，分别记录收到子进程就绪消息和完成主进程监听器注册的时间，不能相加。`-` 表示尝试结束前未观察到该步骤完成。`totalMs` 不含重试前的等待。

**示例:**

```bash
cocos start-mcp-server --project /path/to/project --port 3000
```

### `cocos wizard`

启动交互式向导

**用法:**

```bash
cocos wizard
```

**描述:**
启动交互式向导，引导你完成项目设置和操作。提供友好的用户界面来执行各种 CLI 操作。

**功能:**

- 🏗️ 构建项目向导
- 🚀 启动 MCP 服务器向导
- ❓ 帮助信息查看

**示例:**

```bash
cocos wizard
```

### `cocos simulator`

构建并启动模拟器预览（对齐编辑器 simulator preview）

**用法:**

```bash
cocos simulator --project <project-path> [options]
```

**必需参数:**

- `-j, --project <path>` - Cocos 项目路径（也可通过 `config.local.json` 的 `project` 字段提供）

**可选参数:**

- `-p, --port <number>` - preview server 端口号 (默认: 9527)
- `-s, --scene <sceneUrlOrUuid>` - 启动场景（uuid 或 `db://` url，默认使用项目启动场景）
- `-e, --engine-path <path>` - Cocos 引擎路径（默认使用内置引擎）
- `--build` - 启动前先构建 native 可执行程序 + runtime 产物
- `--resolution <WxH>` - 模拟器窗口分辨率，如 `960x640`
- `--landscape` - 以横屏启动
- `--show-console` - 显示模拟器控制台窗口

**示例:**

```bash
cocos simulator --project /path/to/project
cocos simulator --project /path/to/project --build --scene db://assets/main.scene
cocos simulator --project /path/to/project --resolution 1280x720 --landscape
```

## 全局选项

所有命令都支持以下全局选项：

- `--config <path>` - 指定配置文件路径
- `--debug` - 启用调试模式
- `--no-interactive` - 禁用交互模式（用于 CI，默认启用交互模式）
