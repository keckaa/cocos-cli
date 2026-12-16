# 3.8.8 引擎编译与加载

CLI 运行、脚本服务和编译命令共用 CLI 根目录下的 `config.local.json` 的 `engine`。相对路径以该目录为基准。内置引擎使用随 Creator 安装的产物，编译命令只用于自定义引擎。

1. 在 Dashboard 登记 Creator 3.8.8，准备好同版本自定义引擎及其依赖。
2. 手动配置 `engine`，或运行 `npm run resolve-engine` 读取 Creator 设置。后者还会对 Git 引擎目录执行 `git pull --ff-only`。
3. 确认 Creator 没有同时编译该引擎，执行 `npm run compiler:engine`。命令本身不拉取源码。它调用 Creator 自带编译器，使用引擎默认模块配置，一次生成 `bin/.cache/dev/editor` 和 `preview`。CLI 通过 `cc/preload` 加载 Editor 产物。

日常使用 `cocos engine-check --project "<工程目录>" --json` 只读检查，或直接运行 `cocos engine-prepare --project "<工程目录>" --json` 按需准备。两者都可省略工程使用默认模块。默认仅要求 Editor 可用，`--all` 同时要求 Preview。准备成功返回 0 和 `state: reusable`，`action` 标明复用（`reuse`）、增量（`incremental`）或重建（`rebuild`）。编译日志写入标准错误。未验证、缺失、异常或执行失败返回非零，请检查 `reason`。

Manager 安装更新时用 `COCOS_MCP_MANAGER_INSTALL=1` 调用安装脚本。`resolve-engine` 保留已配置路径，只同步与 Creator 指向同一真实目录的引擎。首次配置仍读取 Creator 设置。随后 `cocos engine-prepare --if-selected --json` 仅准备与 Creator 选择一致的引擎。选择不一致或无法确认时只读检查已有产物，保留本地调试目录。手动运行原命令的行为不变。

准备命令可以在空目录首次构建。已有可信记录时，仅在剩余产物匹配时自动处理源码变更和主包缺失或为空的情况。Creator 会同时写两个目标，所以写入前还会核对 Preview。工程间仅映射不同可以复用主包。

**首次升级**。新版工程安装脚本和 Manager 只为安装后的 `engine-prepare --if-selected` 子进程设置 `COCOS_CLI_MIGRATE_ENGINE=1`。不要全局设置该变量。Creator 和 CLI 选择同一个自定义引擎、当前账户下该真实路径的 CLI 记录文件不存在、旧目录有 `VERSION` 和包含两个目标文件表的 `.incremental.json` 时，CLI 在共享编译锁内将整个 `bin/.cache/dev` 移到引擎根目录旁的 `.cocos-cli-backup-*/dev`，通过 Creator 重建并校验。旧记录中的路径可能来自另一台机器，只用于识别缓存。正常报错或工程入口校验未通过时恢复旧目录。成功后可从日志中的备份找回调试文件，确认无需保留后可删除备份。升级前请停止共用引擎的服务和 Creator 编译。

普通手动准备保留无法核实的非空目录。已有记录文件损坏、已有记录对应的产物被手工修改，或无法识别旧缓存时，安装流程同样保留现场。要切换回当前源码，请先保存调试改动，再显式运行 `npm run compiler:engine`。切换系统账户、移动引擎或删除记录后，原记录可能无法找到。若要保留当前调试版本作为活动版本，请勿在此目录执行首次升级。

同一真实路径下的 CLI 准备与编译共用锁，等待者取得锁后重新检查。Creator 界面不使用该锁，请避免同时编译。编译后会再次核对输入和产物。

校验记录按引擎真实路径保存在用户目录的 `.cocos-cli/engine`。手动执行 `npm run compiler:engine` 且没有可信记录时会重建。之后根据 QuickCompiler 记录的依赖、编译配置和运行产物判断是否跳过，普通源码变更交给 Creator 增量编译。需要完整重建时执行 `npm run compiler:engine -- --force`。

Creator 手动编译后，如果主包字节发生变化，CLI 会按模块名核对每个 `System.register` 的代码。仅注册顺序、增量记录时间戳或导入映射的 JSON 键顺序变化时，可以复用已有产物。模块内容、依赖关系、基础映射或有效编译选项发生变化时，按需准备会保留无法核实的本地编译，手动编译命令会重新编译。升级时，旧校验记录只有在原始产物仍匹配时才能直接沿用。

多个工程可以共用同一个引擎目录。CLI 主进程和场景进程在启动时读取当前工程的模块选择，浏览器在重新加载时读取。它们从 Editor 的 `partial-import-map.json` 和引擎的 `cc.config.json` 在内存中生成导入映射，保留原有外部依赖路径。编辑器使用 Creator 支持的完整模块集和工程选择的 Spine 版本，游戏预览按工程启用的模块计算覆盖规则。已启动的 Node 进程需要重启才能切换已加载的引擎模块。

Creator 生成的最终 `import-map.json` 属于其当前工程。CLI 加载时不会覆盖它，也不会因该文件单独改变而重编主包。若切换模块后实际导出的模块单元发生变化，仍需使用匹配的主包。基础映射或目标实现缺失时，应检查引擎版本与编译结果。

编译会更新自定义引擎的 `bin/.cache/dev`。如果仓库跟踪该目录，Git 会显示产物变动。安装 CLI 依赖、构建 CLI 和启动 MCP 均不触发引擎编译。

## MCP 引擎运行版本

`engine-check --project "<工程目录>" --json` 的 `engineRuntimeDigest` 对应 Node 加载的 Editor 文件、选中的 Node 适配器和工程实际使用的 Editor 导入映射。即使加上 `--all`，该字段也只描述 Editor。原有 `mappingDigest` 仍覆盖工程的两套映射。运行摘要相同仅说明运行内容匹配，源码与产物的对应关系由 `state` 单独表示。

运行摘要沿用编译检查的模块比较方式。Creator 只调整具名模块注册顺序时，`artifactsDigest` 仍反映主包字节变化，`engineRuntimeDigest` 保持不变。模块名、依赖或代码变化都会改变运行摘要。遇到重复模块名、额外顶层语句或无法解析的主包时，运行摘要按原始字节计算。升级到此版本后应重启旧 MCP 进程，使两端使用相同的摘要算法。

MCP 启动前后核对引擎文件，并将交给加载器的映射计入 `cocos.externalSnapshot` v2 的 `environment.engineRuntimeDigest`。外部快照准备前和签发回执前会重新读取磁盘及工程配置。旧进程仍报告加载时的版本。若磁盘已验证可复用但运行摘要不一致，重启该工程的 MCP 即可。服务状态查询、普通启动和本地调试不会触发编译。
