// Runs inside Creator's Electron in Node mode, from either the source checkout or dist.
const fs = require('node:fs');
const { homedir } = require('node:os');
const { join } = require('node:path');
const { createRequire } = require('node:module');
const { createHash } = require('node:crypto');
const lockfile = require('proper-lockfile');

function readJson(file) {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function readCache(file) {
    try {
        return readJson(file);
    } catch (error) {
        if (error.code === 'ENOENT' || error instanceof SyntaxError) return null;
        throw error;
    }
}

function fileHash(file) {
    return createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

function digest(files, metadata) {
    const hash = createHash('sha256').update(JSON.stringify(metadata));
    for (const file of [...files].sort()) {
        hash.update(file).update(fileHash(file));
    }
    return hash.digest('hex');
}

// Reuse QuickCompiler's dependency graph, including sources outside cc.config.json's globs.
function snapshot(root, out, record, previous) {
    if (record?.options?.rootDir !== root || record.options.outDir !== out || record.targets?.length !== 2) return null;
    const outputs = ['VERSION', '.incremental.json', 'editor/loader.js'].map(file => join(out, file));
    const inputs = Object.create(null);
    let changed = false;
    let needsRebuild = false;
    function watch(file, time) {
        const path = join(root, file);
        inputs[file] ??= fileHash(path);
        const modified = fs.statSync(path).mtimeMs !== time;
        if (!previous) {
            if (modified) throw new Error(`编译期间引擎输入已更改 ${file}`);
        } else if (previous.inputs[file] !== inputs[file]) {
            changed = true;
            // QuickCompiler only checks times. A preserved timestamp would reuse stale code.
            if (!modified) needsRebuild = true;
        }
    }
    try {
        for (const [index, dir] of ['editor', 'preview'].entries()) {
            const target = record.targets[index];
            if (!target?.files || !target.externalDependencyWatchFiles || !target.externalDependencyImportMap) return null;
            for (const [file, info] of Object.entries(target.files)) {
                if (!info?.status) return null;
                if (!file.startsWith('\0')) watch(file, info.fileTime);
            }
            for (const [file, time] of Object.entries(target.externalDependencyWatchFiles)) watch(file, time);
            for (const file of ['import-map.json', 'partial-import-map.json', 'bundled/index.js']) {
                outputs.push(join(out, dir, file));
            }
            const external = join(out, dir, 'external');
            for (const file of Object.values(target.externalDependencyImportMap)) {
                if (!fs.existsSync(join(external, decodeURIComponent(file)))) return null;
            }
            for (const file of fs.readdirSync(external, { recursive: true })) {
                if (file.endsWith('.js')) outputs.push(join(external, file));
            }
        }
        return { inputs, outputs: digest(outputs, record.version), changed, needsRebuild };
    } catch (error) {
        if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return null;
        throw error;
    }
}

async function compile(root, out, version, settings, force) {
    const app = join(process.resourcesPath, 'app.asar');
    if (readJson(join(app, 'package.json')).version !== version || readJson(join(root, 'package.json')).version !== version) {
        throw new Error(`Creator 和引擎必须同时为 ${version}`);
    }
    const compiler = require(join(app, 'builtin/engine/static/engine-compiler/dist/index.js'));
    // Creator reads the selected Spine version and generates both import maps through this profile.
    global.Editor = { Project: {}, Profile: { getProject: () => settings } };
    const quick = createRequire(join(app, 'package.json')).resolve('@editor/quick-compiler');
    const glob = createRequire(quick)('globby');
    for (const dir of [join(root, 'bin'), join(root, 'bin/.cache'), out]) {
        if (fs.lstatSync(dir, { throwIfNoEntry: false })?.isSymbolicLink()) throw new Error(`不能清理链接目录 ${dir}`);
    }
    fs.mkdirSync(join(root, 'bin/.cache'), { recursive: true });
    const release = await lockfile.lock(root, { lockfilePath: join(root, 'bin/.cache/cli-compile.lock'), stale: 120000 });
    try {
        const cache = join(homedir(), '.cocos-cli', 'engine');
        fs.mkdirSync(cache, { recursive: true });
        const stamp = join(cache, createHash('sha256').update(root).digest('hex') + '.json');
        const incremental = join(out, '.incremental.json');
        const configFiles = ['cc.config.json', 'editor/engine-features/render-config.json', 'tsconfig.json'].map(file => join(root, file));
        const entries = await glob(readJson(configFiles[0]).includes, { cwd: root });
        const config = digest(configFiles, [settings, entries.sort()]);
        const previous = force ? null : readCache(stamp);
        const current = typeof previous?.inputs === 'object' && previous.inputs && snapshot(root, out, readCache(incremental), previous);
        const intact = current && previous.config === config && previous.outputs === current.outputs;
        if (intact && !current.changed) {
            console.log(`${version} 引擎输入和产物未变化，跳过编译。`);
            return;
        }
        fs.rmSync(stamp, { force: true });
        // QuickCompiler tracks mtimes. Only reuse its transform cache for edits it can see.
        // Missing VERSION tells Creator itself to invalidate the cache before rebuilding.
        if (!intact || current.needsRebuild) fs.rmSync(join(out, 'VERSION'), { force: true });
        await compiler.compileEngine(root, true, { isNativeScene: false });
        const result = snapshot(root, out, readJson(incremental));
        if (!result) throw new Error('Creator 编译记录或引擎产物不完整');
        fs.writeFileSync(stamp, JSON.stringify({ config, inputs: result.inputs, outputs: result.outputs }));
    } finally {
        await release();
    }
}

module.exports = { snapshot };

if (require.main === module) {
    const [root, out, version, settings, flag] = process.argv.slice(2);
    compile(root, out, version, JSON.parse(settings), flag === '--force').catch((error) => {
        console.error(error);
        process.exitCode = 1;
    });
}
