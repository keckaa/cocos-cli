export {};

jest.mock('@cocos/asset-db', () => ({ AssetActionEnum: { add: 0, change: 1, delete: 2, none: 3 }, refresh: jest.fn() }));
jest.mock('../manager/plugin', () => ({ __esModule: true, default: {} }));
jest.mock('../manager/asset-handler', () => ({ __esModule: true, default: {} }));
jest.mock('../manager/filesystem', () => ({ setFileSystemProvider: jest.fn() }));
jest.mock('../../base/console', () => ({ newConsole: {
    trackTimeStart: jest.fn(), trackTimeEnd: jest.fn(), trackMemoryStart: jest.fn(), trackMemoryEnd: jest.fn(),
} }));
jest.mock('../../base/i18n', () => ({ __esModule: true, default: { t: (key: string) => key } }));
jest.mock('../../base/utils', () => ({ __esModule: true, default: { Path: { normalize: (value: string) => value } } }));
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

    it('waits for unawaited event writes before reporting idle or starting preparation', async () => {
        const childEntered = deferred();
        const outerBodyFinished = deferred();
        const finishChild = deferred();
        const order: string[] = [];
        let child!: Promise<unknown>;
        manager.on('managed-write-event', () => {
            child = manager.addTask(async () => {
                order.push('child-start');
                childEntered.resolve();
                await finishChild.promise;
                order.push('child-end');
            }, []);
        });
        manager.assetDBMap.assets = { prepareExternalSnapshot: async () => { order.push('prepare'); return {}; } };

        const outer = manager.addTask(async () => {
            manager.emit('managed-write-event');
            order.push('outer-end');
            outerBodyFinished.resolve();
        }, []);
        await childEntered.promise;
        await outerBodyFinished.promise;
        await new Promise<void>((resolve) => setImmediate(resolve));
        expect(manager.hasPendingManagedTasks()).toBe(true);
        const prepare = manager.prepareExternalSnapshot({});
        expect(manager.hasPendingManagedTasks()).toBe(true);
        expect(order).toEqual(['child-start', 'outer-end']);

        finishChild.resolve();
        await Promise.all([outer, child, prepare]);
        expect(order).toEqual(['child-start', 'outer-end', 'child-end', 'prepare']);
        expect(manager.hasPendingManagedTasks()).toBe(false);
    });

    it('handles an unawaited event-write rejection and releases the queue', async () => {
        const expectedError = new Error('event write failed');
        const unhandled: unknown[] = [];
        const onUnhandled = (reason: unknown) => unhandled.push(reason);
        process.on('unhandledRejection', onUnhandled);
        const loggedError = jest.spyOn(console, 'error').mockImplementation(() => undefined);
        try {
            manager.on('managed-failing-write-event', () => {
                void manager.addTask(async () => { throw expectedError; }, []);
            });
            manager.assetDBMap.assets = { prepareExternalSnapshot: jest.fn().mockResolvedValue({ generation: 1 }) };
            const outer = manager.addTask(async () => { manager.emit('managed-failing-write-event'); }, []);
            const prepare = manager.prepareExternalSnapshot({});

            await expect(outer).resolves.toBeUndefined();
            await expect(prepare).resolves.toEqual({ generation: 1 });
            await new Promise<void>((resolve) => setImmediate(resolve));
            expect(unhandled).toEqual([]);
            expect(loggedError).toHaveBeenCalledWith(expect.stringContaining('Nested AssetDB task failed'), expectedError);
            expect(manager.hasPendingManagedTasks()).toBe(false);
        } finally {
            process.removeListener('unhandledRejection', onUnhandled);
            loggedError.mockRestore();
        }
    });

    it('preserves recovery from an awaited and caught nested failure', async () => {
        const expectedError = new Error('recoverable nested write');
        const loggedError = jest.spyOn(console, 'error').mockImplementation(() => undefined);
        try {
            await expect(manager.addTask(async () => {
                try { await manager.addTask(async () => { throw expectedError; }, []); }
                catch (error) { expect(error).toBe(expectedError); }
                return 'recovered';
            }, [])).resolves.toBe('recovered');
            expect(manager.hasPendingManagedTasks()).toBe(false);
        } finally { loggedError.mockRestore(); }
    });

    it.each(['refresh', '_startDB', 'addDB'])('tracks an unawaited ready-manager %s invoked by an event', async (method) => {
        const entered = deferred();
        const finish = deferred();
        const order: string[] = [];
        const body = async () => { entered.resolve(); await finish.promise; order.push('child-end'); };
        let args: unknown[] = [];
        if (method === 'refresh') {
            manager._refresh = body;
        } else if (method === '_startDB') {
            manager.assetDBMap.custom = { options: { name: 'custom' }, start: body };
            manager.assetDBInfo.custom = { name: 'custom' };
            args = ['custom'];
        } else {
            manager.startDB = body;
            args = [{ name: 'custom', target: '/fixture/custom', temp: '/fixture/temp', library: '/fixture/library' }];
        }
        manager.assetDBMap.assets = { prepareExternalSnapshot: async () => { order.push('prepare'); return {}; } };
        let child!: Promise<unknown>;
        manager.on('manager-write-event', () => { child = manager[method](...args); });
        const outer = manager.addTask(async () => { manager.emit('manager-write-event'); }, []);
        await entered.promise;
        await new Promise<void>((resolve) => setImmediate(resolve));
        expect(manager.hasPendingManagedTasks()).toBe(true);
        const preparing = manager.prepareExternalSnapshot({});
        await Promise.resolve();
        expect(order).toEqual([]);
        finish.resolve();
        await Promise.all([outer, child, preparing]);
        expect(order).toEqual(['child-end', 'prepare']);
        expect(manager.hasPendingManagedTasks()).toBe(false);
    });

    it('waits for running child writes even when the outer operation fails', async () => {
        const finishChild = deferred();
        const childEntered = deferred();
        const expectedError = new Error('outer failed');
        const order: string[] = [];
        let child!: Promise<unknown>;
        manager.on('managed-write-event', () => {
            child = manager.addTask(async () => {
                childEntered.resolve();
                await finishChild.promise;
                order.push('child-ended');
            }, []);
        });
        manager.assetDBMap.assets = { prepareExternalSnapshot: async () => { order.push('prepare'); return {}; } };
        const outer = manager.addTask(async () => { manager.emit('managed-write-event'); throw expectedError; }, []);
        const outerResult = outer.then(() => undefined, (error: unknown) => error);
        await childEntered.promise;
        const preparing = manager.prepareExternalSnapshot({});
        await new Promise<void>((resolve) => setImmediate(resolve));
        expect(order).toEqual([]);
        expect(manager.hasPendingManagedTasks()).toBe(true);
        finishChild.resolve();
        expect(await outerResult).toBe(expectedError);
        await Promise.all([child, preparing]);
        expect(order).toEqual(['child-ended', 'prepare']);
        expect(manager.hasPendingManagedTasks()).toBe(false);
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

    it('keeps the whole waiting batch ahead of writes arriving while its first task runs', async () => {
        manager.state = 'busy';
        const firstEntered = deferred();
        const finishFirst = deferred();
        const order: string[] = [];
        const first = manager.addTask(async () => {
            order.push('A-start');
            firstEntered.resolve();
            await finishFirst.promise;
            order.push('A-end');
        }, []);
        const second = manager.addTask(async () => { order.push('B'); }, []);

        manager.state = 'free';
        const draining = manager.step();
        await firstEntered.promise;
        const third = manager.addTask(async () => { order.push('C'); }, []);
        finishFirst.resolve();

        await Promise.all([draining, first, second, third]);
        expect(order).toEqual(['A-start', 'A-end', 'B', 'C']);
        expect(manager.hasPendingManagedTasks()).toBe(false);
    });

    it('defers a full refresh when an earlier batch item starts resource work', async () => {
        manager.state = 'busy';
        const order: string[] = [];
        manager.assetDBMap.assets = { options: { target: '/fixture/assets' }, refresh: async () => { order.push('refresh'); } };
        const resource = manager.addTask(async () => {
            manager.assetBusyTask.add('ongoing-resource');
            order.push('resource-start');
        }, []);
        const refresh = manager.refresh();
        const finishResource = manager.addTask(async () => {
            order.push('resource-end');
            manager.assetBusyTask.delete('ongoing-resource');
            void manager.step();
        }, []);

        manager.state = 'free';
        await manager.step();
        await Promise.all([resource, refresh, finishResource]);
        expect(order).toEqual(['resource-start', 'resource-end', 'refresh']);
        const { newConsole } = require('../../base/console');
        expect(newConsole.trackTimeStart).toHaveBeenCalledWith('asset-db:refresh-all-database');
        expect(newConsole.trackTimeEnd).toHaveBeenCalledWith('asset-db:refresh-all-database');
        expect(manager.hasPendingManagedTasks()).toBe(false);
    });

    it('rechecks resource work for a refresh accepted before an earlier tail item starts', async () => {
        const order: string[] = [];
        manager.assetDBMap.assets = { options: { target: '/fixture/assets' }, refresh: async () => { order.push('refresh'); } };
        const resource = manager.addTask(async () => {
            manager.assetBusyTask.add('ongoing-resource');
            order.push('resource-start');
        }, []);
        const refresh = manager.refresh();
        const finishResource = manager.addTask(async () => {
            order.push('resource-end');
            manager.assetBusyTask.delete('ongoing-resource');
            void manager.step();
        }, []);
        await Promise.all([resource, refresh, finishResource]);
        expect(order).toEqual(['resource-start', 'resource-end', 'refresh']);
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
