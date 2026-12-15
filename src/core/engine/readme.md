# 3.8.8 引擎编译与加载

CLI 运行、脚本服务和编译命令共用 CLI 根目录下的 `config.local.json` 的 `engine`。相对路径以该目录为基准。内置引擎使用随 Creator 安装的产物，编译命令只用于自定义引擎。

1. 在 Dashboard 登记 Creator 3.8.8，准备好同版本自定义引擎及其依赖。
2. 手动配置 `engine`，或运行 `npm run resolve-engine` 读取 Creator 设置。后者还会对 Git 引擎目录执行 `git pull --ff-only`。
3. 确认 Creator 没有同时编译该引擎，执行 `npm run compiler:engine`。命令本身不拉取源码。它调用 Creator 自带编译器，使用引擎默认模块配置，一次生成 `bin/.cache/dev/editor` 和 `preview`。CLI 通过 `cc/preload` 加载 Editor 产物。

校验记录按引擎真实路径保存在用户目录的 `.cocos-cli/engine`。首次没有可信记录时会重建。之后根据 QuickCompiler 记录的依赖、编译配置和运行产物判断是否跳过，普通源码变更交给 Creator 增量编译。需要完整重建时执行 `npm run compiler:engine -- --force`。

Creator 手动编译后，如果主包字节发生变化，CLI 会按模块名核对每个 `System.register` 的代码。仅注册顺序、增量记录时间戳或导入映射的 JSON 键顺序变化时，可以复用已有产物。模块内容、依赖关系、基础映射或有效编译选项发生变化时会重新编译。升级时，旧校验记录只有在原始产物仍匹配时才能直接沿用。

多个工程可以共用同一个引擎目录。CLI 主进程和场景进程在启动时读取当前工程的模块选择，浏览器在重新加载时读取。它们从 Editor 的 `partial-import-map.json` 和引擎的 `cc.config.json` 在内存中生成导入映射，保留原有外部依赖路径。编辑器使用 Creator 支持的完整模块集和工程选择的 Spine 版本，游戏预览按工程启用的模块计算覆盖规则。已启动的 Node 进程需要重启才能切换已加载的引擎模块。

Creator 生成的最终 `import-map.json` 属于其当前工程。CLI 加载时不会覆盖它，也不会因该文件单独改变而重编主包。若切换模块后实际导出的模块单元发生变化，仍需使用匹配的主包。基础映射或目标实现缺失时，应检查引擎版本与编译结果。

编译会更新自定义引擎的 `bin/.cache/dev`。如果仓库跟踪该目录，Git 会显示产物变动。安装 CLI 依赖、构建 CLI 和启动 MCP 均不触发引擎编译。
