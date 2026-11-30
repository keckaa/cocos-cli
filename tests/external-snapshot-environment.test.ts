import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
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
    it('canonically binds the explicit full-engine/default/runtime descriptor', () => {
        const environment = { engineRoot: '/engine', engineVersion: '3.8.8', engineDigest: 'a'.repeat(64), assetImportDefaultsSha256: null, runtimeDigest: 'b'.repeat(64) };
        expect(externalSnapshotEnvironmentDigest(environment)).toBe(canonicalEnvironmentDigest({ runtimeDigest: environment.runtimeDigest,
            assetImportDefaultsSha256: null, engineDigest: environment.engineDigest, engineVersion: '3.8.8', engineRoot: '/engine', schemaVersion: 1 }));
        expect(externalSnapshotEnvironmentDigest({ ...environment, assetImportDefaultsSha256: 'c'.repeat(64) })).not.toBe(externalSnapshotEnvironmentDigest(environment));
    });
});
