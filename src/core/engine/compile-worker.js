// Runs inside Creator's Electron in Node mode, from either the source checkout or dist.
const fs = require('node:fs');
const { homedir } = require('node:os');
const { join, dirname, relative, sep } = require('node:path');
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

// Keep only hashes between MCP checks. Always match the bytes, never size or mtime.
let lastEditorBundle;
function identifyBundle(bytes, raw, previous, editor) {
    if (editor && lastEditorBundle?.raw === raw) return lastEditorBundle;
    let modules = previous?.raw === raw ? previous.modules : undefined;
    if (modules === undefined) {
        try {
            modules = bundleHash(bytes);
        } catch (error) {
            if (!(error instanceof SyntaxError)) throw error;
            modules = null;
        }
    }
    const bundle = { raw, modules };
    if (editor) lastEditorBundle = bundle;
    return bundle;
}

// Include the helper chunks referenced by external scripts, not just the top-level imports.
function externalScripts(dir) {
    return fs.readdirSync(dir, { recursive: true }).filter(file => file.endsWith('.js'));
}

// Reuse QuickCompiler's dependency graph, including sources outside cc.config.json's globs.
function snapshot(root, out, record, previous, stats, editorOnly = false) {
    if (record?.options?.rootDir !== root || record.options.outDir !== out || !Array.isArray(record.targets)) return null;
    if (!editorOnly && record.targets.length !== 2) return null;
    const inputs = Object.create(null);
    const bundles = {};
    const maps = {};
    const runtime = [join(out, 'VERSION'), join(out, 'editor/loader.js')];
    const legacyFiles = [join(out, '.incremental.json')];
    const upgrade = !editorOnly && previous && !previous.projectMaps;
    const dirs = editorOnly ? ['editor'] : ['editor', 'preview'];
    let editorFiles;
    let missingBundle = false;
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
        for (const [index, dir] of dirs.entries()) {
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
            const old = previous?.bundles?.[dir];
            if (old?.modules && !fs.statSync(bundle, { throwIfNoEntry: false })?.size) {
                // Use the recorded module hash only to verify the surviving files.
                // A missing bundle can never be reused.
                missingBundle = true;
                bundles[dir] = old;
            } else {
                const bytes = fs.readFileSync(bundle);
                bundles[dir] = identifyBundle(bytes, sha256(bytes), old, dir === 'editor');
                if (!bundles[dir].modules) return null;
            }
            const external = join(out, dir, 'external');
            for (const file of Object.values(target.externalDependencyImportMap)) {
                if (!fs.existsSync(join(external, decodeURIComponent(file)))) return null;
            }
            for (const file of externalScripts(external)) runtime.push(join(external, file));
            if (dir === 'editor') editorFiles = runtime.slice();
        }
        // Keep dependency edges and compiler options, not timestamps or JSON key order.
        const targets = record.targets.slice(0, dirs.length).map(target => ({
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
        if (editorOnly && options.targets) options.targets = options.targets.slice(0, 1);
        for (const target of options.targets ?? []) {
            const index = target?.includeIndex;
            if (index && stats) {
                if (!Array.isArray(index.features) || !index.features.every(id => stats.hasFeature(id))) return null;
                index.features = stats.getUnitsOfFeatures(index.features);
            }
        }
        // Keep the existing combined stamp compatible. A separate Editor proof
        // lets an MCP-only query ignore missing or stale Preview files.
        const partial = join(out, 'editor/partial-import-map.json');
        const editor = digest(editorFiles, stringify([record.version,
            { ...options, targets: options.targets?.slice(0, 1) }, targets[0], maps[partial], bundles.editor.modules]));
        const outputs = editorOnly ? editor : outputHash(options, maps);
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
        const editorUnits = options.targets?.[0]?.includeIndex?.features;
        return { inputs, bundles, outputs, editor, editorUnits, legacy, changed, needsRebuild, missingBundle, projectMaps: true };
    } catch (error) {
        if (error instanceof SyntaxError || error instanceof URIError || error.code === 'ENOENT' || error.code === 'ENOTDIR') return null;
        throw error;
    }
}

// Runtime files are independently observable even without a compiler record.
// Do not treat missing transform caches, VERSION or a final project map as damage.
function inspectArtifacts(out, all) {
    const files = ['editor/loader.js'];
    const maps = {};
    try {
        for (const dir of all ? ['editor', 'preview'] : ['editor']) {
            const partial = join(out, dir, 'partial-import-map.json');
            const map = readJson(partial);
            if (!map?.imports || typeof map.imports !== 'object' || Array.isArray(map.imports) || (dir === 'editor' && !map.imports.cc)) {
                return { state: 'invalid', reason: 'invalid-map', file: partial };
            }
            maps[dir] = map;
            files.push(dir + '/bundled/index.js');
            const external = join(out, dir, 'external');
            const scripts = new Set(externalScripts(external).map(name => name.split(sep).join('/')));
            for (const value of Object.values(map.imports)) {
                if (typeof value !== 'string') return { state: 'invalid', reason: 'invalid-map', file: partial };
                if (!value.startsWith('./external/')) continue;
                const script = decodeURIComponent(value.slice('./external/'.length));
                if (!scripts.has(script)) return { state: 'missing', reason: 'missing-file', file: join(external, script) };
            }
            for (const script of scripts) files.push(dir + '/external/' + script);
        }
        const hash = createHash('sha256').update(stringify(maps));
        const editor = createHash('sha256').update(stringify(maps.editor));
        let main;
        for (const file of files.sort()) {
            const bytes = fs.readFileSync(join(out, file));
            if (!bytes.length) return { state: 'invalid', reason: 'empty-file', file: join(out, file) };
            const raw = sha256(bytes);
            hash.update(file).update(raw);
            if (file === 'editor/bundled/index.js') main = { bytes, raw };
            else if (file.startsWith('editor/')) editor.update(file).update(raw);
        }
        // A read-only check inspects files before launching Creator. Wait for its
        // module comparison so we need neither a second parse nor a second read.
        /** @param {{raw: string, modules: string}} [known] */
        function editorDigest(known) {
            const { raw, modules } = identifyBundle(main.bytes, main.raw, known, true);
            return editor.copy().update(modules ? 'modules:' + modules : raw).digest('hex');
        }
        return { digest: hash.digest('hex'), editorDigest };
    } catch (error) {
        if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return { state: 'missing', reason: 'missing-file', file: error.path };
        if (error instanceof SyntaxError || error instanceof URIError) return { state: 'invalid', reason: 'invalid-map' };
        throw error;
    }
}

function stampPath(root) {
    return join(homedir(), '.cocos-cli', 'engine', sha256(root) + '.json');
}

// Read-only. Only a successful compile or a verified legacy stamp can establish trust.
function inspectBuild(root, out, config, previous, stats, editorOnly = false) {
    if (!previous?.inputs || Array.isArray(previous.inputs) || typeof previous.inputs !== 'object' || !previous.config || !previous.outputs) {
        return { state: 'unverified', reason: 'no-build-record' };
    }
    const record = readCache(join(out, '.incremental.json'));
    if (!record) return { state: 'unverified', reason: 'no-compiler-record' };
    const useEditor = editorOnly && !!previous.editor;
    const current = snapshot(root, out, record, previous, stats, useEditor);
    if (!current) return { state: 'unverified', reason: 'incomplete-evidence' };
    if (Object.keys(current.inputs).some(name => typeof previous.inputs[name] !== 'string')) {
        return { state: 'unverified', reason: 'incomplete-evidence', current };
    }
    const expected = useEditor ? previous.editor : previous.outputs;
    if (expected !== (previous.projectMaps ? current.outputs : current.legacy)) {
        return { state: 'unverified', reason: 'outputs-changed', current };
    }
    if (current.missingBundle) return { state: 'rebuild', reason: 'missing-bundle', current };
    if (previous.config !== config) return { state: 'rebuild', reason: 'configuration-changed', current };
    if (current.changed) {
        return { state: current.needsRebuild ? 'rebuild' : 'incremental', reason: 'inputs-changed', current };
    }
    return { state: 'reusable', reason: 'matched', current };
}

async function configuration(root, settings, glob) {
    const configFiles = ['cc.config.json', 'editor/engine-features/render-config.json', 'tsconfig.json'].map(file => join(root, file));
    const entries = await glob(readJson(configFiles[0]).includes, { cwd: root });
    const config = digest(configFiles, [settings, entries.sort()]);
    return { config, entries };
}

async function inspect(root, out, version, settings, force, editorOnly) {
    const app = join(process.resourcesPath, 'app.asar');
    if (readJson(join(app, 'package.json')).version !== version || readJson(join(root, 'package.json')).version !== version) {
        throw new Error(`Creator 和引擎必须同时为 ${version}`);
    }
    const quick = createRequire(join(app, 'package.json')).resolve('@editor/quick-compiler');
    const requireQuick = createRequire(quick);
    const glob = requireQuick('globby');
    const { StatsQuery } = requireQuick('@cocos/ccbuild');
    const { config, entries } = await configuration(root, settings, glob);
    const stats = await StatsQuery.create(root);
    const previous = force ? null : readCache(stampPath(root));
    return { root, config, entries, glob, stats, previous, ...inspectBuild(root, out, config, previous, stats, editorOnly) };
}

// Creator writes both targets in a single invocation.
function preparation(build, out, editorOnly, features, migrate = false) {
    // A valid Editor record alone cannot authorize overwriting a manually
    // rebuilt Preview. Verify both targets before asking Creator to write.
    if (editorOnly && build.previous?.editor && ['incremental', 'rebuild'].includes(build.state)) {
        const full = inspectBuild(build.root, out, build.config, build.previous, build.stats);
        build = { ...build, current: undefined, ...full };
    }
    const project = checkProjectUnits(build, features);
    if (project.state === 'reusable') return { ...project, action: 'reuse' };
    if (project.state === 'unverified') {
        if (!fs.existsSync(out) || !fs.readdirSync(out).length) return { action: 'rebuild' };
        // Only an explicit install may replace an unverified Creator cache.
        // Project incompatibility alone can never authorize a rebuild.
        if (migrate && build.state === 'unverified' && features.every(id => build.stats.hasFeature(id)) &&
            ['editor', 'preview', '.incremental.json'].some(name => fs.existsSync(join(out, name)))) {
            return { action: 'rebuild', migrate: true };
        }
        return project;
    }
    return { action: project.state, inputs: build.current.inputs };
}

async function withCompileLock(root, out, run) {
    for (const dir of [join(root, 'bin'), join(root, 'bin/.cache'), out]) {
        if (fs.lstatSync(dir, { throwIfNoEntry: false })?.isSymbolicLink()) throw new Error(`不能清理链接目录 ${dir}`);
    }
    fs.mkdirSync(join(root, 'bin/.cache'), { recursive: true });
    const options = { lockfilePath: join(root, 'bin/.cache/cli-compile.lock'), stale: 120000 };
    let release;
    let waiting = false;
    // proper-lockfile's retries also retry permission and filesystem errors.
    while (!release) {
        try {
            release = await lockfile.lock(root, options);
        } catch (error) {
            if (error.code !== 'ELOCKED') throw error;
            if (!waiting) console.error('正在等待同一引擎的编译完成，随后将重新检查产物。');
            waiting = true;
            await require('node:timers/promises').setTimeout(500);
        }
    }
    try {
        return await run();
    } finally {
        await release();
    }
}

function verifyInputs(before, after, result) {
    if (before.config !== after.config) throw new Error('编译期间引擎配置或入口发生变化');
    for (const [file, hash] of Object.entries(result.inputs)) {
        if (before.inputs[file] && before.inputs[file] !== hash) throw new Error(`编译期间引擎输入已更改 ${file}`);
    }
}

// The stamp is replaced atomically only after both targets pass verification.
// Keep one previous unverified cache per engine, on the same volume.
async function installBuild(root, out, decision, rebuild) {
    const backup = join(dirname(root), '.cocos-cli-backup-' + sha256(root));
    const pending = join(backup, 'pending');
    const original = join(backup, 'dev');
    const exists = fs.existsSync(out);
    if (fs.lstatSync(backup, { throwIfNoEntry: false })?.isSymbolicLink() ||
        fs.lstatSync(pending, { throwIfNoEntry: false })) {
        throw new Error(`请先检查引擎备份目录 ${backup}，未覆盖原文件`);
    }
    if (exists) {
        fs.mkdirSync(backup, { recursive: true });
        if (decision.action === 'incremental') {
            // QuickCompiler must see the original files and timestamps.
            try {
                fs.cpSync(out, pending, { recursive: true, preserveTimestamps: true,
                    verbatimSymlinks: true, mode: fs.constants.COPYFILE_FICLONE });
            } catch (error) {
                fs.rmSync(pending, { recursive: true, force: true });
                throw error;
            }
        } else {
            fs.renameSync(out, pending);
        }
    }
    let verified = false;
    try {
        const result = await rebuild();
        verified = result.state === 'reusable';
        return result;
    } finally {
        if (!verified) {
            fs.rmSync(out, { recursive: true, force: true });
            if (exists) fs.renameSync(pending, out);
            console.error('引擎编译未通过，已恢复安装前的缓存状态。');
        } else if (decision.migrate) {
            fs.rmSync(original, { recursive: true, force: true });
            fs.renameSync(pending, original);
            console.error(`引擎已重建，旧产物已备份到 ${original}`);
        } else if (exists) {
            fs.rmSync(pending, { recursive: true });
        }
    }
}

async function compile(root, out, version, settings, mode, features, migrate) {
    const prepare = mode === '--prepare' || mode === '--prepare-editor';
    const editorOnly = mode === '--prepare-editor' && !migrate;
    return withCompileLock(root, out, async () => {
        const build = await inspect(root, out, version, settings, mode === '--force', editorOnly);
        const decision = prepare ? preparation(build, out, editorOnly, features, migrate) : { action: build.state };
        const { config, stats, previous, current } = build;
        if (prepare && (!decision.action || decision.action === 'reuse')) return decision;
        const stamp = stampPath(root);
        fs.mkdirSync(dirname(stamp), { recursive: true });
        function save({ inputs, bundles, outputs, editor }) {
            const temp = `${stamp}.${process.pid}.tmp`;
            try {
                fs.writeFileSync(temp, JSON.stringify({ config, inputs, bundles, outputs, editor, projectMaps: true }));
                fs.renameSync(temp, stamp);
            } finally {
                fs.rmSync(temp, { force: true });
            }
        }
        if (decision.action === 'reusable') {
            if (!previous.editor || !previous.projectMaps || Object.keys(current.bundles).some(dir => current.bundles[dir].raw !== previous.bundles?.[dir]?.raw)) {
                save(current);
            }
            console.log(`${version} 引擎输入和产物未变化，跳过编译。`);
            return;
        }
        const app = join(process.resourcesPath, 'app.asar');
        const compiler = require(join(app, 'builtin/engine/static/engine-compiler/dist/index.js'));
        global.Editor = { Project: {}, Profile: { getProject: () => settings } };
        // Capture the current entry set and known out-of-glob dependencies before
        // Creator reads them. New dependencies are checked against its file times.
        const inputs = Object.assign(Object.create(null), decision.inputs ?? current?.inputs);
        for (const file of build.entries) {
            const path = join(root, file);
            inputs[relative(root, path)] ??= fileHash(path);
        }
        if (prepare && migrate) return installBuild(root, out, decision, rebuild);
        // Manual compilation writes in place and cannot retain the previous proof.
        if (fs.existsSync(stamp)) fs.writeFileSync(stamp, 'null');
        return rebuild();

        async function rebuild() {
            // QuickCompiler tracks mtimes. Only reuse its transform cache for edits it can see.
            // Missing VERSION tells Creator itself to invalidate the cache before rebuilding.
            if (decision.action !== 'incremental') fs.rmSync(join(out, 'VERSION'), { force: true });
            await compiler.compileEngine(root, true, { isNativeScene: false });
            const result = snapshot(root, out, readJson(join(out, '.incremental.json')), null, stats);
            if (!result) throw new Error('Creator 编译记录或引擎产物不完整');
            verifyInputs({ config, inputs }, await configuration(root, settings, build.glob), result);
            const artifacts = inspectArtifacts(out, true);
            if (!artifacts.digest) throw new Error(`Creator 编译产物异常 ${artifacts.file ?? artifacts.reason}`);
            const verified = inspectBuild(root, out, config, { ...result, config }, stats);
            if (verified.state !== 'reusable') throw new Error('编译期间引擎输入或产物发生变化');
            const project = prepare && checkProjectUnits({ ...verified, config, stats }, features);
            if (project && project.state !== 'reusable') return { ...project, action: decision.action };
            save(result);
            if (prepare) return { ...project, action: decision.action };
        }
    });
}

function checkProjectUnits(build, features) {
    const { state, reason, config, current, stats } = build;
    const evidence = {
        inputsDigest: current && sha256(stringify([config, current.inputs])),
        editorBundle: current?.bundles.editor,
    };
    if (state !== 'unverified') {
        if (!current.editorUnits || !features.every(id => stats.hasFeature(id))) {
            return { state: 'unverified', reason: 'unknown-entry-units', ...evidence };
        }
        if (stringify(current.editorUnits) !== stringify(stats.getUnitsOfFeatures(features))) {
            return { state: 'unverified', reason: 'project-entry-mismatch', ...evidence };
        }
    }
    return { state, reason, ...evidence };
}

module.exports = { snapshot, inspectBuild, stampPath, inspectArtifacts, checkProjectUnits, preparation, installBuild, withCompileLock, verifyInputs };

if (require.main === module) {
    const [root, out, version, settings, flag, features, migrate] = process.argv.slice(2);
    const check = flag === '--check-editor' || flag === '--check';
    const prepare = flag === '--prepare-editor' || flag === '--prepare';
    if (!check && !prepare && flag !== '--compile' && flag !== '--force') throw new Error('未知引擎操作');
    // Keep Creator progress off the machine-readable output stream.
    if (prepare) global.console = new (require('node:console').Console)(process.stderr);
    const task = check
        ? inspect(root, out, version, JSON.parse(settings), false, flag === '--check-editor')
            .then(build => checkProjectUnits(build, JSON.parse(features)))
        : compile(root, out, version, JSON.parse(settings), flag, prepare && JSON.parse(features), migrate === '--migrate');
    task.then(result => {
        if (check || prepare) process.stdout.write(JSON.stringify(result));
    }).catch((error) => {
        console.error(error);
        process.exitCode = 1;
    });
}
