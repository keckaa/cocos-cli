import { fork, ChildProcess } from 'child_process';
import path from 'path';
import { EventEmitter } from 'events';
import { SceneProcessEventTag, SceneReadyChannel } from '../common';
import { Rpc } from './rpc';
import type { SceneCommandProviderRegistration } from './rpc';
import { getServerUrl } from '../../../server';
import { disposeModuleMessages, listenModuleMessages } from './messages';
import { setTimeout as delay } from 'node:timers/promises';

export interface ISceneWorkerEvents {
    'restart': boolean,
}

export class SceneWorker {

    static ExitWorkerEvent = 'scene-process:exit';

    private _process: ChildProcess | null = null;
    public get process(): ChildProcess {
        if (!this._process) {
            throw new Error('Scene worker 未初始化, 请使用 sceneWorker.start');
        }
        return this._process;
    }

    private eventEmitter = new EventEmitter();

    private readonly maxRestartAttempts = 3;
    private session?: AbortController;
    private ready = false;
    private commandProviderRegistration: SceneCommandProviderRegistration | null = null;

    get status(): 'ready' | 'recovering' | 'unavailable' {
        if (!this.session) return 'unavailable';
        return this.ready ? 'ready' : 'recovering';
    }

    async start(enginePath: string, projectPath: string): Promise<boolean> {
        if (this.session || this._process) {
            console.warn('场景进程已启动或正在恢复，请先停止');
            return false;
        }
        const session = new AbortController();
        this.session = session;
        return this.launch(enginePath, projectPath, session, 0);
    }

    // Only this loop retries. An exit before readiness settles the current
    // attempt; an exit after readiness starts a new recovery cycle.
    private async launch(enginePath: string, projectPath: string, session: AbortController, firstAttempt: number): Promise<boolean> {
        const { signal } = session;
        for (let attempt = firstAttempt; attempt <= this.maxRestartAttempts; attempt++) {
            if (attempt > 0) {
                console.log(`等待 2 秒后重启场景进程 (第 ${attempt}/${this.maxRestartAttempts} 次)`);
                try {
                    await delay(2000, undefined, { signal });
                } catch (error) {
                    if (!signal.aborted) throw error;
                }
            }
            if (signal.aborted) return false;
            const success = await this.startOnce(enginePath, projectPath, session, attempt);
            if (signal.aborted) return false;
            if (success) {
                if (attempt > 0) {
                    console.log('场景进程重启成功');
                    this.emit<ISceneWorkerEvents>('restart', true);
                }
                return true;
            }
        }
        this.session = undefined;
        console.error('场景进程重启次数已达上限，场景功能不可用');
        this.emit<ISceneWorkerEvents>('restart', false);
        return false;
    }

    private startOnce(enginePath: string, projectPath: string, session: AbortController, retry: number): Promise<boolean> {
        const started = performance.now();
        const elapsed = () => Math.round(performance.now() - started);
        // These run concurrently. Record both from the same origin, even on timeout.
        let childReadyMs: number | undefined;
        let listenersMs: number | undefined;
        return new Promise((resolve) => {
            const complete = (success: boolean) => {
                const result = session.signal.aborted ? 'cancelled' : success ? 'ready' : 'failed';
                console.debug(`[Scene] retry=${retry} result=${result} childReadyMs=${childReadyMs ?? '-'} `
                    + `listenersMs=${listenersMs ?? '-'} totalMs=${elapsed()}`);
                resolve(success);
            };
            let child: ChildProcess;
            try {
                const args = [
                    `--enginePath=${enginePath}`,
                    `--projectPath=${projectPath}`,
                    `--serverURL=${getServerUrl()}`,
                ];
                const processPath = path.join(__dirname, '../../../../dist/core/scene/scene-process/main.js');
                child = fork(processPath, args, {
                    detached: false,
                    stdio: ['pipe', 'pipe', 'pipe', 'ipc'],
                    // Bind atomically on loopback. Node prints the actual debugger URL on stderr.
                    execArgv: ['--inspect=127.0.0.1:0'],
                });
            } catch (error) {
                console.error('创建场景进程失败:', error);
                complete(false);
                return;
            }
            this._process = child;
            const { signal } = session;
            const timer = setTimeout(() => fail('场景进程启动超时'), 30000);
            const finish = (success: boolean) => {
                clearTimeout(timer);
                child.off('message', onReady);
                signal.removeEventListener('abort', cancel);
                complete(success);
            };
            const cancel = () => finish(false);
            const fail = (error: unknown) => {
                if (this._process !== child || signal.aborted || this.ready) return;
                console.error('场景进程启动失败:', error);
                this.releaseChild();
                finish(false);
                try { child.kill('SIGTERM'); } catch (err) { console.error('停止场景进程失败:', err); }
            };
            let listeners: Promise<void>;
            const onReady = (msg: unknown) => {
                if (msg !== SceneReadyChannel) return;
                childReadyMs = elapsed();
                child.off('message', onReady);
                void listeners.then(() => {
                    if (this._process !== child || signal.aborted) return;
                    this.ready = true;
                    console.log('Scene process start.');
                    finish(true);
                }, fail);
            };

            signal.addEventListener('abort', cancel, { once: true });
            child.on('message', onReady);
            child.on('error', (error) => {
                if (this.ready || signal.aborted) console.error('[Scene]', error);
                else fail(error);
            });
            child.once('exit', (code, exitSignal) => {
                if (this._process !== child) return;
                const wasReady = this.ready;
                this.releaseChild();
                if (signal.aborted) return;
                if (code !== 0 || !wasReady) {
                    console.error(`场景进程退出 code:${code}, signal:${exitSignal}`);
                }
                if (!wasReady) {
                    finish(false);
                } else if (code !== 0) {
                    void this.launch(enginePath, projectPath, session, 1).catch(error => {
                        console.error('重启场景进程失败:', error);
                    });
                } else {
                    this.session = undefined;
                }
            });

            try {
                this.commandProviderRegistration = Rpc.startup(child);
                listeners = this.registerListener();
                void listeners.then(() => { listenersMs = elapsed(); }, fail);
            } catch (error) {
                fail(error);
            }
        });
    }

    private releaseChild() {
        this.ready = false;
        this._process = null;
        this.releaseCommandProvider();
        disposeModuleMessages();
    }

    async stop() {
        this.session?.abort();
        this.session = undefined;
        const process = this._process;
        if (!process) {
            this.clear();
            return true;
        }
        disposeModuleMessages();
        return new Promise<boolean>((resolve) => {
            let settled = false;
            const cleanup = () => {
                clearTimeout(timeout);
                process.off('exit', onExit);
                process.off('error', onError);
            };
            const resolveOnce = (result: boolean) => {
                if (settled) {
                    return;
                }
                settled = true;
                cleanup();
                resolve(result);
            };
            const timeout = setTimeout(() => {
                console.warn('Scene process stop timed out, force killing...');
                try { process.kill('SIGTERM'); } catch (e) { /* ignore */ }
                this.clear();
                resolveOnce(true);
            }, 10000);

            const onExit = () => {
                console.log('Scene process stopped.');
                this.clear();
                resolveOnce(true);
            };
            const onError = (error: NodeJS.ErrnoException) => {
                if (error.code === 'EPIPE' || error.message.includes('write EPIPE')) {
                    return;
                }
                resolveOnce(false);
            };

            process.once('exit', onExit);
            process.on('error', onError);

            try {
                process.send(SceneWorker.ExitWorkerEvent);
            } catch (e) {
                try { process.kill('SIGTERM'); } catch (_) { /* ignore */ }
                this.clear();
                resolveOnce(true);
            }
        });
    }

    async registerListener() {
        this.process.on('message', (msg: { type: string, event: string, args: any[] }) => {
            if (msg && msg.type === SceneProcessEventTag) {
                this.emit(msg.event, ...msg.args);
            }
        });

        this.process.stdout?.on('data', (chunk) => {
            console.log(chunk.toString());
        });

        this.process.stderr?.on('data', (chunk) => {
            const str = chunk.toString();
            if (str.startsWith('[Scene]')) {
                console.log(chunk.toString());
            } else {
                console.log('[Scene]', chunk.toString());
            }
        });

        // 监听主进程模块的事件
        await listenModuleMessages();
    }

    /** Releases only the provider registration acquired by the current Scene Worker. */
    private releaseCommandProvider(): void {
        this.commandProviderRegistration?.dispose();
        this.commandProviderRegistration = null;
    }

    /**
     * 监听指定类型的事件（类型安全版本）
     * @param event 事件名称
     * @param listener 事件监听器
     */
    on<TEvents extends Record<string, any>>(
        event: keyof TEvents,
        listener: TEvents[keyof TEvents] extends void
            ? () => void
            : (payload: TEvents[keyof TEvents]) => void
    ): void;
    /**
     * 监听指定类型的事件（通用版本）
     * @param event 事件名称
     * @param listener 事件监听器
     */
    on(event: string, listener: (...args: any[]) => void): void;
    on(event: any, listener: any): void {
        this.eventEmitter.on(event as string, listener);
    }

    /**
     * 监听指定类型的事件（一次性，类型安全版本）
     * @param event 事件名称
     * @param listener 事件监听器
     */
    once<TEvents extends Record<string, any>>(
        event: keyof TEvents,
        listener: TEvents[keyof TEvents] extends void
            ? () => void
            : (payload: TEvents[keyof TEvents]) => void
    ): void;
    /**
     * 监听指定类型的事件（一次性，通用版本）
     * @param event 事件名称
     * @param listener 事件监听器
     */
    once(event: string, listener: (...args: any[]) => void): void;
    once(event: any, listener: any): void {
        this.eventEmitter.once(event as string, listener);
    }

    /**
     * 移除指定类型的事件监听器（类型安全版本）
     * @param event 事件名称
     * @param listener 事件监听器
     */
    off<TEvents extends Record<string, any>>(
        event: keyof TEvents,
        listener: TEvents[keyof TEvents] extends void
            ? () => void
            : (payload: TEvents[keyof TEvents]) => void
    ): void;
    off(event: string, listener: (...args: any[]) => void): void;
    off(event: any, listener: any): void {
        this.eventEmitter.off(event as string, listener);
    }

    /**
     * 发射指定类型的事件（类型安全版本）
     * @param event 事件名称
     * @param args 事件参数
     */
    emit<TEvents extends Record<string, any>>(
        event: keyof TEvents,
        ...args: TEvents[keyof TEvents] extends void ? [] : [TEvents[keyof TEvents]]
    ): void;
    /**
     * 触发事件（通用版本）
     * @param event 事件名称
     * @param args 事件参数
     */
    emit(event: string, ...args: any[]): void;
    emit(event: any, ...args: any[]): void {
        this.eventEmitter.emit(event, ...args);
    }

    /**
     * 清除事件监听器
     * @param event 事件名称，如果不提供则清除所有
     */
    clear(event?: string): void {
        if (event) {
            this.eventEmitter.removeAllListeners(event);
        } else {
            this.session?.abort();
            this.session = undefined;
            this.releaseChild();
            this.eventEmitter.removeAllListeners();
        }
    }
}

export const sceneWorker = new SceneWorker();
