const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { join } = require('node:path');
const { tmpdir } = require('node:os');
const { snapshot, inspectBuild, inspectArtifacts, checkProjectUnits, preparation, installBuild, withCompileLock, verifyInputs } = require('../src/core/engine/compile-worker');

const first = 'System.register("a", [], function () { return {}; });';
const second = 'System.register("b", ["a"], function () { return {}; });';

function fixture(t) {
    const parent = fs.mkdtempSync(join(tmpdir(), '测试 引擎-'));
    t.after(() => fs.rmSync(parent, { recursive: true, force: true }));
    const root = join(parent, 'engine');
    fs.mkdirSync(root);
    const out = join(root, 'bin/.cache/dev');
    const source = join(root, 'main.ts');
    const external = join(root, 'external.js');
    fs.writeFileSync(source, 'source');
    fs.writeFileSync(external, 'library');
    fs.utimesSync(source, 1700000000, 1700000000);
    const targets = ['editor', 'preview'].map(dir => {
        fs.mkdirSync(join(out, dir, 'bundled'), { recursive: true });
        fs.mkdirSync(join(out, dir, 'external'), { recursive: true });
        fs.writeFileSync(join(out, dir, 'bundled/index.js'), [first, second].join('\n'));
        fs.writeFileSync(join(out, dir, 'external/%40cc.js'), 'external module');
        for (const file of ['import-map.json', 'partial-import-map.json']) {
            fs.writeFileSync(join(out, dir, file), JSON.stringify({ imports: { cc: 'q-bundled:///virtual/cc.js', a: '1', b: '2', lib: './external/%2540cc.js' } }));
        }
        return {
            files: { 'main.ts': { status: true, fileTime: fs.statSync(source).mtimeMs, dependencies: {} }, '\0cc': { status: true } },
            externalDependencyWatchFiles: { 'external.js': fs.statSync(external).mtimeMs },
            externalDependencyImportMap: { cc: '%2540cc.js' },
        };
    });
    const record = { version: '4.2.19', options: { rootDir: root, outDir: out }, targets };
    fs.writeFileSync(join(out, '.incremental.json'), JSON.stringify(record));
    fs.writeFileSync(join(out, 'VERSION'), '3');
    fs.writeFileSync(join(out, 'editor/loader.js'), 'loader');
    const initial = snapshot(root, out, record);
    return { root, out, record, source, external, initial, inspect: () => snapshot(root, out, record, initial) };
}

test('unchanged content survives a timestamp change, normal edits can use QuickCompiler', t => {
    const { inspect, source } = fixture(t);
    fs.utimesSync(source, 1700000010, 1700000010);
    assert.equal(inspect().changed, false);
    fs.writeFileSync(source, 'edited');
    assert.equal(inspect().changed, true);
    assert.equal(inspect().needsRebuild, false);
});

test('a preserved mtime cannot hide a source change alongside an external dependency edit', t => {
    const { inspect, source, external } = fixture(t);
    fs.writeFileSync(external, 'new library');
    assert.equal(inspect().changed, true);
    fs.writeFileSync(source, 'edited');
    fs.utimesSync(source, 1700000000, 1700000000);
    assert.equal(inspect().needsRebuild, true);
});

test('reject failed transforms, missing dependencies and incomplete or modified runtime outputs', t => {
    const { inspect, out, record, initial, external } = fixture(t);
    record.targets[1].files['main.ts'].status = false;
    assert.equal(inspect(), null);
    record.targets[1].files['main.ts'].status = true;
    fs.writeFileSync(join(out, 'editor/loader.js'), 'changed');
    assert.notEqual(inspect().outputs, initial.outputs);
    fs.unlinkSync(join(out, 'preview/external/%40cc.js'));
    assert.equal(inspect(), null);
    fs.writeFileSync(join(out, 'preview/external/%40cc.js'), 'restored');
    fs.unlinkSync(external);
    assert.equal(inspect(), null);
});

test('Creator reordering registrations and rewriting timestamps and JSON preserves the build', t => {
    const { inspect, initial, out, record } = fixture(t);
    record.targets[0].files['main.ts'].fileTime++;
    record.targets[0].externalDependencyWatchFiles['external.js']++;
    fs.writeFileSync(join(out, '.incremental.json'), JSON.stringify(record, null, 4));
    fs.writeFileSync(join(out, 'editor/partial-import-map.json'), '{"imports":{"b":"2","a":"1","cc":"q-bundled:///virtual/cc.js","lib":"./external/%2540cc.js"}}');
    fs.writeFileSync(join(out, 'editor/bundled/index.js'), [second, first, '//# sourceMappingURL=other.map'].join('\r\n'));
    const current = inspect();
    assert.equal(current.changed, false);
    assert.notEqual(current.bundles.editor.raw, initial.bundles.editor.raw);
    assert.equal(current.outputs, initial.outputs);
});

test('runtime reuses the worker comparison only for matching bytes and parses each new Editor bundle once', t => {
    const { out, decide } = sharedEngine(t);
    const file = join(out, 'editor/bundled/index.js');
    const { editorBundle } = decide();
    const original = inspectArtifacts(out, false);
    const before = original.editorDigest(editorBundle);
    const parse = t.mock.method(require('acorn'), 'parse');
    const rewrite = code => {
        fs.writeFileSync(file, code);
        fs.utimesSync(file, 1700000000, 1700000000);
        return inspectArtifacts(out, true);
    };
    const reordered = [second, first].join('\n');
    const after = rewrite(reordered);
    assert.notEqual(inspectArtifacts(out, false).digest, original.digest);
    assert.equal(after.editorDigest(editorBundle), before);
    assert.equal(inspectArtifacts(out, false).editorDigest(), before);
    assert.equal(parse.mock.callCount(), 1);
    // The worker can supply a matching result even when the process cache is cold.
    assert.equal(rewrite([first, second].join('\n')).editorDigest(editorBundle), before);
    assert.equal(parse.mock.callCount(), 1);
    for (const code of [reordered.replace('return {};', 'return [];'), reordered.replace('["a"]', '["b"]'),
        reordered.replace('"b"', '"c"'), first]) {
        assert.notEqual(rewrite(code).editorDigest(editorBundle), before);
    }
    assert.equal(parse.mock.callCount(), 5);
});

test('unrecognized Editor bundles remain byte-sensitive and cannot establish a build record', t => {
    const { out, inspect } = fixture(t);
    const file = join(out, 'editor/bundled/index.js');
    const runtime = code => {
        fs.writeFileSync(file, code);
        assert.equal(inspect(), null);
        return inspectArtifacts(out, false).editorDigest();
    };
    for (const code of [first + first, first + 'debug();', 'System.register(']) {
        assert.notEqual(runtime(code), runtime(code + ' '));
    }
});

test('changed code, missing modules and invalid registrations cannot reuse the previous build', t => {
    const { inspect, initial, out } = fixture(t);
    const file = join(out, 'preview/bundled/index.js');
    for (const code of [first, first + second.replace('return {};', 'return { changed: true };'), first + second.replace('["a"]', '[]')]) {
        fs.writeFileSync(file, code);
        assert.notEqual(inspect().outputs, initial.outputs);
    }
    for (const code of ['System.register(', first + first, first + 'throw new Error();', first + 'System.register("c", [fn()], function () {});']) {
        fs.writeFileSync(file, code);
        assert.equal(inspect(), null);
    }
});

test('compiler options, dependency edges and real import-map changes remain significant', t => {
    const { inspect, initial, record, out } = fixture(t);
    record.options.platform = 'NATIVE';
    assert.notEqual(inspect().outputs, initial.outputs);
    delete record.options.platform;
    delete record.targets[0].files['\0cc'];
    assert.notEqual(inspect().outputs, initial.outputs);
    record.targets[0].files['\0cc'] = { status: true };
    const edges = record.targets[0].files['main.ts'].dependencies;
    edges.module = { resolved: 'other.ts' };
    assert.notEqual(inspect().outputs, initial.outputs);
    delete edges.module;
    assert.equal(inspect().outputs, initial.outputs);
    fs.writeFileSync(join(out, 'editor/partial-import-map.json'), '{"imports":{"a":"2","b":"1","cc":"q-bundled:///virtual/cc.js","lib":"./external/%2540cc.js"}}');
    assert.notEqual(inspect().outputs, initial.outputs);
});

test('project maps and equivalent entry units do not invalidate shared bundles', t => {
    const { root, out, record } = fixture(t);
    const index = { features: ['spine-3.8'] };
    record.options.targets = [{ includeIndex: index }, {}];
    const stats = {
        hasFeature: () => true,
        getUnitsOfFeatures: ids => ids.map(id => id.startsWith('spine-') ? 'spine' : id),
    };
    const initial = snapshot(root, out, record, null, stats);
    const build = { state: 'reusable', reason: 'matched', current: initial, config: 'config', stats };
    assert.equal(checkProjectUnits(build, ['spine-4.2']).state, 'reusable');
    assert.equal(checkProjectUnits(build, ['spine-4.2', 'audio']).reason, 'project-entry-mismatch');
    const inspect = () => snapshot(root, out, record, initial, stats);
    fs.unlinkSync(join(out, 'editor/import-map.json'));
    fs.writeFileSync(join(out, 'preview/import-map.json'), '{"imports":{"spine":"4.2"}}');
    index.features = ['spine-4.2'];
    assert.equal(inspect().outputs, initial.outputs);
    assert.deepEqual(index.features, ['spine-4.2']);
    index.features.push('audio');
    assert.notEqual(inspect().outputs, initial.outputs);
});

test('check and compile share the same decision without writing or trusting an absent record', t => {
    const { root, out, initial, source } = fixture(t);
    const previous = { ...initial, config: 'config' };
    const check = (stamp = previous) => inspectBuild(root, out, 'config', stamp, null, true);
    assert.equal(check(null).state, 'unverified');
    assert.equal(check({ ...previous, inputs: {} }).state, 'unverified');
    assert.equal(check().state, 'reusable');
    assert.equal(check({ ...previous, editor: undefined }).state, 'reusable');
    assert.equal(check({ ...previous, config: 'old' }).state, 'rebuild');
    fs.utimesSync(source, 1700000010, 1700000010);
    assert.equal(check().state, 'reusable');
    fs.writeFileSync(source, 'changed');
    assert.equal(check().state, 'incremental');
    fs.utimesSync(source, 1700000000, 1700000000);
    assert.equal(check().state, 'rebuild');
    fs.unlinkSync(join(out, '.incremental.json'));
    assert.equal(check().state, 'unverified');
    assert.equal(fs.existsSync(join(out, '.incremental.json')), false);
    assert.equal(fs.readFileSync(join(out, 'VERSION'), 'utf8'), '3');
});

test('Editor proof is independent of Preview and preserves old combined proofs', t => {
    const { root, out, initial } = fixture(t);
    const previous = { ...initial, config: 'config' };
    const editor = () => inspectBuild(root, out, 'config', previous, null, true);
    const original = inspectArtifacts(out, false).digest;
    assert.match(original, /^[0-9a-f]{64}$/);
    assert.equal(inspectBuild(root, out, 'config', previous).state, 'reusable');
    fs.unlinkSync(join(out, 'preview/bundled/index.js'));
    assert.equal(inspectArtifacts(out, true).state, 'missing');
    assert.equal(inspectArtifacts(out, false).digest, original);
    assert.equal(editor().state, 'reusable');
    assert.equal(inspectBuild(root, out, 'config', previous).reason, 'missing-bundle');
    assert.equal(inspectBuild(root, out, 'config', { ...previous, editor: undefined }, null, true).state, 'rebuild');
    fs.writeFileSync(join(out, 'editor/loader.js'), 'new loader');
    assert.equal(editor().state, 'unverified');
    assert.notEqual(inspectArtifacts(out, false).digest, original);
});

test('runtime diagnosis checks external helpers and partial maps independently of compiler metadata', t => {
    const { out } = fixture(t);
    const check = () => inspectArtifacts(out, false);
    const original = check().digest;
    for (const file of ['VERSION', '.incremental.json', 'editor/import-map.json']) fs.unlinkSync(join(out, file));
    assert.equal(check().digest, original);
    fs.writeFileSync(join(out, 'editor/external/helper.js'), 'helper');
    assert.notEqual(check().digest, original);
    fs.unlinkSync(join(out, 'editor/external/%40cc.js'));
    assert.equal(check().state, 'missing');
    fs.writeFileSync(join(out, 'editor/partial-import-map.json'), '{');
    assert.equal(check().state, 'invalid');
    fs.writeFileSync(join(out, 'editor/partial-import-map.json'), '{}');
    assert.equal(check().state, 'invalid');
});

function sharedEngine(t) {
    const { root, out, record, source } = fixture(t);
    record.options.targets = [{ includeIndex: { features: ['spine-3.8'] } }, {}];
    fs.writeFileSync(join(out, '.incremental.json'), JSON.stringify(record));
    const stats = { hasFeature: () => true, getUnitsOfFeatures: ids => ids.map(id => id.split('-')[0]) };
    const config = 'config';
    const previous = { ...snapshot(root, out, record, null, stats), config };
    function decide(editorOnly = true, stamp = previous, features = ['spine-4.2'], migrate = false) {
        const build = inspectBuild(root, out, config, stamp, stats, editorOnly);
        return preparation({ ...build, root, config, previous: stamp, stats }, out, editorOnly, features, migrate);
    }
    return { root, out, source, decide, previous };
}

test('prepare preserves manual builds and checks both targets before writing', t => {
    const { out, source, decide } = sharedEngine(t);
    assert.equal(decide(true, null).reason, 'no-build-record');
    fs.writeFileSync(join(out, 'preview/bundled/index.js'), first);
    assert.equal(decide().action, 'reuse');
    fs.writeFileSync(source, 'edited');
    assert.equal(decide().reason, 'outputs-changed');
    assert.equal(decide().action, undefined);
    fs.rmSync(out, { recursive: true });
    assert.equal(decide(true, null).action, 'rebuild');
});

test('installation repairs Creator caches without weakening ordinary preparation or project checks', t => {
    const { out, source, decide } = sharedEngine(t);
    const install = (stamp, features) => decide(false, stamp, features, true);
    const repair = { action: 'rebuild', migrate: true };
    assert.equal(install().action, 'reuse');
    assert.equal(install(undefined, ['audio']).reason, 'project-entry-mismatch');
    for (const stamp of [null, {}, { config: 'partial' }]) {
        assert.equal(decide(false, stamp).action, undefined);
        assert.deepEqual(install(stamp), repair);
    }
    fs.writeFileSync(join(out, 'preview/bundled/index.js'), first);
    assert.equal(decide(false).reason, 'outputs-changed');
    assert.deepEqual(install(), repair);
    fs.unlinkSync(source);
    assert.equal(decide(false).reason, 'incomplete-evidence');
    assert.deepEqual(install(), repair);
    fs.writeFileSync(join(out, '.incremental.json'), '{');
    assert.equal(decide(false).reason, 'no-compiler-record');
    assert.deepEqual(install(), repair);
    fs.unlinkSync(join(out, '.incremental.json'));
    assert.deepEqual(install(), repair);
    fs.rmSync(out, { recursive: true });
    fs.mkdirSync(out);
    fs.writeFileSync(join(out, 'unrelated'), 'keep');
    assert.equal(install(null).action, undefined);
});

test('migration retains the complete old cache on the engine volume', async t => {
    const { root, out } = sharedEngine(t);
    fs.writeFileSync(join(out, '.debug'), 'original');
    const result = await installBuild(root, out, { action: 'rebuild', migrate: true }, async () => {
        assert.equal(fs.existsSync(out), false);
        fs.mkdirSync(out);
        fs.writeFileSync(join(out, 'VERSION'), 'new');
        return { state: 'reusable' };
    });
    assert.equal(result.state, 'reusable');
    const parent = join(root, '..');
    const backup = fs.readdirSync(parent).find(name => name.startsWith('.cocos-cli-backup-'));
    assert.equal(fs.readFileSync(join(parent, backup, 'dev/.debug'), 'utf8'), 'original');
    assert.equal(fs.readFileSync(join(out, 'VERSION'), 'utf8'), 'new');
});

test('migration restores both targets on compiler failure or a rejected project', async t => {
    const { root, out } = sharedEngine(t);
    const digest = inspectArtifacts(out, true).digest;
    await assert.rejects(installBuild(root, out, { action: 'rebuild', migrate: true }, async () => {
        fs.mkdirSync(out);
        fs.writeFileSync(join(out, 'partial'), 'failed');
        throw new Error('compiler failed');
    }), /compiler failed/);
    assert.equal(inspectArtifacts(out, true).digest, digest);
    assert.equal(fs.existsSync(join(out, 'partial')), false);
    const failed = await installBuild(root, out, { action: 'rebuild', migrate: true }, async () => ({ state: 'unverified', reason: 'project-entry-mismatch' }));
    assert.equal(failed.reason, 'project-entry-mismatch');
    assert.equal(inspectArtifacts(out, true).digest, digest);
});

test('keep only the last unverified cache, preserve it through incremental writes and rollback', async t => {
    const { root, out } = sharedEngine(t);
    const file = join(out, 'VERSION');
    for (const value of ['old', 'new']) {
        await installBuild(root, out, { action: 'rebuild', migrate: true }, async () => {
            fs.mkdirSync(out);
            fs.writeFileSync(file, value);
            return { state: 'reusable' };
        });
    }
    const parent = join(root, '..');
    const backups = fs.readdirSync(parent).filter(name => name.startsWith('.cocos-cli-backup-'));
    assert.equal(backups.length, 1);
    const backup = join(parent, backups[0]);
    const read = () => fs.readFileSync(file, 'utf8');
    for (const state of ['unverified', 'reusable']) {
        await installBuild(root, out, { action: 'incremental' }, async () => {
            assert.equal(read(), 'new');
            fs.writeFileSync(file, 'edited');
            return { state };
        });
        assert.equal(read(), state === 'reusable' ? 'edited' : 'new');
        assert.deepEqual(fs.readdirSync(backup), ['dev']);
        assert.equal(fs.readFileSync(join(backup, 'dev/VERSION'), 'utf8'), 'old');
    }
    fs.mkdirSync(join(backup, 'pending'));
    await assert.rejects(installBuild(root, out, {}, async () => assert.fail()), /备份目录/);
    assert.equal(read(), 'edited');
});

test('failed first install leaves an empty engine ready for retry', async t => {
    const { root, out } = sharedEngine(t);
    fs.rmSync(out, { recursive: true });
    await assert.rejects(installBuild(root, out, { action: 'rebuild' }, async () => {
        fs.mkdirSync(out);
        fs.writeFileSync(join(out, 'VERSION'), 'incomplete');
        throw new Error('failed');
    }), /failed/);
    assert.equal(fs.existsSync(out), false);
});

test('prepare repairs missing or empty bundles only with matching surviving files', t => {
    const { out, decide } = sharedEngine(t);
    fs.unlinkSync(join(out, 'preview/bundled/index.js'));
    assert.equal(decide().action, 'reuse');
    assert.equal(decide(false).action, 'rebuild');
    fs.writeFileSync(join(out, 'editor/bundled/index.js'), '');
    assert.equal(decide().action, 'rebuild');
    fs.writeFileSync(join(out, 'editor/loader.js'), 'custom loader');
    assert.equal(decide().reason, 'outputs-changed');
    assert.equal(decide().action, undefined);
});

test('prepare distinguishes incremental edits, hidden edits and incompatible project entries', t => {
    const { source, decide } = sharedEngine(t);
    fs.writeFileSync(source, 'edited');
    assert.equal(decide().action, 'incremental');
    assert.equal(decide(true, undefined, ['audio']).reason, 'project-entry-mismatch');
    fs.utimesSync(source, 1700000000, 1700000000);
    assert.equal(decide().action, 'rebuild');
});

test('concurrent preparations recheck the shared engine after the first writer exits', async t => {
    const { root, out, decide, previous } = sharedEngine(t);
    let stamp = { ...previous, config: 'older' };
    const prepare = () => withCompileLock(root, out, async () => {
        const result = decide(true, stamp);
        if (result.action === 'rebuild') {
            await require('node:timers/promises').setTimeout(50);
            stamp = previous;
        }
        return result.action;
    });
    assert.deepEqual((await Promise.all([prepare(), prepare()])).sort(), ['rebuild', 'reuse']);
});

test('changed source contents or configuration during compilation cannot establish a record', () => {
    const before = { config: 'a', inputs: { 'main.ts': 'original' } };
    assert.throws(() => verifyInputs(before, { config: 'b' }, before), /配置/);
    assert.throws(() => verifyInputs(before, before, { inputs: { 'main.ts': 'edit' } }), /main.ts/);
    verifyInputs(before, before, before);
});
