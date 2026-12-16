import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { editorFilesDigest, editorRuntimeDigest } from '../src/core/engine/runtime-identity';
import { execFileSync } from 'child_process';
import { canonicalEnvironmentDigest, engineSourceDigest, externalSnapshotEnvironmentDigest } from '../src/mcp/environment-identity';

describe('external snapshot applied environment identity', () => {
    let root: string;
    const put = (file: string, value: string) => { mkdirSync(join(root, file, '..'), { recursive: true }); writeFileSync(join(root, file), value); };
    beforeEach(() => { root = mkdtempSync(join(tmpdir(), 'm2-engine-identity-')); put('package.json', '{"version":"3.8.8"}'); put('cocos/asset.ts', 'asset source'); });
    afterEach(() => rmSync(root, { recursive: true, force: true }));
    it('binds source edits independently of mtime and ignores only the existing derived exclusions', () => {
        const original = engineSourceDigest(root); put('bin/cache.js', 'derived'); put('editor/temp/scratch', 'derived'); put('tests/fixture.ts', 'fixture');
        expect(engineSourceDigest(root)).toBe(original); put('cocos/asset.ts', 'new bytes'); expect(engineSourceDigest(root)).not.toBe(original);
    });
    it('ignores only Gradle project caches in engine templates, keeping scripts and wrappers bound', () => {
        const original = engineSourceDigest(root);
        put('templates/android/build/.gradle/8.11.1/fileChanges/last-build.bin', 'cache');
        put('templates/xr-meta/template/app/.gradle/buildOutputCleanup/cache.properties', 'cache');
        expect(engineSourceDigest(root)).toBe(original);
        for (const file of ['templates/android/build/build.gradle', 'templates/android/build/gradle/wrapper/gradle-wrapper.properties',
            'templates/android/gradle.properties', 'cocos/.gradle/input.ts']) {
            const before = engineSourceDigest(root);
            put(file, 'source');
            expect(engineSourceDigest(root)).not.toBe(before);
        }
    });
    it('uses versioned editor-meta source when available and retains the physical path proof', () => {
        put('editor/assets/icon.png.meta', '{"uuid":"original"}');
        const git = (...args: string[]) => execFileSync('git', args, { cwd: root, stdio: 'ignore' });
        git('init'); git('add', '.'); git('-c', 'user.name=fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-m', 'fixture');
        const before = engineSourceDigest(root); put('editor/assets/icon.png.meta', '{"uuid":"derived"}'); expect(engineSourceDigest(root)).toBe(before);
        put('editor/assets/new.png.meta', '{}'); expect(engineSourceDigest(root)).not.toBe(before);
    });
    it('keeps distribution metadata bytes strict when no Git proof is available', () => {
        put('editor/assets/icon.png.meta', 'original'); const before = engineSourceDigest(root);
        put('editor/assets/icon.png.meta', 'changed'); expect(engineSourceDigest(root)).not.toBe(before);
    });
    it('rejects linked input escaping the engine root', () => {
        symlinkSync(tmpdir(), join(root, 'outside')); expect(() => engineSourceDigest(root)).toThrow('outside');
    });
    it('binds the loaded Editor, effective map and selected adapters independently of Preview', () => {
        const editor = 'bin/.cache/dev/editor';
        put(editor + '/partial-import-map.json', '{"imports":{"cc":"entry"}}');
        put(editor + '/external/helper.js', 'helper');
        put(editor + '/loader.js', 'loader');
        const a = 'System.register("a", [], function () {});';
        const b = 'System.register("b", ["a"], function () {});';
        put(editor + '/bundled/index.js', a + b);
        put('platforms/nodejs/builtin/index.js', 'web');
        put('platforms/nodejs/engine/index.js', 'adapter');
        const source = engineSourceDigest(root);
        const runtime = (spine = '3.8') => editorRuntimeDigest(editorFilesDigest(root), { imports: { spine } });
        const before = runtime();
        put('bin/.cache/dev/preview/bundled/index.js', 'preview');
        put(editor + '/import-map.json', 'unrelated Creator mapping');
        put(editor + '/bundled/index.js', b + a);
        expect(runtime()).toBe(before);
        expect(runtime('4.2')).not.toBe(before);
        put(editor + '/bundled/index.js', a + b.replace('["a"]', '["b"]'));
        expect(engineSourceDigest(root)).toBe(source);
        expect(runtime()).not.toBe(before);
        put(editor + '/bundled/index.js', a + b);
        for (const [file, original, edited] of [
            ['/external/helper.js', 'helper', 'edited'],
            ['/loader.js', 'loader', 'edited'],
            ['/partial-import-map.json', '{"imports":{"cc":"entry"}}', '{"imports":{"cc":"other"}}'],
        ]) {
            put(editor + file, edited);
            expect(runtime()).not.toBe(before);
            put(editor + file, original);
        }
        expect(runtime()).toBe(before);
        put('bin/.editor/web-adapter.js', 'web');
        const compiled = runtime();
        expect(compiled).not.toBe(before);
        put('platforms/nodejs/builtin/index.js', 'unused');
        expect(runtime()).toBe(compiled);
        put('bin/.editor/web-adapter.js', 'edited');
        expect(runtime()).not.toBe(compiled);
    });
    it('canonically binds the explicit full-engine/default/runtime descriptor', () => {
        const environment = { engineRoot: '/engine', engineVersion: '3.8.8', engineDigest: 'a'.repeat(64), engineRuntimeDigest: 'd'.repeat(64), assetImportDefaultsSha256: null, runtimeDigest: 'b'.repeat(64) };
        expect(externalSnapshotEnvironmentDigest(environment)).toBe(canonicalEnvironmentDigest({ runtimeDigest: environment.runtimeDigest,
            assetImportDefaultsSha256: null, engineDigest: environment.engineDigest, engineVersion: '3.8.8', engineRoot: '/engine', engineRuntimeDigest: environment.engineRuntimeDigest, schemaVersion: 2 }));
        expect(externalSnapshotEnvironmentDigest({ ...environment, assetImportDefaultsSha256: 'c'.repeat(64) })).not.toBe(externalSnapshotEnvironmentDigest(environment));
    });
});
