const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { join } = require('node:path');
const { tmpdir } = require('node:os');
const { snapshot } = require('../src/core/engine/compile-worker');

function fixture(t) {
    const root = fs.mkdtempSync(join(tmpdir(), '测试 引擎-'));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    const out = join(root, 'bin/.cache/dev');
    const source = join(root, 'main.ts');
    const external = join(root, 'external.js');
    fs.writeFileSync(source, 'source');
    fs.writeFileSync(external, 'library');
    fs.utimesSync(source, 1700000000, 1700000000);
    const targets = ['editor', 'preview'].map(dir => {
        fs.mkdirSync(join(out, dir, 'bundled'), { recursive: true });
        fs.mkdirSync(join(out, dir, 'external'), { recursive: true });
        for (const file of ['bundled/index.js', 'import-map.json', 'partial-import-map.json', 'external/%40cc.js']) {
            fs.writeFileSync(join(out, dir, file), file);
        }
        return {
            files: { 'main.ts': { status: true, fileTime: fs.statSync(source).mtimeMs }, '\0cc': { status: true } },
            externalDependencyWatchFiles: { 'external.js': fs.statSync(external).mtimeMs },
            externalDependencyImportMap: { cc: '%2540cc.js' },
        };
    });
    const record = { version: '4.2.19', options: { rootDir: root, outDir: out }, targets };
    fs.writeFileSync(join(out, '.incremental.json'), JSON.stringify(record));
    fs.writeFileSync(join(out, 'VERSION'), '3');
    fs.writeFileSync(join(out, 'editor/loader.js'), 'loader');
    const initial = snapshot(root, out, record);
    return { out, record, source, external, initial, inspect: () => snapshot(root, out, record, initial) };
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
