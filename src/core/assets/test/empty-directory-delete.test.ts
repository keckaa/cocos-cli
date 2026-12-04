import { createHash, randomUUID } from 'crypto';
import * as fileSystem from 'fs/promises';
import { mkdtemp, mkdir, readFile, realpath, rm, symlink, writeFile } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import { Asset, AssetDB, Importer } from '@cocos/asset-db';
import assetDBManager from '../manager/asset-db';
import assetOperation from '../manager/operation';
import assetQuery from '../manager/query';
import { assetDeleteEmptyDirectoryCapability, resetFileSystemProvider, setFileSystemProvider } from '../manager/filesystem';

jest.mock('../../scripting', () => ({
    __esModule: true,
    default: { updateDatabases: jest.fn(), isTargetReady: jest.fn(() => true) },
}));

class DirectoryImporter extends Importer {
    get name() { return 'directory'; }
    get version() { return '1.2.0'; }
    async validate(asset: Asset) { return asset.isDirectory(); }
    async import() { return true; }
}

describe('tracked empty AssetDB directory deletion', () => {
    const dbPath = 'db://assets/obsolete';
    let root: string;
    let target: string;
    let database: AssetDB;
    let originalMeta: Buffer;
    let originalIdentity: { uuid: string; metaSha256: string };

    beforeEach(async () => {
        root = await realpath(await mkdtemp(join(tmpdir(), 'cocos-empty-directory-delete-')));
        const assets = join(root, 'assets');
        target = join(assets, 'obsolete');
        await mkdir(target, { recursive: true });
        await mkdir(join(assets, 'keep'));
        await mkdir(join(root, 'library'));
        database = new AssetDB({
            name: 'assets', target: assets, library: join(root, 'library'), temp: join(root, 'temp'),
            level: 0, ignoreFiles: [], readonly: false,
        });
        database.importerManager.add(DirectoryImporter, ['']);
        assetDBManager.assetDBMap.assets = database;
        assetDBManager.assetDBInfo.assets = {
            ...database.options, state: 'startup', visible: true, preImportExtList: [],
        };
        assetDBManager.ready = true;
        await database.start();
        originalMeta = await readFile(`${target}.meta`);
        originalIdentity = { uuid: assetQuery.queryAsset(dbPath)!.uuid, metaSha256: createHash('sha256').update(originalMeta).digest('hex') };
    });

    afterEach(async () => {
        jest.restoreAllMocks();
        resetFileSystemProvider();
        if (database) await database.stop();
        delete assetDBManager.assetDBMap.assets;
        delete assetDBManager.assetDBInfo.assets;
        assetDBManager.ready = false;
        await rm(root, { recursive: true, force: true });
    });

    it('removes the empty directory and sidecar and retires both AssetDB lookups', async () => {
        const keptMeta = join(root, 'assets/keep.meta');
        const keptBytes = await readFile(keptMeta);
        await expect(assetOperation.removeAsset(dbPath, { emptyDirectory: originalIdentity }))
            .resolves.toMatchObject({ uuid: originalIdentity.uuid });
        await expect(readFile(target)).rejects.toMatchObject({ code: 'ENOENT' });
        await expect(readFile(`${target}.meta`)).rejects.toMatchObject({ code: 'ENOENT' });
        expect(assetQuery.queryAsset(dbPath)).toBeNull();
        expect(assetQuery.queryAsset(originalIdentity.uuid)).toBeNull();
        expect(await readFile(keptMeta)).toEqual(keptBytes);
    });

    it('preserves a replacement sidecar created during AssetDB deletion', async () => {
        const uuid = randomUUID();
        const replacementMeta = JSON.stringify({ ...JSON.parse(originalMeta.toString('utf8')), uuid });
        const onDelete = jest.fn(() => {
            // The guarded unlink has finished by the time AssetDB announces deletion.
            const disk = require('fs') as typeof import('fs');
            disk.mkdirSync(target);
            disk.writeFileSync(`${target}.meta`, replacementMeta);
        });
        database.once('delete', onDelete);
        const refresh = jest.spyOn(database, 'refresh');

        await expect(assetOperation.removeAsset(dbPath, { emptyDirectory: originalIdentity }))
            .rejects.toMatchObject({ code: 'ASSET_DIRECTORY_REPLACED' });
        expect(onDelete).toHaveBeenCalledWith(expect.objectContaining({ uuid: originalIdentity.uuid }));
        expect(await readFile(`${target}.meta`, 'utf8')).toBe(replacementMeta);
        expect(assetQuery.queryAsset(dbPath)).toBeNull();
        expect(assetQuery.queryAsset(originalIdentity.uuid)).toBeNull();
        expect(refresh).not.toHaveBeenCalled();
    });

    it('lets rmdir protect a child created externally after AssetDB registered the directory', async () => {
        const child = join(target, '.hidden');
        await writeFile(child, 'keep me');
        await expect(assetOperation.removeAsset(target, { emptyDirectory: originalIdentity }))
            .rejects.toMatchObject({ code: 'ENOTEMPTY' });
        expect(await readFile(child, 'utf8')).toBe('keep me');
        expect(await readFile(`${target}.meta`)).toEqual(originalMeta);
        expect(assetQuery.queryAsset(dbPath)?.uuid).toBe(originalIdentity.uuid);
    });

    it('fails safely on an unrecognized filesystem provider and an incorrect UUID or metadata digest', async () => {
        await expect(assetOperation.removeAsset(dbPath, { emptyDirectory: { ...originalIdentity, uuid: randomUUID() } }))
            .rejects.toThrow('identity does not match');
        await expect(assetOperation.removeAsset(dbPath, { emptyDirectory: { ...originalIdentity, metaSha256: '0'.repeat(64) } }))
            .rejects.toThrow('metadata changed');
        const remove = jest.fn();
        setFileSystemProvider({ delete: remove });
        expect(assetDeleteEmptyDirectoryCapability()).toBeUndefined();
        await expect(assetOperation.removeAsset(dbPath, { emptyDirectory: originalIdentity }))
            .rejects.toThrow('provider does not support');
        expect(remove).not.toHaveBeenCalled();
        expect(await readFile(`${target}.meta`)).toEqual(originalMeta);
        expect(assetQuery.queryAsset(dbPath)?.uuid).toBe(originalIdentity.uuid);
    });

    it('reports a partial failure without attempting to refresh away the original metadata', async () => {
        // Use the original CommonJS module so the operation observes the injected I/O failure.
        const disk = require('fs/promises') as typeof fileSystem;
        jest.spyOn(disk, 'unlink').mockRejectedValueOnce(Object.assign(new Error('metadata denied'), { code: 'EACCES' }));
        await expect(assetOperation.removeAsset(dbPath, { emptyDirectory: originalIdentity }))
            .rejects.toThrow('Empty directory removed but metadata could not be removed');
        await expect(readFile(target)).rejects.toMatchObject({ code: 'ENOENT' });
        expect(await readFile(`${target}.meta`)).toEqual(originalMeta);
        expect(assetQuery.queryAsset(dbPath)?.uuid).toBe(originalIdentity.uuid);
    });

    it('preserves configured or unfamiliar metadata even when its hash is correctly supplied', async () => {
        const metadata = JSON.stringify({ ...JSON.parse(originalMeta.toString('utf8')), files: ['custom.json'] });
        await writeFile(`${target}.meta`, metadata);
        await expect(assetOperation.removeAsset(dbPath, { emptyDirectory: {
            uuid: originalIdentity.uuid, metaSha256: createHash('sha256').update(metadata).digest('hex'),
        } })).rejects.toThrow('not an unconfigured directory');
        expect(await readFile(`${target}.meta`, 'utf8')).toBe(metadata);
        expect(assetQuery.queryAsset(dbPath)?.uuid).toBe(originalIdentity.uuid);
    });

    async function simulateColdClone() {
        // Git preserved the sidecar but omitted the physical empty directory.
        await database.stop();
        await rm(target, { recursive: true });
        database = new AssetDB(database.options);
        database.importerManager.add(DirectoryImporter, ['']);
        assetDBManager.assetDBMap.assets = database;
        await database.start();
        expect(await readFile(`${target}.meta`)).toEqual(originalMeta);
        expect(assetQuery.queryAsset(dbPath)).toBeNull();
        expect(assetQuery.queryAsset(originalIdentity.uuid)).toBeNull();
    }

    it('reclaims a cold clone directory sidecar without materializing or registering its missing directory', async () => {
        await simulateColdClone();
        const refresh = jest.spyOn(database, 'refresh');
        await expect(assetOperation.removeAsset(dbPath, { emptyDirectory: originalIdentity })).resolves.toBeNull();
        expect(refresh).not.toHaveBeenCalled();
        await expect(readFile(target)).rejects.toMatchObject({ code: 'ENOENT' });
        await expect(readFile(`${target}.meta`)).rejects.toMatchObject({ code: 'ENOENT' });
        expect(assetQuery.queryAsset(dbPath)).toBeNull();
        expect(assetQuery.queryAsset(originalIdentity.uuid)).toBeNull();
    });

    it('protects a child in an unregistered directory that appeared since the cold clone', async () => {
        await simulateColdClone();
        await mkdir(target);
        const child = join(target, '.hidden');
        await writeFile(child, 'keep me');
        await expect(assetOperation.removeAsset(dbPath, { emptyDirectory: originalIdentity }))
            .rejects.toMatchObject({ code: 'ENOTEMPTY' });
        expect(await readFile(child, 'utf8')).toBe('keep me');
        expect(await readFile(`${target}.meta`)).toEqual(originalMeta);
    });

    it.each(['uuid', 'path', 'child'])('rejects a stale %s index when no consistent directory identity exists', async (kind) => {
        await simulateColdClone();
        const existing = assetQuery.queryAsset('db://assets/keep') as Asset;
        if (kind === 'uuid') database.uuid2asset.set(originalIdentity.uuid, existing);
        if (kind === 'path') database.path2asset.set(target, existing);
        if (kind === 'child') {
            const ghost = new Asset(join(target, 'ghost'), { ...existing.meta, uuid: randomUUID() }, database);
            database.uuid2asset.set(ghost.uuid, ghost);
        }
        await expect(assetOperation.removeAsset(dbPath, { emptyDirectory: originalIdentity }))
            .rejects.toThrow(/directory identity/);
        expect(await readFile(`${target}.meta`)).toEqual(originalMeta);
    });

    it.each(['db://assets/./obsolete', 'db://assets/keep/../obsolete', 'db://assets/%6fbsolete', 'db://assets/obsolete@child'])
        ('rejects ambiguous addresses before removing files: %s', async identifier => {
            await expect(assetOperation.removeAsset(identifier, { emptyDirectory: originalIdentity }))
                .rejects.toThrow('path is not canonical');
            expect(await readFile(`${target}.meta`)).toEqual(originalMeta);
        });

    (process.platform === 'win32' ? it.skip : it)('rejects a directory replaced by a link after registration', async () => {
        await rm(target, { recursive: true });
        await symlink(join(root, 'assets/keep'), target, 'dir');
        await expect(assetOperation.removeAsset(dbPath, { emptyDirectory: originalIdentity }))
            .rejects.toThrow('path is not canonical');
        expect(await readFile(`${target}.meta`)).toEqual(originalMeta);
    });
});
