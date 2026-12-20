# 3.8.8 引擎编译与加载

CLI 运行、脚本服务和编译命令共用 CLI 根目录下的 `config.local.json` 的 `engine`。相对路径以该目录为基准。内置引擎使用随 Creator 安装的产物，编译命令只用于自定义引擎。

## 安装团队自定义引擎

在 Dashboard 完成 Creator 3.8.8 安装，并按 CLI 安装流程装好依赖。首次使用无需先打开编辑器。请先退出 Creator 并停止共用引擎的服务，在 cocos-cli 根目录执行 `npm run setup:engine`。该命令会更改当前用户所有 Creator 3.8.8 工程共用的 JavaScript 和原生引擎设置，重新打开编辑器后生效。

默认下载到 cocos-cli 同级的 `cocos-engine-3.8.8` 目录。可用 `npm run setup:engine -- --directory "E:\Cocos Tools\cocos-engine-3.8.8"` 或 `npm run setup:engine -- --directory "/Volumes/Work/Cocos Tools/cocos-engine-3.8.8"` 指定引擎目录。已有配置优先，指定目录仅用于首次安装。

- 已选择团队引擎时原地更新，旧仓库沿用历史迁移逻辑。已有其他自定义仓库、配置损坏或 CLI 和 Creator 自定义路径不一致时停止并提示，保留原配置。
- 首次下载 [团队引擎](https://github.com/keckaa/cocos-engine) 的 `main` 分支。核对版本、Node 适配器及原生目录，通过原有的 Editor、Preview 和模块映射检查后才写入配置。编译失败可直接重试，已下载的目录会复用。
- 只合并 `~/.CocosCreator/profiles/v2/packages/engine.json` 的 `engine.388` 和 CLI 的 `config.local.json` 的 `engine`。不写工程配置，不指定 Creator 内部的配置版本号。
- `engine-check` 的 `creator.matches` 同时反映 JS 与原生引擎选择，`javascriptMatches` 单独反映 JS 路径。原有 `--if-selected` 仍按 JS 路径保护编译缓存。

## 手动配置与本地调试

1. 在 Dashboard 登记 Creator 3.8.8，准备好同版本自定义引擎及其依赖。
2. 手动配置 `engine`，或运行 `npm run resolve-engine` 读取 Creator 设置。后者会获取 Git 上游更新，在共享编译锁内仅快进当前分支。
3. 确认 Creator 没有同时编译该引擎，执行 `npm run compiler:engine`。命令本身不拉取源码。它调用 Creator 自带编译器，使用引擎默认模块配置，一次生成 `bin/.cache/dev/editor` 和 `preview`。CLI 通过 `cc/preload` 加载 Editor 产物。

日常使用 `cocos engine-check --project "<工程目录>" --json` 只读检查，或直接运行 `cocos engine-prepare --project "<工程目录>" --json` 按需准备。两者都可省略工程使用默认模块。默认仅要求 Editor 可用，`--all` 同时要求 Preview。准备成功返回 0 和 `state: reusable`，`action` 标明复用（`reuse`）、增量（`incremental`）或重建（`rebuild`）。编译日志写入标准错误。未验证、缺失、异常或执行失败返回非零，请检查 `reason`。

Manager 安装更新时用 `COCOS_MCP_MANAGER_INSTALL=1` 调用安装脚本。`resolve-engine` 保留已配置路径，只同步与 Creator 指向同一真实目录的引擎。首次配置仍读取 Creator 设置。随后 `cocos engine-prepare --if-selected --json` 仅准备与 Creator 选择一致的引擎。选择不一致或无法确认时只读检查已有产物，保留本地调试目录。手动运行原命令的行为不变。

准备命令可以在空目录首次构建。已有可信记录时，仅在剩余产物匹配时自动处理源码变更和主包缺失或为空的情况。Creator 会同时写两个目标，所以写入前还会核对 Preview。工程间仅映射不同可以复用主包。

**安装和更新**。先停止共用该引擎的服务与 Creator 编译。首次跨过缓存退出 Git 管理的提交时，使用新版 CLI 的 `resolve-engine`。它暂时移开整个 `bin/.cache/dev` 和 `bin/.cache/logs`，快进后放回原处。缓存有暂存改动时停止。发生源码冲突时 Git 拒绝快进，CLI 仍会放回缓存。不要先在旧引擎目录直接拉取。

新版工程安装脚本和 Manager 只为安装后的 `engine-prepare --if-selected` 子进程设置 `COCOS_CLI_MIGRATE_ENGINE=1`。不要全局设置该变量。选择一致时，安装流程核对 Editor 和 Preview。已匹配则复用，普通源码编辑走增量。缺少或损坏编译记录、旧依赖已删除、共享产物发生实质变化时，安装流程备份可识别的 Creator 缓存并调用原编译器重建。工程入口不兼容时无法通过校验。

安装期间编译或校验报错会恢复缓存并保留原记录。修复成功后，引擎根目录旁的 `.cocos-cli-backup-*/dev` 保留最近一次被替换的未验证缓存，位置见安装日志。下次修复同一引擎可能替换这份备份。若异常中断留下 `pending`，先检查并保留需要的文件。普通手动准备继续保留未验证的非空目录。要持续使用手动调试产物，请避开该目录的安装更新。可直接运行 `npm run compiler:engine` 编译本地源码。

同一真实路径下的 CLI 准备与编译共用锁，等待者取得锁后重新检查。Creator 界面不使用该锁，请避免同时编译。编译后会再次核对输入和产物。

校验记录按引擎真实路径保存在用户目录的 `.cocos-cli/engine`。手动执行 `npm run compiler:engine` 且没有可信记录时会重建。之后根据 QuickCompiler 记录的依赖、编译配置和运行产物判断是否跳过，普通源码变更交给 Creator 增量编译。需要完整重建时执行 `npm run compiler:engine -- --force`。

Creator 手动编译后，如果主包字节发生变化，CLI 会按模块名核对每个 `System.register` 的代码。仅注册顺序、增量记录时间戳或导入映射的 JSON 键顺序变化时，可以复用已有产物。模块内容、依赖关系、基础映射或有效编译选项发生变化时，普通手动准备会保留无法核实的本地编译，手动编译命令会重新编译。升级时，旧校验记录只有在原始产物仍匹配时才能直接沿用。

多个工程可以共用同一个引擎目录。CLI 主进程和场景进程在启动时读取当前工程的模块选择，浏览器在重新加载时读取。它们从 Editor 的 `partial-import-map.json` 和引擎的 `cc.config.json` 在内存中生成导入映射，保留原有外部依赖路径。编辑器使用 Creator 支持的完整模块集和工程选择的 Spine 版本，游戏预览按工程启用的模块计算覆盖规则。已启动的 Node 进程需要重启才能切换已加载的引擎模块。

Creator 生成的最终 `import-map.json` 属于其当前工程。CLI 加载时不会覆盖它，也不会因该文件单独改变而重编主包。若切换模块后实际导出的模块单元发生变化，仍需使用匹配的主包。基础映射或目标实现缺失时，应检查引擎版本与编译结果。

编译会更新自定义引擎的 `bin/.cache/dev`。如果仓库跟踪该目录，Git 会显示产物变动。安装 CLI 依赖、构建 CLI 和启动 MCP 均不触发引擎编译。

## MCP 引擎运行版本

`engine-check --project "<工程目录>" --json` 的 `engineRuntimeDigest` 对应 Node 加载的 Editor 文件、选中的 Node 适配器和工程实际使用的 Editor 导入映射。即使加上 `--all`，该字段也只描述 Editor。原有 `mappingDigest` 仍覆盖工程的两套映射。运行摘要相同仅说明运行内容匹配，源码与产物的对应关系由 `state` 单独表示。

运行摘要沿用编译检查的模块比较方式。Creator 只调整具名模块注册顺序时，`artifactsDigest` 仍反映主包字节变化，`engineRuntimeDigest` 保持不变。模块名、依赖或代码变化都会改变运行摘要。遇到重复模块名、额外顶层语句或无法解析的主包时，运行摘要按原始字节计算。升级到此版本后应重启旧 MCP 进程，使两端使用相同的摘要算法。

MCP 启动前后核对引擎文件，并将交给加载器的映射计入 `cocos.externalSnapshot` v2 的 `environment.engineRuntimeDigest`。外部快照准备前和签发回执前会重新读取磁盘及工程配置。旧进程仍报告加载时的版本。若磁盘已验证可复用但运行摘要不一致，重启该工程的 MCP 即可。服务状态查询、普通启动和本地调试不会触发编译。
