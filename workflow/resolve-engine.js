/**
 * 从本机 Cocos Creator 设置解析 3.8.8 JavaScript 引擎，写入 config.local.json 的 engine。
 * CLI 使用 JavaScript 引擎下的 native，单独核对 Creator 是否也选择了该原生引擎。
 * 版本常量与 src/engine-root.ts 的 REQUIRED_ENGINE_VERSION 保持一致。
 */
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const { planMigration, switchHistory } = require('./engine-migration');
const nodeAdapters = require('../packages/cc-module/node-adapters');

const REQUIRED_ENGINE_VERSION = '3.8.8';

class ResolveEngineError extends Error {
    constructor(message) {
        super(message);
        this.name = 'ResolveEngineError';
    }
}

function profileKey(version) {
    return version.replace(/\./g, '');
}

function readJson(filePath, missingHint = '') {
    try {
        return JSON.parse(fs.readFileSync(filePath, 'utf-8'));
    } catch (error) {
        if (error.code === 'ENOENT') throw new ResolveEngineError(`${missingHint}${filePath} 不存在。`);
        if (error instanceof SyntaxError) throw new ResolveEngineError(`无法解析 ${filePath}`);
        throw error;
    }
}

function toConfigPath(enginePath) {
    return path.resolve(enginePath).replace(/\\/g, '/');
}

function resolveCreatorInstall(homeDir) {
    const editorJson = path.join(homeDir, '.Cocos', 'profiles', 'editor.json');
    const hint = `请在 Dashboard 确认已安装 Creator ${REQUIRED_ENGINE_VERSION} 后重试。`;
    const data = readJson(editorJson, hint);
    const list = data && data.editor && data.editor.Creator3D;
    if (!Array.isArray(list)) {
        throw new ResolveEngineError(`${hint}${editorJson} 没有 editor.Creator3D。`);
    }

    const matches = list.filter((item) => item && item.version === REQUIRED_ENGINE_VERSION);
    if (matches.length === 0) {
        throw new ResolveEngineError(`${hint}${editorJson} 没有 version 为 ${REQUIRED_ENGINE_VERSION} 的 Creator3D。`);
    }
    if (matches.length > 1) {
        const dists = matches.map((item) => item.unzipDist || '(空)').join('\n');
        throw new ResolveEngineError(`${editorJson} 有多条 ${REQUIRED_ENGINE_VERSION} 的 Creator3D：\n${dists}`);
    }

    const { unzipDist, state, progress } = matches[0];
    if ((state && state !== 'success') || (progress && progress !== 'finish')) {
        throw new ResolveEngineError(`请先在 Dashboard 完成 Creator ${REQUIRED_ENGINE_VERSION} 的安装。`);
    }
    if (typeof unzipDist !== 'string' || unzipDist.trim() === '') {
        throw new ResolveEngineError(`${editorJson} 的 ${REQUIRED_ENGINE_VERSION} 缺少 unzipDist。`);
    }
    return path.resolve(unzipDist);
}

function creatorPaths(install, platform = process.platform) {
    if (platform === 'darwin') {
        const app = install.endsWith('.app') ? install : path.join(install, 'CocosCreator.app');
        const contents = path.join(app, 'Contents');
        return {
            executable: path.join(contents, 'MacOS', 'CocosCreator'),
            resources: path.join(contents, 'Resources'),
        };
    }
    return { executable: path.join(install, 'CocosCreator.exe'), resources: path.join(install, 'resources') };
}

function resolveBuiltinEngine(homeDir) {
    const { resources } = creatorPaths(resolveCreatorInstall(homeDir));
    return path.join(resources, 'resources', '3d', 'engine');
}

const engineKey = profileKey(REQUIRED_ENGINE_VERSION);

function engineProfile(homeDir) {
    return path.join(homeDir, '.CocosCreator', 'profiles', 'v2', 'packages', 'engine.json');
}

function requireObject(value, name) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
        throw new ResolveEngineError(`${name} 不是对象，未修改。`);
    }
    return value;
}

function javascriptSelection(homeDir, data = readJson(engineProfile(homeDir)), builtin) {
    const file = engineProfile(homeDir);
    requireObject(data, file);
    const engines = data.engine === undefined ? {} : requireObject(data.engine, file);
    const entry = engines[engineKey] === undefined ? {} : requireObject(engines[engineKey], file);
    const native = entry.native === undefined ? {} : requireObject(entry.native, file);
    const nativeBuiltin = native.builtin === undefined ? true : native.builtin;
    if (typeof nativeBuiltin !== 'boolean') throw new ResolveEngineError(`${file} 的 native.builtin 无效。`);
    // Creator defaults both switches to true, but an incomplete custom path is ambiguous.
    if (entry.javascript === undefined && !builtin) {
        throw new ResolveEngineError(`${file} 没有 engine.${engineKey}.javascript。`);
    }
    const js = entry.javascript === undefined ? {} : requireObject(entry.javascript, file);
    if (js.builtin === false) {
        if (typeof js.custom !== 'string' || !js.custom.trim()) {
            throw new ResolveEngineError(`${file} 的 engine.${engineKey}.javascript.custom 为空。`);
        }
        if (builtin && !path.isAbsolute(js.custom.trim())) throw new ResolveEngineError(`${file} 的引擎路径必须是绝对路径。`);
        return { path: path.resolve(js.custom.trim()), builtin: false, nativeBuiltin };
    }
    if (js.builtin === true || (builtin && js.builtin === undefined && !js.custom)) {
        return { path: builtin || resolveBuiltinEngine(homeDir), builtin: true, nativeBuiltin };
    }
    throw new ResolveEngineError(`${file} 的 engine.${engineKey}.javascript.builtin 无效。`);
}

function resolveJavascriptEngine(homeDir) {
    return javascriptSelection(homeDir).path;
}

function assertEngineVersion(enginePath) {
    const pkgPath = path.join(enginePath, 'package.json');
    if (!fs.existsSync(pkgPath)) {
        throw new ResolveEngineError(`引擎目录缺少 package.json: ${enginePath}`);
    }

    let version = '';
    try {
        version = JSON.parse(fs.readFileSync(pkgPath, 'utf-8')).version;
    } catch {
        throw new ResolveEngineError(`无法解析 ${pkgPath}`);
    }

    if (version !== REQUIRED_ENGINE_VERSION) {
        throw new ResolveEngineError(`引擎版本是 ${version || '未知'}，需要 ${REQUIRED_ENGINE_VERSION}。路径: ${enginePath}`);
    }
    return enginePath;
}

function creatorSelection(homeDir, root) {
    try {
        const selected = javascriptSelection(homeDir);
        const javascriptMatches = fs.existsSync(selected.path) && fs.realpathSync(selected.path) === root;
        return { ...selected, javascriptMatches, matches: javascriptMatches && selected.nativeBuiltin === selected.builtin };
    } catch (error) {
        return { error: error.message };
    }
}

function assertNodeAdapters(root, selected) {
    for (const file of Object.values(nodeAdapters(root))) {
        const stat = fs.statSync(file, { throwIfNoEntry: false });
        if (stat?.isFile() && stat.size) continue;
        const hint = selected.matches === false || selected.error
            ? `Creator 当前设置: ${selected.path ?? selected.error}。确认需要改用 Creator 所选的兼容引擎后，请在 cocos-cli 目录执行 npm run resolve-engine。`
            : '请在 Creator 中选择带 Node 适配器的 3.8.8 引擎。已有 CLI 配置时请确认是否需要同步修改 config.local.json。';
        throw new ResolveEngineError(`引擎缺少有效的 Node 适配器: ${file}。未修改 CLI 引擎配置。${hint}`);
    }
}

function readConfig(file) {
    return fs.existsSync(file) ? requireObject(readJson(file), file) : {};
}

async function resolveAndWrite(homeDir, workspace, options = {}) {
    const configPath = path.join(workspace, 'config.local.json');
    const config = readConfig(configPath);
    // An automatic update must not replace a developer's CLI selection.
    let selected;
    const keep = options.preserveConfigured && typeof config.engine === 'string' && config.engine.trim();
    const save = () => fs.writeFileSync(configPath, `${JSON.stringify(config, null, 4)}\n`);
    if (keep) {
        const configured = assertEngineVersion(path.resolve(workspace, config.engine));
        selected = creatorSelection(homeDir, fs.realpathSync(configured));
        if (!selected.javascriptMatches) {
            assertNodeAdapters(configured, selected);
            console.warn(`保留 CLI 引擎 ${configured}，跳过拉取。Creator 设置: ${selected.path ?? selected.error}`);
            return config.engine;
        }
    } else {
        selected = javascriptSelection(homeDir);
        config.engine = toConfigPath(assertEngineVersion(selected.path));
        // Manual resolve-engine intentionally records the selection before pulling.
        if (!options.preserveConfigured && !options.checkOnly) save();
    }
    const update = !selected.builtin && await pullEngineIfRepository(selected.path, options.pullGit);
    if (options.preserveConfigured) {
        // A fast-forward can supply missing adapters. Check the resulting checkout before saving.
        if (!options.checkOnly || !update?.pending) {
            if (!selected.builtin && !options.checkOnly) assertEngineVersion(selected.path);
            assertNodeAdapters(selected.path, selected);
        }
        if (!keep && !options.checkOnly) save();
    }
    return config.engine;
}

function isGitRepository(dir) {
    return fs.existsSync(path.join(dir, '.git'));
}

async function checkEngineUpdate(homeDir, workspace) {
    let fetched;
    await resolveAndWrite(homeDir, workspace, {
        preserveConfigured: true, checkOnly: true,
        pullGit: async enginePath => {
            fetched = await pullGitRepository(enginePath, { checkOnly: true });
            return fetched;
        },
    });
    return fetched;
}

function engineGit(root) {
    return (...args) => execFileSync('git', ['-C', root, ...args], { encoding: 'utf8', stdio: ['inherit', 'pipe', 'inherit'] }).trim();
}

async function pullGitRepository(enginePath, { checkOnly = false, fetched } = {}) {
    const root = fs.realpathSync(enginePath);
    const git = engineGit(root);
    const caches = ['bin/.cache/dev', 'bin/.cache/logs'];
    console.log(`>> ${checkOnly ? '预检' : '更新'}引擎（仅快进）: ${root}`);
    if (fetched && fetched.root !== root) throw new ResolveEngineError('引擎目录已改变，请重新执行更新。');
    const migration = planMigration(git, fetched);
    if (!migration && !fetched) git('fetch');
    const target = migration?.target ?? git('rev-parse', '--verify', '@{upstream}^{commit}');
    if (fetched && !migration && fetched.target !== target) {
        throw new ResolveEngineError('引擎更新目标已改变，请重新执行更新。');
    }
    const update = (preview) => {
        const head = migration?.base ?? git('rev-parse', 'HEAD');
        if (head === target) return;
        if (preview && !migration && git('merge-base', head, target) !== head) {
            throw new ResolveEngineError(`引擎无法快进，请先检查本地分支: ${root}`);
        }
        const merge = () => {
            if (preview) {
                // Refresh stat-only changes before Git checks the worktree.
                git('update-index', '-q', '--refresh');
                return git('read-tree', '--dry-run', '-m', '-u', head, target);
            }
            return git('merge', '--quiet', '--ff-only', '--no-autostash', '--no-overwrite-ignore', target);
        };
        // Only the transition from tracked to explicitly ignored Creator caches
        // requires intervention. Git handles all other changes and conflicts.
        if (!git('ls-tree', '--name-only', 'HEAD', '--', ...caches) ||
            git('ls-tree', '--name-only', target, '--', ...caches) ||
            !git('ls-tree', '--name-only', target, '--', 'bin/.gitignore')) return merge();
        const rules = git('show', target + ':bin/.gitignore').split(/\r?\n/);
        if (!rules.includes('/.cache/dev/') || !rules.includes('/.cache/logs/')) return merge();
        git('merge-base', '--is-ancestor', head, target);
        if (git('diff', '--cached', '--name-only', '--', ...caches)) {
            throw new ResolveEngineError('引擎缓存存在已暂存的修改，请先处理暂存区。');
        }
        // The cache moves aside under the lock. Check only incoming source paths here.
        if (preview) {
            const exclude = caches.map(dir => ':(exclude)' + dir);
            const incoming = new Set(git('diff', '--name-only', '--no-renames', '-z', head, target, '--', ...exclude).split('\0'));
            const local = git('diff', '--name-only', '--no-renames', '-z', head, '--', ...exclude);
            const conflict = local.split('\0').find(file => file && incoming.has(file));
            if (conflict) throw new ResolveEngineError(`引擎更新会覆盖本地修改: ${conflict}`);
            return;
        }
        const temp = fs.mkdtempSync(path.join(root, 'bin/.cache/cli-upgrade-'));
        const moved = [];
        try {
            for (const cache of caches) {
                const from = path.join(root, cache);
                const to = path.join(temp, path.basename(cache));
                if (!fs.lstatSync(from, { throwIfNoEntry: false })) continue;
                fs.renameSync(from, to);
                moved.push({ from, to });
            }
            merge();
        } finally {
            for (const { from, to } of moved) {
                if (fs.lstatSync(from, { throwIfNoEntry: false })) {
                    throw new ResolveEngineError(`迁移期间有其他进程写入 ${from}，原缓存保留在 ${temp}`);
                }
                fs.renameSync(to, from);
            }
            fs.rmdirSync(temp);
        }
    };
    if (checkOnly) {
        update(true);
        return { root, target, pending: !!migration || git('rev-parse', 'HEAD') !== target, legacy: migration?.legacy };
    }
    const { withCompileLock } = require(fs.existsSync(path.join(__dirname, '../src/core/engine/compile-worker.js'))
        ? '../src/core/engine/compile-worker' : '../dist/core/engine/compile-worker');
    await withCompileLock(root, path.join(root, caches[0]), () => {
        if (migration) {
            const checked = planMigration(git, { legacy: migration.legacy, target });
            update(true);
            switchHistory(git, checked);
        } else if (git('rev-parse', '--verify', '@{upstream}^{commit}') !== target) {
            throw new ResolveEngineError('引擎更新目标已改变，请重新执行更新。');
        }
        update(false);
    });
}

function pullEngineIfRepository(enginePath, pullGit = pullGitRepository) {
    if (!isGitRepository(enginePath)) {
        console.log(`引擎不是 git 仓库，跳过拉取: ${enginePath}`);
        return;
    }
    return pullGit(enginePath);
}

async function main() {
    try {
        const enginePath = await resolveAndWrite(require('os').homedir(), path.join(__dirname, '..'), {
            preserveConfigured: process.env.COCOS_MCP_MANAGER_INSTALL === '1',
            pullGit: root => pullGitRepository(root, {
                fetched: process.env.COCOS_MCP_FETCHED_ENGINE && JSON.parse(process.env.COCOS_MCP_FETCHED_ENGINE),
            }),
        });
        console.log(`config.local.json engine: ${enginePath}`);
    } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        console.error(`Error: ${message}`);
        process.exit(1);
    }
}

if (require.main === module) {
    main();
}

module.exports = {
    REQUIRED_ENGINE_VERSION,
    ResolveEngineError,
    engineProfile, engineKey, readConfig, javascriptSelection, toConfigPath,
    assertEngineVersion, assertNodeAdapters, isGitRepository, engineGit,
    resolveAndWrite,
    checkEngineUpdate,
    supportsEngineMigration: true,
    pullGitRepository,
    resolveJavascriptEngine,
    creatorSelection,
    resolveCreatorInstall,
    creatorPaths,
};
