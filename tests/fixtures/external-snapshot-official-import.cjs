/* Isolated official handler regression. Does not open a project, Creator or MCP. */
const repoRoot = require('path').resolve(__dirname, '../..');
process.chdir(repoRoot);
require('ts-node/register/transpile-only');
const fs = require('fs-extra');
const path = require('path');
const os = require('os');
const assert = require('node:assert/strict');

async function main() {
    const engineArg = process.argv.indexOf('--engine-root');
    const engineRoot = engineArg >= 0 ? path.resolve(process.argv[engineArg + 1]) : require(path.join(repoRoot, 'config.local.json')).engine;
    const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'cocos-external-snapshot-')));
    try {
        const preload = require(path.join(repoRoot, 'packages/cc-module/preload')).default;
        await preload({ engineRoot, engineDev: path.join(engineRoot, 'bin/.cache/dev'), writablePath: path.join(root, 'runtime'),
            requiredModules: ['cc', 'cc/editor/populate-internal-constants', 'cc/editor/serialization', 'cc/editor/new-gen-anim', 'cc/editor/embedded-player', 'cc/editor/reflection-probe', 'cc/editor/lod-group-utils', 'cc/editor/material', 'cc/editor/2d-misc', 'cc/editor/offline-mappings', 'cc/editor/custom-pipeline', 'cc/editor/animation-clip-migration', 'cc/editor/exotic-animation', 'cc/editor/color-utils'] });
        global.EditorExtends = require(path.join(repoRoot, 'src/core/engine/editor-extends'));
        await global.EditorExtends.init();
        const { AssetDB, Importer, collectExternalSnapshot, externalSnapshotDigest } = require('@cocos/asset-db');
        const handlers = [
            [require(path.join(repoRoot, 'src/core/assets/asset-handler/assets/image')).default, ['.png']],
            [require(path.join(repoRoot, 'src/core/assets/asset-handler/assets/texture')).default, ['-']],
            [require(path.join(repoRoot, 'src/core/assets/asset-handler/assets/sprite-frame')).default, ['-']],
            [require(path.join(repoRoot, 'src/core/assets/asset-handler/assets/animation-clip')).default, ['.anim']],
        ];
        let handlerImportCount = 0;
        const register = (database) => {
            for (const [handler, extensions] of handlers) {
                const HandlerImporter = class extends Importer {
                    get name() { return handler.name; }
                    get version() { return handler.importer.version; }
                    get versionCode() { return handler.importer.versionCode || 0; }
                    async validate(asset) { return handler.validate ? handler.validate(asset) : true; }
                    async force(asset) { return handler.importer.force ? handler.importer.force(asset) : false; }
                    async import(asset) { handlerImportCount++; return handler.importer.import.call(handler, asset); }
                };
                database.importerManager.add(HandlerImporter, extensions);
            }
        };
        const donorRoot = path.join(root, 'donor');
        const projectRoot = path.join(root, 'project');
        for (const dir of ['assets', 'library', 'temp']) {
            await fs.ensureDir(path.join(donorRoot, dir));
            await fs.ensureDir(path.join(projectRoot, dir));
        }
        const donor = new AssetDB({ name: 'donor', target: path.join(donorRoot, 'assets'), library: path.join(donorRoot, 'library'), temp: path.join(donorRoot, 'temp'), level: 0 });
        register(donor);
        await donor.start();
        const imageSource = path.join(donorRoot, 'assets/image.png');
        const animationSource = path.join(donorRoot, 'assets/aaa.anim');
        const existingImage = path.join(repoRoot, 'tests/fixtures/projects/asset-operation/assets/default_btn_normal.png');
        await fs.copy(existingImage, imageSource);
        await fs.copy(`${existingImage}.meta`, `${imageSource}.meta`);
        await fs.copy(path.join(engineRoot, 'editor/assets/default_file_content/animation-clip/default.anim'), animationSource);
        await donor.refresh(path.join(donorRoot, 'assets'));
        const identities = ['image.png', 'aaa.anim'].map((name) => donor.path2asset.get(path.join(donorRoot, 'assets', name)).uuid);
        for (const name of ['image.png', 'aaa.anim']) {
            const asset = donor.path2asset.get(path.join(donorRoot, 'assets', name));
            assert(asset.imported && !asset.invalid, asset.importError?.message || `${name} donor import failed`);
            await fs.copy(asset.source, path.join(projectRoot, 'assets', name));
            await fs.copy(`${asset.source}.meta`, path.join(projectRoot, 'assets', `${name}.meta`));
        }
        await donor.stop();

        const database = new AssetDB({ name: 'assets', target: path.join(projectRoot, 'assets'), library: path.join(projectRoot, 'library'), temp: path.join(projectRoot, 'temp'), level: 0 });
        register(database);
        // Start from an empty database, then simulate Git publishing existing paired bytes.
        const saved = path.join(root, 'published');
        await fs.move(path.join(projectRoot, 'assets'), saved);
        await fs.ensureDir(path.join(projectRoot, 'assets'));
        await database.start();
        await fs.copy(saved, path.join(projectRoot, 'assets'));
        const entries = await collectExternalSnapshot(projectRoot);
        const input = { schemaVersion: 1, projectRoot, environmentDigest: 'a'.repeat(64), entries, expectedSnapshotDigest: externalSnapshotDigest(entries) };
        const first = await database.prepareExternalSnapshot(input);
        assert.equal(first.snapshotDigest, input.expectedSnapshotDigest);
        assert.equal(first.counts.added, 2);
        for (const [index, name] of ['image.png', 'aaa.anim'].entries()) {
            const asset = database.path2asset.get(path.join(projectRoot, 'assets', name));
            assert.equal(asset.uuid, identities[index]);
            assert.equal(database.uuid2asset.get(asset.uuid), asset);
            assert(asset.imported && !asset.invalid, asset.importError?.message || `${name} import failed`);
        }
        const image = database.path2asset.get(path.join(projectRoot, 'assets/image.png'));
        assert(image.subAssets.f9941.imported && !image.subAssets.f9941.invalid);
        const firstImportCount = handlerImportCount;
        const second = await database.prepareExternalSnapshot(input);
        assert.equal(second.counts.unchanged, 2);
        assert.equal(second.counts.changed, 0);
        assert.equal(second.snapshotDigest, input.expectedSnapshotDigest);
        assert.equal(handlerImportCount, firstImportCount, 'Stable prepare must not run an official importer again');
        await database.stop();
        console.log('EXTERNAL_SNAPSHOT_OFFICIAL_IMPORT', JSON.stringify({ cases: ['first-animation-registration', 'official-image-subassets', 'stable-second-prepare'], first, second }));
    } finally { await fs.remove(root); }
}
main().then(() => process.exit(0), (error) => { console.error(error); process.exit(1); });
