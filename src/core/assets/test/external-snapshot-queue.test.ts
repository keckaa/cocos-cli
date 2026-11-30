export {};

jest.mock('@cocos/asset-db', () => ({ AssetActionEnum: { add: 0, change: 1, delete: 2, none: 3 }, refresh: jest.fn() }));
jest.mock('../manager/plugin', () => ({ __esModule: true, default: {} }));
jest.mock('../manager/asset-handler', () => ({ __esModule: true, default: {} }));
jest.mock('../manager/filesystem', () => ({ setFileSystemProvider: jest.fn() }));
jest.mock('../../base/console', () => ({ newConsole: {} }));
jest.mock('../../base/i18n', () => ({ __esModule: true, default: { t: (key: string) => key } }));
jest.mock('../../base/utils', () => ({ __esModule: true, default: { Path: {} } }));
jest.mock('../asset-config', () => ({ __esModule: true, default: { data: {} } }));
jest.mock('../../scripting', () => ({ __esModule: true, default: {} }));
jest.mock('../utils', () => ({ decidePromiseState: jest.fn(), PROMISE_STATE: { PENDING: 'pending' } }));

const deferred = () => {
    let resolve!: (value?: unknown) => void;
    const promise = new Promise((done) => { resolve = done; });
    return { promise, resolve };
};

describe('external snapshot manager boundary', () => {
    let manager: any;
    beforeEach(() => {
        jest.resetModules();
        manager = require('../manager/asset-db').default;
        manager.ready = true;
    });

    it('waits for an earlier ordinary mutation and queues later mutations until preparation finishes', async () => {
        const mutation = deferred();
        const preparing = deferred();
        const order: string[] = [];
        manager.assetDBMap.assets = {
            prepareExternalSnapshot: async () => { order.push('prepare'); await preparing.promise; order.push('prepared'); return {}; },
        };
        const earlier = manager.addTask(async () => { order.push('mutation'); await mutation.promise; order.push('mutated'); }, []);
        const prepare = manager.prepareExternalSnapshot({});
        const later = manager.addTask(async () => { order.push('later'); }, []);
        expect(manager.hasPendingManagedTasks()).toBe(true);
        await Promise.resolve();
        expect(order).toEqual(['mutation']);
        mutation.resolve();
        await earlier;
        await Promise.resolve();
        expect(order).toEqual(['mutation', 'mutated', 'prepare']);
        preparing.resolve();
        await Promise.all([prepare, later]);
        expect(order).toEqual(['mutation', 'mutated', 'prepare', 'prepared', 'later']);
        expect(manager.hasPendingManagedTasks()).toBe(false);
    });

    it('does not deadlock awaited nested operations from the same mutation', async () => {
        const order: string[] = [];
        await manager.addTask(async () => {
            order.push('outer');
            await manager.addTask(async () => { order.push('inner'); }, []);
            order.push('done');
        }, []);
        expect(order).toEqual(['outer', 'inner', 'done']);
    });

    it('keeps a request arriving while prepare runs queued instead of running it against changing mappings', async () => {
        const entered = deferred();
        const finish = deferred();
        const order: string[] = [];
        manager.assetDBMap.assets = {
            prepareExternalSnapshot: async () => { entered.resolve(); await finish.promise; order.push('prepared'); return {}; },
        };
        const preparing = manager.prepareExternalSnapshot({});
        await entered.promise;
        const mutation = manager.addTask(async () => { order.push('mutation'); }, []);
        await Promise.resolve();
        expect(order).toEqual([]);
        finish.resolve();
        await Promise.all([preparing, mutation]);
        expect(order).toEqual(['prepared', 'mutation']);
    });

    it('does not let a delayed child of a completed operation bypass a later preparation', async () => {
        const enter = deferred();
        const finish = deferred();
        const order: string[] = [];
        let delayed!: () => void;
        let delayedDone!: Promise<unknown>;
        await manager.addTask(async () => {
            delayedDone = new Promise((resolve) => {
                const child = deferred();
                delayed = () => child.resolve();
                void child.promise.then(async () => {
                    await manager.addTask(async () => { order.push('child'); }, []);
                    resolve(undefined);
                });
            });
        }, []);
        manager.assetDBMap.assets = { prepareExternalSnapshot: async () => { enter.resolve(); await finish.promise; order.push('prepared'); return {}; } };
        const preparing = manager.prepareExternalSnapshot({});
        await enter.promise;
        delayed();
        await Promise.resolve();
        expect(order).toEqual([]);
        finish.resolve();
        await Promise.all([preparing, delayedDone]);
        expect(order).toEqual(['prepared', 'child']);
    });

    it('releases the queue after a failed prepare without merging distinct requests', async () => {
        const controlledError = new Error('import rejected');
        const prepareMock = jest.fn().mockRejectedValueOnce(controlledError).mockResolvedValueOnce({ generation: 2 });
        manager.assetDBMap.assets = { prepareExternalSnapshot: prepareMock };
        const first = manager.prepareExternalSnapshot({ request: 1 });
        const second = manager.prepareExternalSnapshot({ request: 2 });
        await expect(first).rejects.toBe(controlledError);
        await expect(second).resolves.toEqual({ generation: 2 });
        expect(prepareMock).toHaveBeenNthCalledWith(1, { request: 1 });
        expect(prepareMock).toHaveBeenNthCalledWith(2, { request: 2 });
        expect(manager.hasPendingManagedTasks()).toBe(false);
    });

    it('reports pending waiting work without blocking a readonly status query', async () => {
        manager.state = 'busy';
        const work = manager.addTask(async () => undefined, []);
        expect(manager.hasPendingManagedTasks()).toBe(true);
        manager.state = 'free';
        await manager.step();
        await work;
        expect(manager.hasPendingManagedTasks()).toBe(false);
    });

    it('does not coalesce distinct object updates while the manager is busy', async () => {
        manager.state = 'busy';
        const applied: unknown[] = [];
        const update = async (uuid: string, value: unknown) => { applied.push({ uuid, value }); };
        const firstValue = { label: 'first' };
        const secondValue = { label: 'second' };
        const first = manager.addTask(update, ['same-uuid', firstValue]);
        const second = manager.addTask(update, ['same-uuid', secondValue]);
        expect(manager.hasPendingManagedTasks()).toBe(true);
        manager.state = 'free';
        await manager.step();
        await Promise.all([first, second]);
        expect(applied).toEqual([{ uuid: 'same-uuid', value: firstValue }, { uuid: 'same-uuid', value: secondValue }]);
        expect(manager.hasPendingManagedTasks()).toBe(false);
    });

    it('rejects a failed lazy parent refresh, clears busy state and permits the next preparation', async () => {
        jest.useFakeTimers();
        try {
            const failure = new Error('parent refresh failed');
            const refresh = require('@cocos/asset-db').refresh as jest.Mock;
            refresh.mockRejectedValueOnce(failure);
            const lazy = manager.autoRefreshAssetLazy('db://assets/folder');
            const rejected = expect(lazy).rejects.toBe(failure);
            expect(manager.hasPendingManagedTasks()).toBe(true);
            await jest.advanceTimersByTimeAsync(100);
            await rejected;
            expect(manager.hasPendingManagedTasks()).toBe(false);
            manager.assetDBMap.assets = { prepareExternalSnapshot: jest.fn().mockResolvedValue({ generation: 1 }) };
            await expect(manager.prepareExternalSnapshot({})).resolves.toEqual({ generation: 1 });
            expect(manager.hasPendingManagedTasks()).toBe(false);
        } finally { jest.useRealTimers(); }
    });

    it('does not settle lazy waiters added while an earlier batch is running', async () => {
        jest.useFakeTimers();
        try {
            const refresh = require('@cocos/asset-db').refresh as jest.Mock;
            const firstGate = deferred();
            refresh.mockImplementationOnce(async () => { await firstGate.promise; }).mockResolvedValueOnce(undefined);
            const first = manager.autoRefreshAssetLazy('db://assets/first');
            await jest.advanceTimersByTimeAsync(100);
            let secondSettled = false;
            const second = manager.autoRefreshAssetLazy('db://assets/second').then(() => { secondSettled = true; });
            firstGate.resolve();
            await first;
            expect(secondSettled).toBe(false);
            expect(manager.hasPendingManagedTasks()).toBe(true);
            await jest.advanceTimersByTimeAsync(100);
            await second;
            expect(refresh.mock.calls).toEqual([['db://assets/first'], ['db://assets/second']]);
            expect(manager.hasPendingManagedTasks()).toBe(false);
        } finally { jest.useRealTimers(); }
    });
});
