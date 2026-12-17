import { serverService, type PortMode } from './server';
import { IMiddlewareContribution } from './interfaces';

/**
 * 启动服务器
 */
export async function startServer(port?: number, host?: string, mode: PortMode = 'preferred'): Promise<void> {
    try {
        await serverService.start(port, host, mode);
    } catch (error) {
        if (mode === 'fixed') throw error;
        console.error(error);
    }
}

/**
 * 停止服务器
 */
export async function stopServer(): Promise<void> {
    try {
        await serverService.stop();
    } catch (error) {
        console.error(error);
    }
}

/**
 * 获取当前服务器的地址
 */
export function getServerUrl(): string {
    return serverService.url;
}

export function register(name: string, module: IMiddlewareContribution) {
    serverService.register(name, module);
}
