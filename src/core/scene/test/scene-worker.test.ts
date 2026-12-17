import { EventEmitter } from 'events';
import type { ChildProcess } from 'child_process';

import { SceneReadyChannel } from '../common';
import { SceneWorker } from '../main-process/scene-worker';

const mockFork = jest.fn();
const mockRpcStartup = jest.fn();
const mockProviderRegistrationDispose = jest.fn();
const mockListenModuleMessages = jest.fn();
const mockDisposeModuleMessages = jest.fn();

jest.mock('child_process', () => ({
    fork: (...args: any[]) => mockFork(...args),
}));

jest.mock('../../../server', () => ({
    getServerUrl: jest.fn(() => 'http://localhost:7456'),
}));

// Jest fake timers do not intercept the native timers/promises implementation.
jest.mock('node:timers/promises', () => ({
    setTimeout: (ms: number, _: unknown, { signal }: { signal: AbortSignal }) =>
        new Promise<void>((resolve, reject) => {
            const timer = setTimeout(resolve, ms);
            signal.addEventListener('abort', () => {
                clearTimeout(timer);
                reject(signal.reason);
            }, { once: true });
        }),
}));

jest.mock('../main-process/rpc', () => ({
    Rpc: {
        startup: (...args: any[]) => mockRpcStartup(...args),
    },
}));

jest.mock('../main-process/messages', () => ({
    disposeModuleMessages: (...args: any[]) => mockDisposeModuleMessages(...args),
    listenModuleMessages: (...args: any[]) => mockListenModuleMessages(...args),
}));

class MockChildProcess extends EventEmitter {
    send = jest.fn();
    kill = jest.fn();
    stdout = new EventEmitter();
    stderr = new EventEmitter();
}

function createEpipeError(): NodeJS.ErrnoException {
    const error = new Error('write EPIPE') as NodeJS.ErrnoException;
    error.code = 'EPIPE';
    return error;
}

describe('SceneWorker', () => {
    beforeEach(() => {
        jest.clearAllMocks();
        jest.useFakeTimers();
        mockRpcStartup.mockReturnValue({
            dispose: mockProviderRegistrationDispose,
        });
        mockListenModuleMessages.mockResolvedValue(undefined);
    });

    afterEach(() => {
        jest.restoreAllMocks();
        jest.useRealTimers();
    });

    it('returns true when stop gets EPIPE before exit during manual shutdown', async () => {
        const worker = new SceneWorker();
        const process = new MockChildProcess();
        (worker as any)._process = process as unknown as ChildProcess;

        const stopPromise = worker.stop();

        process.emit('error', createEpipeError());
        process.emit('exit', 0, null);

        await expect(stopPromise).resolves.toBe(true);
        expect(process.send).toHaveBeenCalledWith(SceneWorker.ExitWorkerEvent);
        expect(mockDisposeModuleMessages).toHaveBeenCalledTimes(2);
    });

    it('waits for module message listeners before resolving startup', async () => {
        const worker = new SceneWorker();
        const process = new MockChildProcess();
        mockFork.mockReturnValue(process);

        let resolveListeners!: () => void;
        mockListenModuleMessages.mockReturnValue(new Promise<void>((resolve) => {
            resolveListeners = resolve;
        }));

        const startPromise = worker.start('/engine', '/project');
        await Promise.resolve();

        process.emit('message', SceneReadyChannel);

        let settled = false;
        startPromise.then(() => {
            settled = true;
        });
        await Promise.resolve();

        expect(settled).toBe(false);

        resolveListeners();

        await expect(startPromise).resolves.toBe(true);
        expect(mockFork.mock.calls[0][2].execArgv).toEqual(['--inspect=127.0.0.1:0']);
        expect(mockRpcStartup).toHaveBeenCalledWith(process);
        expect(mockListenModuleMessages).toHaveBeenCalledTimes(1);
    });

    it('releases its Provider registration when the Worker exits', async () => {
        const worker = new SceneWorker();
        const process = new MockChildProcess();
        mockFork.mockReturnValue(process);

        const startPromise = worker.start('/engine', '/project');
        await Promise.resolve();
        process.emit('message', SceneReadyChannel);
        await expect(startPromise).resolves.toBe(true);

        process.emit('exit', 0, null);

        expect(mockProviderRegistrationDispose).toHaveBeenCalledTimes(1);
    });

    function setup() {
        const worker = new SceneWorker();
        const restarted = jest.fn();
        worker.on('restart', restarted);
        mockFork.mockImplementation(() => new MockChildProcess());
        const start = worker.start('/engine', '/project');
        return { worker, restarted, start };
    }

    it('awaits recovery after early exits and resets the budget after readiness', async () => {
        const { worker, restarted, start } = setup();
        const completed = jest.fn();
        void start.then(completed);
        for (let n = 1; n <= 3; n++) {
            worker.process.emit('exit', 1, null);
            await jest.advanceTimersByTimeAsync(2000);
            expect(mockFork).toHaveBeenCalledTimes(n + 1);
            expect(completed).not.toHaveBeenCalled();
        }
        worker.process.emit('message', SceneReadyChannel);
        await expect(start).resolves.toBe(true);
        expect(worker.status).toBe('ready');
        expect(restarted.mock.calls).toEqual([[true]]);

        worker.process.emit('exit', null, 'SIGSEGV');
        expect(worker.status).toBe('recovering');
        await jest.advanceTimersByTimeAsync(2000);
        worker.process.emit('message', SceneReadyChannel);
        await jest.advanceTimersByTimeAsync(0);
        expect(worker.status).toBe('ready');
        expect(restarted.mock.calls).toEqual([[true], [true]]);
    });

    it('reports one final failure after three retries and permits a new start', async () => {
        const { worker, restarted, start } = setup();
        for (let n = 0; n < 4; n++) {
            worker.process.emit('exit', 1, null);
            await jest.advanceTimersByTimeAsync(2000);
        }
        await expect(start).resolves.toBe(false);
        expect(worker.status).toBe('unavailable');
        expect(mockFork).toHaveBeenCalledTimes(4);
        expect(mockProviderRegistrationDispose).toHaveBeenCalledTimes(4);
        expect(restarted.mock.calls).toEqual([[false]]);
        const next = worker.start('/engine', '/project');
        worker.process.emit('message', SceneReadyChannel);
        await expect(next).resolves.toBe(true);
    });

    it('cancels backoff on stop without reviving the old session', async () => {
        const { worker, restarted, start } = setup();
        worker.process.emit('exit', 1, null);
        await jest.advanceTimersByTimeAsync(500);
        await expect(worker.start('/engine', '/project')).resolves.toBe(false);
        await expect(worker.stop()).resolves.toBe(true);
        await expect(start).resolves.toBe(false);
        const next = worker.start('/engine', '/other');
        worker.process.emit('message', SceneReadyChannel);
        await expect(next).resolves.toBe(true);
        await jest.advanceTimersByTimeAsync(5000);
        expect(mockFork).toHaveBeenCalledTimes(2);
        expect(restarted).not.toHaveBeenCalled();
        expect(worker.status).toBe('ready');
    });

    it('does not restart when stopped during startup', async () => {
        const { worker, start } = setup();
        const child = worker.process;
        const stop = worker.stop();
        child.emit('exit', null, 'SIGTERM');
        await expect(stop).resolves.toBe(true);
        await expect(start).resolves.toBe(false);
        await jest.advanceTimersByTimeAsync(35000);
        expect(mockFork).toHaveBeenCalledTimes(1);
        expect(worker.status).toBe('unavailable');
    });

    it('ignores a stale listener failure and exit after startup timed out', async () => {
        const debug = jest.spyOn(console, 'debug');
        let rejectOld!: (e: Error) => void;
        mockListenModuleMessages.mockReturnValueOnce(new Promise<void>((_, reject) => { rejectOld = reject; }));
        const { worker, start } = setup();
        const old = worker.process;
        await jest.advanceTimersByTimeAsync(1000);
        old.emit('message', SceneReadyChannel);
        await jest.advanceTimersByTimeAsync(31000);
        expect(old.kill).toHaveBeenCalledWith('SIGTERM');
        const current = worker.process;
        rejectOld(new Error('old registration'));
        old.emit('exit', null, 'SIGTERM');
        await jest.advanceTimersByTimeAsync(0);
        expect(worker.process).toBe(current);
        expect(mockProviderRegistrationDispose).toHaveBeenCalledTimes(1);
        expect(mockDisposeModuleMessages).toHaveBeenCalledTimes(1);
        await jest.advanceTimersByTimeAsync(250);
        current.emit('message', SceneReadyChannel);
        await expect(start).resolves.toBe(true);
        expect(debug).toHaveBeenCalledWith('[Scene] retry=0 result=failed childReadyMs=1000 listenersMs=- totalMs=30000');
        expect(debug).toHaveBeenCalledWith('[Scene] retry=1 result=ready childReadyMs=250 listenersMs=0 totalMs=250');
    });
});
