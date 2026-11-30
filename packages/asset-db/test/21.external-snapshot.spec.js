'use strict';

const { expect } = require('chai');
const fse = require('fs-extra');
const os = require('os');
const path = require('path');
const { AssetDB } = require('../dist/libs/asset-db');
const { Importer } = require('../dist/libs/importer');
const { MetaManager } = require('../dist/libs/meta');
const { queryAsset } = require('../dist/libs/manager');
const { collectExternalSnapshot, externalSnapshotDigest } = require('../dist/libs/external-snapshot');

describe('external snapshot preparation', () => {
    let root;
    let database;
    let imports;
    let compileCalls;
    let mutateDuringImport;
    let referenceImports;
    let identityReferenceImports;
    let slowImport;
    let slowChildImport;
    const environmentDigest = 'a'.repeat(64);

    class SnapshotImporter extends Importer {
        get name() { return 'snapshot'; }
        async import(asset) {
            imports++;
            const source = await fse.readFile(asset.source, 'utf8');
            if (source === 'invalid') return false;
            if (mutateDuringImport) await mutateDuringImport(asset);
            await asset.saveToLibrary('.snapshot', source);
            return true;
        }
    }
    class ScriptImporter extends Importer {
        get name() { return 'snapshot-script'; }
        async import(asset) {
            compileCalls++;
            await asset.saveToLibrary('.script', await fse.readFile(asset.source));
            return true;
        }
    }
    class ParentImporter extends SnapshotImporter {
        get name() { return 'snapshot-parent'; }
        async import(asset) {
            await super.import(asset);
            if (asset.userData.includeChild !== false) await asset.createSubAsset('child', 'snapshot-child');
            return true;
        }
    }
    class ChildImporter extends Importer {
        get name() { return 'snapshot-child'; }
        async import(asset) {
            if (slowChildImport) await slowChildImport();
            await asset.saveToLibrary('.child', 'child');
            return true;
        }
    }
    class SlowImporter extends SnapshotImporter {
        get name() { return 'snapshot-slow'; }
        async import(asset) { if (slowImport) await slowImport(); return super.import(asset); }
    }
    class ReferenceImporter extends Importer {
        get name() { return 'snapshot-reference'; }
        async import(asset) {
            referenceImports++;
            const target = path.join(path.dirname(asset.source), 'dependency.png');
            asset.depend(target);
            await asset.saveToLibrary('.reference', await fse.readFile(target));
            return true;
        }
    }
    class IdentityReferenceImporter extends Importer {
        get name() { return 'snapshot-identity-reference'; }
        async import(asset) {
            identityReferenceImports++;
            const target = await fse.readFile(asset.source, 'utf8');
            asset.depend(target);
            await asset.saveToLibrary('.reference', queryAsset(target) ? 'registered' : 'missing');
            return true;
        }
    }
    const file = (name) => path.join(root, 'assets', name);
    const addSource = async (name, content) => {
        await fse.outputFile(file(name), content);
        await database.refresh(file(name)); // The AssetDB itself creates the test sidecar.
    };
    const snapshot = async () => {
        const entries = await collectExternalSnapshot(root);
        return { schemaVersion: 1, projectRoot: root, environmentDigest,
            entries, expectedSnapshotDigest: externalSnapshotDigest(entries) };
    };
    const saveExternalMetadata = async (name, edit) => {
        const manager = new MetaManager(console);
        manager.read(file(name) + '.meta');
        edit(manager.path2meta[file(name) + '.meta'].json);
        await manager.write(file(name) + '.meta');
    };
    const prepare = async () => database.prepareExternalSnapshot(await snapshot());
    const rejected = async (action, text) => {
        let error;
        try { await action(); } catch (cause) { error = cause; }
        expect(error, 'operation should fail').to.be.instanceOf(Error);
        expect(error.message).to.include(text);
    };
    beforeEach(async () => {
        root = fse.realpathSync(await fse.mkdtemp(path.join(os.tmpdir(), 'assetdb-snapshot-')));
        await fse.ensureDir(path.join(root, 'assets'));
        await fse.ensureDir(path.join(root, 'library'));
        database = new AssetDB({ name: 'assets', target: path.join(root, 'assets'),
            library: path.join(root, 'library'), temp: path.join(root, 'temp'), level: 0 });
        database.importerManager.add(SnapshotImporter, ['.anim', '.png']);
        database.importerManager.add(ScriptImporter, ['.ts']);
        database.importerManager.add(ParentImporter, ['.tree']);
        database.importerManager.add(ChildImporter, []);
        database.importerManager.add(ReferenceImporter, ['.ref']);
        database.importerManager.add(IdentityReferenceImporter, ['.iref']);
        database.importerManager.add(SlowImporter, ['.slow']);
        imports = 0;
        compileCalls = 0;
        mutateDuringImport = undefined;
        referenceImports = 0;
        identityReferenceImports = 0;
        slowImport = undefined;
        slowChildImport = undefined;
        await database.start();
    });
    afterEach(async () => {
        await database.stop();
        await fse.remove(root);
    });

    it('registers a newly copied first animation and does no repeated import for identical bytes', async () => {
        await addSource('template.anim', 'animation');
        const uuid = database.path2asset.get(file('template.anim')).uuid;
        const bytes = await fse.readFile(file('template.anim') + '.meta');
        await fse.move(file('template.anim'), file('aaa.anim'));
        await fse.move(file('template.anim') + '.meta', file('aaa.anim') + '.meta');
        const first = await prepare();
        expect(database.path2asset.has(file('template.anim'))).to.equal(false);
        expect(database.uuid2asset.get(uuid).source).to.equal(file('aaa.anim'));
        expect(await fse.readFile(file('aaa.anim') + '.meta')).to.deep.equal(bytes);
        expect(first.counts.moved).to.equal(1);
        const imported = imports;
        const second = await prepare();
        expect(imports).to.equal(imported);
        expect(second.counts.unchanged).to.equal(1);
        expect(second.snapshotDigest).to.equal(first.snapshotDigest);
    });

    it('detects changed source bytes even when the original mtime is retained', async () => {
        await addSource('content.png', 'first');
        await prepare();
        const before = await fse.stat(file('content.png'));
        await fse.writeFile(file('content.png'), 'other');
        await fse.utimes(file('content.png'), before.atime, before.mtime);
        const receipt = await prepare();
        const asset = database.path2asset.get(file('content.png'));
        expect(await fse.readFile(asset.library + '.snapshot', 'utf8')).to.equal('other');
        expect(receipt.counts.changed).to.equal(1);
    });

    it('cold cache records without consumed hashes are validated once, then survive a process restart', async () => {
        await addSource('cache.png', 'cache');
        const before = imports;
        await prepare();
        expect(imports).to.equal(before + 1);
        await database.stop();
        database = new AssetDB({ name: 'assets', target: path.join(root, 'assets'),
            library: path.join(root, 'library'), temp: path.join(root, 'temp'), level: 0 });
        database.importerManager.add(SnapshotImporter, ['.anim', '.png']);
        database.importerManager.add(ScriptImporter, ['.ts']);
        await database.startWithCache();
        const imported = imports;
        const receipt = await prepare();
        expect(receipt.counts.unchanged).to.equal(1);
        expect(imports).to.equal(imported);
    });

    it('ordinary reimport invalidates certification even if the saved bytes stay identical', async () => {
        await addSource('normal.png', 'image');
        await prepare();
        expect(database.infoManager.get(file('normal.png')).consumed).to.exist;
        await database.reimport(file('normal.png'));
        expect(database.infoManager.get(file('normal.png')).consumed).to.equal(undefined);
        const receipt = await prepare();
        expect(receipt.counts.changed).to.equal(1);
    });

    it('does not trust consumed hashes if the live metadata tree has drifted', async () => {
        await addSource('memory.png', 'image');
        await prepare();
        database.path2asset.get(file('memory.png')).meta.userData.unsaved = 'stale';
        const receipt = await prepare();
        expect(receipt.counts.changed).to.equal(1);
        expect(database.path2asset.get(file('memory.png')).userData).to.not.have.property('unsaved');
    });

    it('does not hide nonempty root display fields as an official empty-field representation difference', async () => {
        await addSource('display.png', 'image');
        await prepare();
        database.path2asset.get(file('display.png')).meta.displayName = 'unsaved-visible-name';
        const receipt = await prepare();
        expect(receipt.counts.changed).to.equal(1);
        expect(database.path2asset.get(file('display.png')).meta.displayName || '').to.equal('');
    });

    it('uses metadata byte changes independently of metadata timestamps', async () => {
        await addSource('settings.png', 'image');
        await prepare();
        const metaFile = file('settings.png') + '.meta';
        const before = await fse.stat(metaFile);
        await saveExternalMetadata('settings.png', (metadata) => { metadata.userData.custom = 'saved-by-creator'; });
        await fse.utimes(metaFile, before.atime, before.mtime);
        const receipt = await prepare();
        expect(database.path2asset.get(file('settings.png')).userData.custom).to.equal('saved-by-creator');
        expect(receipt.counts.changed).to.equal(1);
    });

    it('removes deleted identities and correctly handles moving over an occupied target', async () => {
        await addSource('a.png', 'A');
        await addSource('b.png', 'B');
        await prepare();
        const a = database.path2asset.get(file('a.png')).uuid;
        const b = database.path2asset.get(file('b.png')).uuid;
        await fse.move(file('a.png'), file('b.png'), { overwrite: true });
        await fse.move(file('a.png') + '.meta', file('b.png') + '.meta', { overwrite: true });
        const receipt = await prepare();
        expect(database.path2asset.has(file('a.png'))).to.equal(false);
        expect(database.uuid2asset.has(b)).to.equal(false);
        expect(database.uuid2asset.get(a)).to.equal(database.path2asset.get(file('b.png')));
        expect(receipt.counts.moved).to.equal(1);
        expect(receipt.counts.removed).to.equal(1);
        await fse.remove(file('b.png'));
        await fse.remove(file('b.png') + '.meta');
        await prepare();
        expect(database.path2asset.size).to.equal(0);
        expect(database.uuid2asset.size).to.equal(0);
    });

    it('reconciles again after disk rollback without any Git diff or old-receipt shortcut', async () => {
        await addSource('rollback.png', 'before');
        const originalSource = await fse.readFile(file('rollback.png'));
        const originalMeta = await fse.readFile(file('rollback.png') + '.meta');
        await prepare();
        await fse.writeFile(file('rollback.png'), 'after');
        await prepare();
        await fse.writeFile(file('rollback.png'), originalSource);
        await fse.writeFile(file('rollback.png') + '.meta', originalMeta);
        await prepare();
        const asset = database.path2asset.get(file('rollback.png'));
        expect(await fse.readFile(asset.library + '.snapshot', 'utf8')).to.equal('before');
    });

    it('reconciles a case-only rename and a branch-style switch back', async () => {
        await addSource('lower.png', 'before');
        await prepare();
        const uuid = database.path2asset.get(file('lower.png')).uuid;
        await fse.move(file('lower.png'), file('Upper.png'));
        await fse.move(file('lower.png') + '.meta', file('Upper.png') + '.meta');
        await prepare();
        expect(database.uuid2asset.get(uuid).source).to.equal(file('Upper.png'));
        await fse.move(file('Upper.png'), file('lower.png'));
        await fse.move(file('Upper.png') + '.meta', file('lower.png') + '.meta');
        await prepare();
        expect(database.uuid2asset.get(uuid).source).to.equal(file('lower.png'));
        expect(database.path2asset.size).to.equal(1);
    });

    it('replaces metadata rather than retaining deleted cached subMetadata', async () => {
        await addSource('parent.tree', 'source');
        const asset = database.path2asset.get(file('parent.tree'));
        const child = Object.values(asset.subAssets)[0];
        expect(child).to.exist;
        const childUuid = child.uuid;
        const childLibrary = child.library + '.child';
        await prepare();
        await saveExternalMetadata('parent.tree', (metadata) => { metadata.userData.includeChild = false; metadata.subMetas = {}; });
        await prepare();
        expect(database.path2asset.get(file('parent.tree')).meta.subMetas).to.deep.equal({});
        expect(database.getAsset(childUuid)).to.equal(null);
        expect(await fse.pathExists(childLibrary)).to.equal(false);
    });

    it('rebuilds a missing subasset registration and proves both composite path and UUID lookups', async () => {
        await addSource('child.tree', 'source');
        await prepare();
        const old = database.path2asset.get(file('child.tree'));
        const key = Object.keys(old.subAssets)[0];
        const uuid = old.subAssets[key].uuid;
        delete old.subAssets[key];
        const receipt = await prepare();
        expect(receipt.counts.changed).to.equal(1);
        const rootAsset = database.path2asset.get(file('child.tree'));
        expect(database.getAsset(uuid)).to.equal(rootAsset.subAssets[key]);
        expect(database.getAsset(uuid).source).to.equal(`${file('child.tree')}@${key}`);
    });

    it('rejects malformed subasset UUID/id paths before importing or rewriting metadata', async () => {
        await addSource('bad-child.tree', 'source');
        await saveExternalMetadata('bad-child.tree', (metadata) => {
            const child = Object.values(metadata.subMetas)[0];
            child.uuid = `${metadata.uuid}@different`;
        });
        const before = await snapshot();
        const imported = imports;
        await rejected(() => database.prepareExternalSnapshot(before), 'Invalid external snapshot metadata');
        expect(imports).to.equal(imported);
        expect(externalSnapshotDigest(await collectExternalSnapshot(root))).to.equal(before.expectedSnapshotDigest);
    });

    it('rejects duplicate identities before changing any source or metadata', async () => {
        await addSource('a.png', 'A');
        await fse.copy(file('a.png'), file('b.png'));
        await fse.copy(file('a.png') + '.meta', file('b.png') + '.meta');
        const before = await snapshot();
        await rejected(() => database.prepareExternalSnapshot(before), 'UUID collision');
        expect(externalSnapshotDigest(await collectExternalSnapshot(root))).to.equal(before.expectedSnapshotDigest);
    });

    it('rejects an unapproved missing sidecar without generating it', async () => {
        await fse.outputFile(file('missing.anim'), 'source');
        await rejected(prepare, 'metadata is missing');
        expect(await fse.pathExists(file('missing.anim') + '.meta')).to.equal(false);
    });

    it('allows only explicit generated-sidecar candidates', async () => {
        await fse.outputFile(file('generated.anim'), 'source');
        const input = await snapshot();
        input.allowedGeneratedMetadataPaths = ['assets/generated.anim.meta'];
        const receipt = await database.prepareExternalSnapshot(input);
        expect(await fse.pathExists(file('generated.anim') + '.meta')).to.equal(true);
        expect(receipt.inputSnapshotDigest).to.equal(input.expectedSnapshotDigest);
        expect(receipt.snapshotDigest).to.not.equal(input.expectedSnapshotDigest);
    });

    it('does not certify an invalid import or changed source tree', async () => {
        await addSource('invalid.png', 'valid');
        await prepare();
        await fse.writeFile(file('invalid.png'), 'invalid');
        const metadata = await fse.readFile(file('invalid.png') + '.meta');
        await rejected(prepare, 'refuses to rewrite existing metadata');
        expect(await fse.readFile(file('invalid.png') + '.meta')).to.deep.equal(metadata);
        expect(database.infoManager.get(file('invalid.png'))?.consumed).to.equal(undefined);
    });

    it('refuses a fixed snapshot that no longer matches the disk before starting imports', async () => {
        await addSource('drift.png', 'first');
        const input = await snapshot();
        const before = imports;
        await fse.writeFile(file('drift.png'), 'drift');
        await rejected(() => database.prepareExternalSnapshot(input), 'do not match');
        expect(imports).to.equal(before);
    });

    it('serializes two preparations against the same database', async () => {
        await addSource('serial.png', 'first');
        const input = await snapshot();
        const before = imports;
        const receipts = await Promise.all([database.prepareExternalSnapshot(input), database.prepareExternalSnapshot(input)]);
        expect(imports).to.equal(before + 1);
        expect(receipts[1].counts.unchanged).to.equal(1);
    });

    it('protects hidden files and rejects input mutation during import', async () => {
        await addSource('mutation.png', 'first');
        await prepare();
        await fse.outputFile(file('.hidden'), 'protected');
        await fse.writeFile(file('mutation.png'), 'other');
        mutateDuringImport = async () => fse.writeFile(file('.hidden'), 'changed');
        await rejected(prepare, 'changed source inputs');
    });

    it('includes affected unchanged dependents in the same completed import queue', async () => {
        await addSource('dependency.png', 'first');
        await addSource('consumer.ref', 'reference');
        await prepare();
        const previous = referenceImports;
        await fse.writeFile(file('dependency.png'), 'other');
        await prepare();
        expect(referenceImports).to.equal(previous + 1);
        const consumer = database.path2asset.get(file('consumer.ref'));
        expect(await fse.readFile(consumer.library + '.reference', 'utf8')).to.equal('other');
        expect(database.infoManager.get(consumer.source).consumed).to.exist;
    });

    for (const identity of ['path', 'url']) it(`invalidates dependents of a moved asset's old ${identity}`, async () => {
        await addSource('dependency.png', 'image');
        const target = database.path2asset.get(file('dependency.png'));
        await addSource('consumer.iref', identity === 'path' ? target.source : target.url);
        await prepare();
        const previous = identityReferenceImports;
        const metadata = await fse.readFile(file('dependency.png') + '.meta');
        await fse.move(file('dependency.png'), file('renamed.png'));
        await fse.move(file('dependency.png') + '.meta', file('renamed.png') + '.meta');
        const input = await snapshot();
        const receipt = await database.prepareExternalSnapshot(input);
        const consumer = database.path2asset.get(file('consumer.iref'));
        expect(identityReferenceImports).to.equal(previous + 1);
        expect(await fse.readFile(consumer.library + '.reference', 'utf8')).to.equal('missing');
        expect(receipt.snapshotDigest).to.equal(input.expectedSnapshotDigest);
        expect(await fse.readFile(file('renamed.png') + '.meta')).to.deep.equal(metadata);
        const second = await prepare();
        expect(identityReferenceImports).to.equal(previous + 1);
        expect(second.counts.unchanged).to.equal(2);
    });

    for (const removeParent of [false, true]) it(`invalidates child UUID dependents when ${removeParent ? 'the parent source is deleted' : 'the subasset is removed'}`, async () => {
        await addSource('parent.tree', 'source');
        const target = Object.values(database.path2asset.get(file('parent.tree')).subAssets)[0];
        await addSource('consumer.iref', target.uuid);
        await prepare();
        const previous = identityReferenceImports;
        if (removeParent) {
            await fse.remove(file('parent.tree'));
            await fse.remove(file('parent.tree') + '.meta');
        } else {
            await saveExternalMetadata('parent.tree', (metadata) => {
                metadata.userData.includeChild = false;
                metadata.subMetas = {};
            });
        }
        const input = await snapshot();
        const receipt = await database.prepareExternalSnapshot(input);
        const consumer = database.path2asset.get(file('consumer.iref'));
        expect(database.getAsset(target.uuid)).to.equal(null);
        expect(identityReferenceImports).to.equal(previous + 1);
        expect(await fse.readFile(consumer.library + '.reference', 'utf8')).to.equal('missing');
        expect(receipt.snapshotDigest).to.equal(input.expectedSnapshotDigest);
        await prepare();
        expect(identityReferenceImports).to.equal(previous + 1);
    });

    it('registers current script identities without invoking script compilation', async () => {
        await addSource('script.ts', 'class Before {}');
        const beforeCalls = compileCalls;
        await fse.writeFile(file('script.ts'), 'class After {}');
        const receipt = await prepare();
        expect(compileCalls).to.equal(beforeCalls);
        expect(receipt.scriptCompilation).to.equal('not-performed');
        expect(receipt.scriptRegistrationCount).to.equal(1);
        expect(database.path2asset.get(file('script.ts')).imported).to.equal(false);
        expect(database.infoManager.get(file('script.ts')).consumed.registrationOnly).to.equal(true);
        const second = await prepare();
        expect(second.counts.unchanged).to.equal(1);
        expect(database.path2asset.get(file('script.ts')).imported).to.equal(false);
    });

    for (const virtual of [false, true]) it(`keeps ${virtual ? 'virtual' : 'main'} importer in flight after force-callback timeout diagnostics`, async () => {
        const name = virtual ? 'slow-child.tree' : 'slow-main.slow';
        await addSource(name, 'source');
        let release;
        let entered;
        const gate = new Promise((resolve) => { release = resolve; });
        const started = new Promise((resolve) => { entered = resolve; });
        const slow = async () => { entered(); await gate; };
        if (virtual) slowChildImport = slow;
        else slowImport = slow;
        const realSetTimeout = global.setTimeout;
        const realClearTimeout = global.clearTimeout;
        const diagnostics = [];
        const fakeHandles = new Set();
        global.setTimeout = (callback, delay, ...args) => {
            if (delay !== 480000) return realSetTimeout(callback, delay, ...args);
            const handle = {};
            fakeHandles.add(handle);
            diagnostics.push(callback);
            return handle;
        };
        global.clearTimeout = (handle) => { if (!fakeHandles.has(handle)) realClearTimeout(handle); };
        let forceCalls = 0;
        database.on('unresponsive', (_asset, callbacks) => {
            forceCalls++;
            callbacks.resolve(true);
            callbacks.reject(new Error('forced-editor-reject'));
            callbacks.resolve(false);
        });
        let completed = false;
        let preparation;
        try {
            preparation = prepare().then((receipt) => { completed = true; return receipt; }, (error) => { completed = true; throw error; });
            await started;
            diagnostics.forEach((callback) => { callback(); callback(); });
            await Promise.resolve();
            expect(forceCalls).to.be.greaterThan(0);
            expect(completed).to.equal(false);
            expect(database.taskManager.busy()).to.equal(true);
            release();
            const receipt = await preparation;
            expect(receipt.verifiedAssetCount).to.equal(1);
            expect(completed).to.equal(true);
        } finally {
            release();
            if (preparation) await preparation.catch(() => undefined);
            global.setTimeout = realSetTimeout;
            global.clearTimeout = realClearTimeout;
        }
    });

    it('rejects snapshots containing symlinks', async () => {
        await fse.outputFile(path.join(root, 'outside'), 'outside');
        await fse.symlink(path.join(root, 'outside'), file('linked.png'));
        await rejected(snapshot, 'linked path');
    });
});
