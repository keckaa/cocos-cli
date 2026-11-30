export {};

const mockQueryAsset = jest.fn();
const mockCopyPath = jest.fn();
const mockSaveAsset = jest.fn();
const mockCreateAsset = jest.fn();
const mockRefresh = jest.fn(async () => 1);
const mockMergeMeta = jest.fn((target, source) => Object.assign(target, source));
jest.mock('@cocos/asset-db', () => ({ AssetActionEnum: { add: 0, change: 1, delete: 2, none: 3 }, Asset: class {},
    refresh: () => mockRefresh(), reimport: jest.fn(), queryUrl: () => 'db://assets/item.png' }));
jest.mock('../manager/plugin', () => ({ __esModule: true, default: {} }));
jest.mock('../manager/asset-handler', () => ({ __esModule: true, default: {
    saveAsset: (...args: any[]) => mockSaveAsset(...args), createAsset: (...args: any[]) => mockCreateAsset(...args),
} }));
jest.mock('../manager/filesystem', () => ({ setFileSystemProvider: jest.fn(), copyPath: (...args: any[]) => mockCopyPath(...args) }));
jest.mock('../manager/asset-copy', () => ({ copyAssetSource: jest.fn() }));
jest.mock('../manager/asset-import-meta', () => ({ importAssetPreservingMeta: jest.fn(), assertImportMetaIdentity: jest.fn() }));
jest.mock('../../base/console', () => ({ newConsole: {} }));
jest.mock('../../base/i18n', () => ({ __esModule: true, default: { t: (key: string) => key } }));
jest.mock('../../base/utils', () => ({ __esModule: true, default: { Path: { normalize: (value: string) => value }, File: {} } }));
jest.mock('../asset-config', () => ({ __esModule: true, default: { data: {} } }));
jest.mock('../../scripting', () => ({ __esModule: true, default: {} }));
jest.mock('../utils', () => ({
    decidePromiseState: jest.fn(), PROMISE_STATE: { PENDING: 'pending' }, url2path: (value: string) => value.replace('db://assets', '/fixture/assets'),
    ensureOutputData: jest.fn(), url2uuid: (value: string) => value,
    pathToDbUrlIfAssetDBPath: (value: string) => value.replace('/fixture/assets', 'db://assets'), dirnameForDbUrlOrPath: () => 'db://assets',
}));
jest.mock('../manager/query', () => ({ __esModule: true, ASSET_TREE_INFO_DATA_KEYS: [], default: {
    queryAsset: (...args: any[]) => mockQueryAsset(...args), queryAssetInfo: (...args: any[]) => ({ ...mockQueryAsset(...args), isDirectory: false }),
    queryUrl: (value: string) => value.replace('/fixture/assets', 'db://assets'), encodeAsset: (asset: any) => asset,
} }));
jest.mock('../serialized-data', () => ({}));
jest.mock('../../engine/editor-extends', () => ({ serialize: jest.fn() }));
jest.mock('../asset-handler/utils', () => ({ mergeMeta: (target: any, source: any) => mockMergeMeta(target, source) }));
jest.mock('fs-extra', () => ({ ensureDirSync: jest.fn(), existsSync: () => false, copy: jest.fn(), move: jest.fn(), remove: jest.fn() }));

const deferred = () => {
    let resolve!: (value?: unknown) => void;
    const promise = new Promise(done => { resolve = done; });
    return { promise, resolve };
};

describe('complete public asset mutations share the preparation queue', () => {
    let manager: any, operation: any, asset: any;
    beforeEach(() => {
        jest.resetModules();
        manager = require('../manager/asset-db').default;
        operation = require('../manager/operation').default;
        manager.ready = true;
        manager.assetDBInfo.assets = { name: 'assets', target: '/fixture/assets' };
        manager.autoRefreshAssetLazy = jest.fn(async () => true);
        asset = { source: '/fixture/assets/item.png', url: 'db://assets/item.png', uuid: 'identity', imported: true, invalid: false,
            meta: { importer: 'snapshot', userData: { previous: true } }, isDirectory: () => false,
            save: jest.fn(async () => true), _assetDB: { options: {}, reimport: jest.fn(async () => asset) } };
        mockQueryAsset.mockReset().mockReturnValue(asset); mockCopyPath.mockReset().mockResolvedValue(undefined);
        mockSaveAsset.mockReset().mockResolvedValue(true); mockCreateAsset.mockReset().mockResolvedValue(asset.source);
        mockRefresh.mockClear(); mockMergeMeta.mockClear();
    });

    async function blockPreparation() {
        const entered = deferred(), finish = deferred();
        manager.assetDBMap.assets = { prepareExternalSnapshot: async () => { entered.resolve(); await finish.promise; return {}; } };
        const preparing = manager.prepareExternalSnapshot({}); await entered.promise;
        return { preparing, finish };
    }

    it.each([
        ['updateUserData', () => ['identity', { next: true }]],
        ['updateUserDataByPath', () => ['identity', 'next', true]],
        ['saveAssetMeta', () => ['identity', { added: true }]],
        ['saveAsset', () => ['identity', 'content']],
        ['saveAnimationGraphDocument', () => ['identity', 'content']],
        ['createAsset', () => [{ target: '/fixture/assets/item.png', content: 'content' }]],
        ['importAsset', () => ['/source/item.png', '/fixture/assets/item.png']],
    ])('%s does not look up identities or write source/meta until preparation ends', async (method, args) => {
        const { preparing, finish } = await blockPreparation();
        const writing = operation[method](...(args as () => any[])());
        await Promise.resolve(); await Promise.resolve();
        expect(mockQueryAsset).not.toHaveBeenCalled(); expect(mockCopyPath).not.toHaveBeenCalled();
        expect(mockSaveAsset).not.toHaveBeenCalled(); expect(mockCreateAsset).not.toHaveBeenCalled(); expect(asset.save).not.toHaveBeenCalled();
        expect(asset.meta.userData).toEqual({ previous: true });
        finish.resolve(); await preparing; await writing;
    });

    it('waits for an already active source write before starting preparation', async () => {
        const wrote = deferred(), finish = deferred(); const order: string[] = [];
        mockSaveAsset.mockImplementation(async () => { order.push('write'); wrote.resolve(); await finish.promise; order.push('written'); return true; });
        const writing = operation.saveAsset('identity', 'content'); await wrote.promise;
        manager.assetDBMap.assets = { prepareExternalSnapshot: async () => { order.push('prepare'); return {}; } };
        const preparing = manager.prepareExternalSnapshot({}); await Promise.resolve(); expect(order).toEqual(['write']);
        finish.resolve(); await Promise.all([writing, preparing]); expect(order).toEqual(['write', 'written', 'prepare']);
    });

    it('supports nested create/import refresh work without deadlocking the outer mutation', async () => {
        await expect(operation.createAsset({ target: '/fixture/assets/item.png', content: 'new' })).resolves.toBe(asset);
        await expect(operation.importAsset('/source/item.png', '/fixture/assets/item.png')).resolves.toEqual([expect.objectContaining({ uuid: asset.uuid, isDirectory: false })]);
        expect(mockRefresh).toHaveBeenCalledTimes(2);
    });

    it('orders a queued Animation Graph save after an active generic write without reversing queue order', async () => {
        const graph = require('../animation-graph-service').default as any;
        asset.meta.importer = 'animation-graph';
        const document = { uuid: asset.uuid, source: asset.source, graph: {}, revision: 1 };
        graph._getOrLoad = jest.fn(async () => document);
        graph._assertExpectedVersion = jest.fn(); graph._assertSourceUnchanged = jest.fn(async () => {});
        graph._serialize = jest.fn(() => '{}'); graph._readFingerprint = jest.fn(async () => ({}));
        graph._snapshot = jest.fn(() => document); graph._emitChanged = jest.fn();
        const entered = deferred(), finish = deferred();
        const generic = manager.addTask(async () => {
            entered.resolve(); await finish.promise;
            return operation.saveAsset('identity', '{}');
        }, []);
        await entered.promise;
        const saving = graph.save('identity', {});
        await Promise.resolve(); await Promise.resolve();
        // A waiting document save has not acquired the inner graph lock.
        expect(graph._queues.size).toBe(0);
        finish.resolve();
        await expect(Promise.all([generic, saving])).resolves.toHaveLength(2);
        expect(mockSaveAsset).toHaveBeenCalledTimes(2);
    });

    it('keeps a paused public write queued and resumes its nested work without deadlock', async () => {
        // Some hosts enable this existing pause policy; the CLI's default getter
        // currently returns false. Exercise the supported queue branch directly.
        jest.spyOn(manager, 'isPause', 'get').mockImplementation(() => manager.hasPause || manager.startPause);
        manager.hasPause = true;
        const writing = operation.createAsset({ target: '/fixture/assets/item.png', content: 'new' });
        await Promise.resolve(); expect(mockCreateAsset).not.toHaveBeenCalled(); expect(manager.hasPendingManagedTasks()).toBe(true);
        await manager.resume(); await writing;
        expect(mockCreateAsset).toHaveBeenCalledTimes(1); expect(manager.hasPendingManagedTasks()).toBe(false);
    });
});
