export {};

const mockQueryAsset = jest.fn();
jest.mock('@cocos/asset-db', () => ({ AssetActionEnum: { add: 0, change: 1, delete: 2, none: 3 }, Asset: class {} }));
jest.mock('../manager/plugin', () => ({ __esModule: true, default: {} }));
jest.mock('../manager/asset-handler', () => ({ __esModule: true, default: {} }));
jest.mock('../manager/filesystem', () => ({ setFileSystemProvider: jest.fn() }));
jest.mock('../../base/console', () => ({ newConsole: {} }));
jest.mock('../../base/i18n', () => ({ __esModule: true, default: { t: (key: string) => key } }));
jest.mock('../../base/utils', () => ({ __esModule: true, default: { Path: {} } }));
jest.mock('../asset-config', () => ({ __esModule: true, default: { data: {} } }));
jest.mock('../../scripting', () => ({ __esModule: true, default: {} }));
jest.mock('../utils', () => ({ decidePromiseState: jest.fn(), PROMISE_STATE: { PENDING: 'pending' } }));
jest.mock('../manager/query', () => ({ __esModule: true, default: { queryAsset: (...args: any[]) => mockQueryAsset(...args) } }));
jest.mock('../manager/asset', () => ({ __esModule: true, default: { queryAsset: (...args: any[]) => mockQueryAsset(...args) } }));
jest.mock('../manager/operation', () => ({ __esModule: true, default: { saveAsset: jest.fn() } }));
jest.mock('../asset-handler/utils', () => ({ deserialize: jest.fn() }));
jest.mock('../../engine/editor-extends', () => ({ serialize: jest.fn() }));

describe('saved asset services use manager before resolving the source', () => {
    let manager: any;
    beforeEach(() => { jest.resetModules(); manager = require('../manager/asset-db').default; manager.ready = true; mockQueryAsset.mockReset().mockReturnValue(null); });
    it.each([
        ['material-service', 'saveMaterial', ['identity', {}]],
        ['serialized-data', 'saveSerializedData', ['identity', {}]],
        ['animation-mask', 'importAnimationMaskSkeleton', ['identity', 'skeleton']],
        ['animation-mask', 'clearAnimationMaskNodes', ['identity']],
        ['animation-mask', 'changeAnimationMaskDump', ['identity', []]],
        ['animation-mask', 'saveAnimationMask', ['identity']],
        ['animation-graph-variant', 'save', ['identity']],
    ])('%s.%s resolves the current registration only after preparation', async (moduleName, method, args) => {
        let entered!: () => void, finish!: () => void;
        const entry = new Promise<void>(resolve => { entered = resolve; });
        const blocked = new Promise<void>(resolve => { finish = resolve; });
        manager.assetDBMap.assets = { prepareExternalSnapshot: async () => { entered(); await blocked; return {}; } };
        const preparing = manager.prepareExternalSnapshot({}); await entry;
        const service = require(`../${moduleName}`);
        const target = moduleName === 'animation-graph-variant' ? service.default : service;
        const saved = target[method](...(args as any[]));
        const error = saved.catch((cause: unknown) => cause);
        await Promise.resolve(); await Promise.resolve(); expect(mockQueryAsset).not.toHaveBeenCalled();
        finish(); await preparing;
        expect(await error).toBeInstanceOf(Error); expect(mockQueryAsset).toHaveBeenCalled();
    });
});
