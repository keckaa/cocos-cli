// Runs inside Creator's Electron in Node mode, from either the source checkout or dist.
const fs = require('node:fs');
const { homedir } = require('node:os');
const { join } = require('node:path');
const { createRequire } = require('node:module');
const { createHash } = require('node:crypto');
const lockfile = require('proper-lockfile');
const stringify = require('fast-json-stable-stringify');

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

function sha256(data) {
    return createHash('sha256').update(data).digest('hex');
}

function fileHash(file) {
    return sha256(fs.readFileSync(file));
}

function digest(files, metadata) {
    const hash = createHash('sha256').update(JSON.stringify(metadata));
    for (const file of [...files].sort()) {
        hash.update(file).update(fileHash(file));
    }
    return hash.digest('hex');
}

// Creator concatenates named System.register calls in asynchronous file-read order.
// Compare only this known output shape. Never execute a bundle to check it.
function bundleHash(bytes) {
    const source = bytes.toString('utf8');
    const { body } = require('acorn').parse(source, { ecmaVersion: 'latest' });
    const modules = Object.create(null);
    for (const { type, expression } of body) {
        const callee = expression?.callee;
        if (type !== 'ExpressionStatement' || expression.type !== 'CallExpression' ||
            callee.type !== 'MemberExpression' || callee.computed || callee.object.name !== 'System' ||
            callee.property.name !== 'register') return null;
        const [id, deps, factory] = expression.arguments;
        if (expression.arguments.length !== 3 || typeof id.value !== 'string' || modules[id.value] ||
            deps.type !== 'ArrayExpression' || !deps.elements.every(item => typeof item?.value === 'string') ||
            factory.type !== 'FunctionExpression') return null;
        modules[id.value] = sha256(source.slice(expression.start, expression.end));
    }
    return body.length ? sha256(stringify(modules)) : null;
}

// Reuse QuickCompiler's dependency graph, including sources outside cc.config.json's globs.
function snapshot(root, out, record, previous, stats) {
    if (record?.options?.rootDir !== root || record.options.outDir !== out || record.targets?.length !== 2) return null;
    const inputs = Object.create(null);
    const bundles = {};
    const maps = {};
    const runtime = [join(out, 'VERSION'), join(out, 'editor/loader.js')];
    const legacyFiles = [join(out, '.incremental.json')];
    const upgrade = previous && !previous.projectMaps;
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
            // Only the partial map belongs to the bundle. Creator's final map belongs to its project.
            const partial = join(out, dir, 'partial-import-map.json');
            legacyFiles.push(partial, join(out, dir, 'import-map.json'));
            maps[partial] = readJson(partial);
            const bundle = join(out, dir, 'bundled/index.js');
            legacyFiles.push(bundle);
            const bytes = fs.readFileSync(bundle);
            const raw = sha256(bytes);
            const old = previous?.bundles?.[dir];
            const modules = old?.raw === raw ? old.modules : bundleHash(bytes);
            if (!modules) return null;
            bundles[dir] = { raw, modules };
            const external = join(out, dir, 'external');
            for (const file of Object.values(target.externalDependencyImportMap)) {
                if (!fs.existsSync(join(external, decodeURIComponent(file)))) return null;
            }
            for (const file of fs.readdirSync(external, { recursive: true })) {
                if (file.endsWith('.js')) runtime.push(join(external, file));
            }
        }
        // Keep dependency edges and compiler options, not timestamps or JSON key order.
        const targets = record.targets.map(target => ({
            ...target,
            files: Object.fromEntries(Object.entries(target.files).map(([name, info]) => [name, info.dependencies ?? null])),
            externalDependencyWatchFiles: Object.keys(target.externalDependencyWatchFiles).sort(),
        }));
        function outputHash(options, importMaps) {
            return digest(runtime, stringify([record.version, options, targets, importMaps,
                bundles.editor.modules, bundles.preview.modules]));
        }
        // QuickCompiler builds the virtual cc entry from feature units. Both Spine
        // versions normally export the same unit, but custom configurations may differ.
        const options = structuredClone(record.options);
        if (options.targets && !Array.isArray(options.targets)) return null;
        for (const target of options.targets ?? []) {
            const index = target?.includeIndex;
            if (index && stats) {
                if (!Array.isArray(index.features) || !index.features.every(id => stats.hasFeature(id))) return null;
                index.features = stats.getUnitsOfFeatures(index.features);
            }
        }
        const outputs = outputHash(options, maps);
        let legacy;
        if (upgrade) {
            if (previous.bundles) {
                for (const dir of ['editor', 'preview']) {
                    const file = join(out, dir, 'import-map.json');
                    maps[file] = readJson(file);
                }
                legacy = outputHash(record.options, maps);
            } else {
                legacy = digest([...runtime, ...legacyFiles], record.version);
            }
        }
        return { inputs, bundles, outputs, legacy, changed, needsRebuild, projectMaps: true };
    } catch (error) {
        if (error instanceof SyntaxError || error.code === 'ENOENT' || error.code === 'ENOTDIR') return null;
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
    const requireQuick = createRequire(quick);
    const glob = requireQuick('globby');
    const { StatsQuery } = requireQuick('@cocos/ccbuild');
    for (const dir of [join(root, 'bin'), join(root, 'bin/.cache'), out]) {
        if (fs.lstatSync(dir, { throwIfNoEntry: false })?.isSymbolicLink()) throw new Error(`不能清理链接目录 ${dir}`);
    }
    fs.mkdirSync(join(root, 'bin/.cache'), { recursive: true });
    const release = await lockfile.lock(root, { lockfilePath: join(root, 'bin/.cache/cli-compile.lock'), stale: 120000 });
    try {
        const cache = join(homedir(), '.cocos-cli', 'engine');
        fs.mkdirSync(cache, { recursive: true });
        const stamp = join(cache, sha256(root) + '.json');
        const incremental = join(out, '.incremental.json');
        const configFiles = ['cc.config.json', 'editor/engine-features/render-config.json', 'tsconfig.json'].map(file => join(root, file));
        const entries = await glob(readJson(configFiles[0]).includes, { cwd: root });
        const config = digest(configFiles, [settings, entries.sort()]);
        const stats = await StatsQuery.create(root);
        const previous = force ? null : readCache(stamp);
        const current = typeof previous?.inputs === 'object' && previous.inputs && snapshot(root, out, readCache(incremental), previous, stats);
        const intact = current && previous.config === config &&
            previous.outputs === (previous.projectMaps ? current.outputs : current.legacy);
        function save({ inputs, bundles, outputs }) {
            fs.writeFileSync(stamp, JSON.stringify({ config, inputs, bundles, outputs, projectMaps: true }));
        }
        if (intact && !current.changed) {
            if (!previous.projectMaps || Object.keys(current.bundles).some(dir => current.bundles[dir].raw !== previous.bundles?.[dir]?.raw)) {
                save(current);
            }
            console.log(`${version} 引擎输入和产物未变化，跳过编译。`);
            return;
        }
        fs.rmSync(stamp, { force: true });
        // QuickCompiler tracks mtimes. Only reuse its transform cache for edits it can see.
        // Missing VERSION tells Creator itself to invalidate the cache before rebuilding.
        if (!intact || current.needsRebuild) fs.rmSync(join(out, 'VERSION'), { force: true });
        await compiler.compileEngine(root, true, { isNativeScene: false });
        const result = snapshot(root, out, readJson(incremental), null, stats);
        if (!result) throw new Error('Creator 编译记录或引擎产物不完整');
        save(result);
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
