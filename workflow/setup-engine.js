'use strict';

// Explicit opt-in: resolve-engine and the old project installer must not change Creator preferences.
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { homedir } = require('node:os');
const { isDeepStrictEqual, parseArgs } = require('node:util');
const UpdateRepo = require('./update-repo');
const { repository, mainSource } = require('./engine-migration');
const {
    REQUIRED_ENGINE_VERSION: version, engineKey, engineProfile, readConfig, javascriptSelection,
    creatorPaths, resolveCreatorInstall, toConfigPath, assertEngineVersion, assertNodeAdapters,
    isGitRepository, engineGit, pullGitRepository,
} = require('./resolve-engine');

function sameDirectory(a, b) {
    return fs.existsSync(a) && fs.existsSync(b) && fs.realpathSync(a) === fs.realpathSync(b);
}

function requireTeamEngine(root) {
    if (!isGitRepository(root) || !mainSource(engineGit(root))) {
        throw new Error(`不是团队引擎的 main 分支，保留已有目录和配置，请检查 ${root}`);
    }
    assertEngineVersion(root);
}

async function prepare(root) {
    // Fresh source installations have not built dist yet.
    const source = fs.existsSync(path.join(__dirname, '../src/core/engine/engine-check.ts'));
    if (source) require('tsx/cjs');
    const { prepareInstallation } = require(source ? '../src/core/engine/engine-check' : '../dist/core/engine/engine-check');
    const result = await prepareInstallation(root);
    if (result.state !== 'reusable') throw new Error(`引擎准备失败，未切换配置: ${result.detail || result.reason}`);
    console.log(`引擎准备完成 (${result.action}): ${root}`);
}

function writeConfig(file, data) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const temp = file + '.' + randomUUID() + '.tmp';
    const mode = (fs.statSync(file, { throwIfNoEntry: false })?.mode ?? 0o600) & 0o777;
    try {
        fs.writeFileSync(temp, Buffer.isBuffer(data) ? data : JSON.stringify(data, null, 2) + '\n', { flag: 'wx', mode });
        fs.renameSync(temp, file);
    } finally {
        fs.rmSync(temp, { force: true });
    }
}

async function setupEngine(home, workspace, { directory, checkOnly = false, fetched, prepareEngine = prepare } = {}) {
    const profileFile = engineProfile(home);
    const configFile = path.join(workspace, 'config.local.json');
    for (const file of [profileFile, configFile]) {
        if (fs.lstatSync(file, { throwIfNoEntry: false })?.isSymbolicLink()) {
            throw new Error(`配置是符号链接，请手动确认，未修改 ${file}`);
        }
    }
    const profile = readConfig(profileFile);
    const config = readConfig(configFile);
    const { executable, resources } = creatorPaths(resolveCreatorInstall(home));
    for (const file of [executable, path.join(resources, 'app.asar')]) {
        if (!fs.statSync(file, { throwIfNoEntry: false })?.isFile()) {
            throw new Error(`请先在 Dashboard 完成 Creator ${version} 安装，缺少 ${file}`);
        }
    }
    if (directory !== undefined && !path.isAbsolute(directory)) throw new Error('引擎安装目录必须是绝对路径');
    if (config.engine !== undefined && typeof config.engine !== 'string') throw new Error(`${configFile} 的 engine 无效`);
    const configured = config.engine?.trim() && path.resolve(workspace, config.engine);
    const builtin = path.join(resources, 'resources/3d/engine');
    const selected = javascriptSelection(home, profile, builtin);
    const local = configured && !sameDirectory(configured, builtin) ? configured : undefined;
    if (local && !selected.builtin && !sameDirectory(local, selected.path)) {
        throw new Error(`CLI 与 Creator 使用不同的自定义引擎，已保留两者：${local} 和 ${selected.path}`);
    }
    const existing = selected.builtin ? local : selected.path;
    const target = existing || (directory && path.resolve(directory)) || path.resolve(workspace, '..', 'cocos-engine-' + version);
    const stat = fs.lstatSync(target, { throwIfNoEntry: false });
    const missing = !stat || (!existing && stat.isDirectory() && !fs.readdirSync(target).length);
    if (missing && existing) throw new Error(`已配置的引擎目录不存在，请检查 ${target}`);
    const changeCreator = selected.builtin || selected.nativeBuiltin;
    const changeCli = !local;
    if (missing) {
        if (fetched && (!fetched.clone || fetched.root !== target)) throw new Error('引擎安装目标已改变，请重新检查。');
        if (checkOnly) return { root: target, pending: true, clone: true };
        const ok = await new UpdateRepo().cloneRepository('Creator ' + version, {
            repo: repository, branch: 'main', dist: target,
        }, { missingOnly: true });
        if (!ok) throw new Error(`团队引擎下载失败，未切换配置，请检查网络及磁盘空间后重试：${target}`);
    }
    if (!missing && fetched?.clone) throw new Error('预检后引擎目录已被使用，请重新检查。');
    const root = fs.realpathSync(target);
    requireTeamEngine(root);
    let update;
    if (!missing) {
        update = await pullGitRepository(root, { checkOnly, fetched });
        if (checkOnly && update.pending) return update;
        assertEngineVersion(root);
    }
    assertNodeAdapters(root, selected);
    for (const file of ['native/CMakeLists.txt', 'native/external/CMakeLists.txt']) {
        const stat = fs.statSync(path.join(root, file), { throwIfNoEntry: false });
        if (!stat?.isFile() || !stat.size) throw new Error(`原生引擎不完整，缺少 ${file}，未切换配置。`);
    }
    if (checkOnly) return { ...update, pending: changeCreator || changeCli };
    // QuickCompiler records absolute paths. Prepare in the final directory, never in clone staging.
    await prepareEngine(root);
    if (!isDeepStrictEqual(profile, readConfig(profileFile)) || !isDeepStrictEqual(config, readConfig(configFile))) {
        throw new Error('准备期间 Creator 或 CLI 配置已改变，未切换引擎，请重新执行。');
    }
    if (!changeCreator && !changeCli) return root;
    const custom = toConfigPath(root);
    const previous = changeCli && fs.existsSync(configFile) ? fs.readFileSync(configFile) : null;
    if (changeCli) writeConfig(configFile, { ...config, engine: custom });
    if (changeCreator) {
        profile.engine ??= {};
        const entry = profile.engine[engineKey] ??= {};
        if (selected.builtin) entry.javascript = { ...entry.javascript, builtin: false, custom };
        entry.native = { ...entry.native, builtin: false };
        try {
            writeConfig(profileFile, profile);
        } catch (error) {
            if (changeCli) {
                if (previous) writeConfig(configFile, previous);
                else fs.unlinkSync(configFile);
            }
            throw error;
        }
        console.log(`已设置 Creator ${version} 全局 JavaScript 和原生引擎，重新打开编辑器后生效。`);
    }
    return root;
}

if (require.main === module) {
    async function main() {
        const { values } = parseArgs({ options: { directory: { type: 'string' } } });
        await setupEngine(homedir(), path.join(__dirname, '..'), { directory: values.directory });
    }
    main().catch(error => {
        console.error(error.message);
        process.exitCode = 1;
    });
}

module.exports = { setupEngine };
