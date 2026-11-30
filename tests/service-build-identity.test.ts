import { mkdtempSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { readServiceBuildManifest, serviceRuntimeDigest, writeServiceBuildManifest } from '../src/mcp/service-build';

describe('loaded service build identity', () => {
    let root: string;
    beforeEach(() => {
        root = mkdtempSync(join(tmpdir(), 'm2-service-build-'));
        mkdirSync(join(root, 'dist'), { recursive: true }); mkdirSync(join(root, 'packages/asset-db/dist'), { recursive: true });
        writeFileSync(join(root, 'dist/cli.js'), 'module.exports = 1;'); writeFileSync(join(root, 'packages/asset-db/dist/index.js'), 'exports.db = 1;');
    });
    afterEach(() => rmSync(root, { recursive: true, force: true }));
    it('signs both executable inventories and excludes only its own manifest', () => {
        const before = serviceRuntimeDigest(root); const manifest = writeServiceBuildManifest(root, 'a'.repeat(40));
        expect(manifest.runtimeDigest).toBe(before); expect(readServiceBuildManifest(root)).toEqual(manifest);
        writeFileSync(join(root, 'dist/service-build.json'), JSON.stringify({ ...manifest, commit: 'b'.repeat(40) }));
        expect(serviceRuntimeDigest(root)).toBe(before);
    });
    it.each(['dist/cli.js', 'packages/asset-db/dist/index.js'])('rejects changed executable bytes at %s', file => {
        writeServiceBuildManifest(root, 'a'.repeat(40)); writeFileSync(join(root, file), 'changed');
        expect(() => readServiceBuildManifest(root)).toThrow('differs');
    });
    it('keeps a verified loaded identity immutable when disk files later change', () => {
        writeServiceBuildManifest(root, 'a'.repeat(40)); const loaded = readServiceBuildManifest(root);
        writeFileSync(join(root, 'dist/cli.js'), 'new implementation');
        expect(loaded.commit).toBe('a'.repeat(40)); expect(Object.isFrozen(loaded)).toBe(true);
        expect(() => readServiceBuildManifest(root)).toThrow('differs');
    });
    it('rejects missing, malformed, or extra manifest fields', () => {
        expect(() => readServiceBuildManifest(root)).toThrow(); const manifest = writeServiceBuildManifest(root, 'a'.repeat(40));
        writeFileSync(join(root, 'dist/service-build.json'), JSON.stringify({ ...manifest, unverified: true }));
        expect(() => readServiceBuildManifest(root)).toThrow('invalid');
        writeFileSync(join(root, 'dist/service-build.json'), JSON.stringify({ schemaVersion: 1, commit: 'HEAD', runtimeDigest: manifest.runtimeDigest }));
        expect(() => readServiceBuildManifest(root)).toThrow('invalid');
    });
    it('rejects symlinks inside executable inputs', () => {
        symlinkSync(join(root, 'dist/cli.js'), join(root, 'dist/alias.js'));
        expect(() => writeServiceBuildManifest(root, 'a'.repeat(40))).toThrow('symlinks');
    });
});
