import { CocosAPI } from '../api';
import { register } from '../server';
import { McpMiddleware } from './mcp.middleware';
import { serverService } from '../server/server';
import assetHandlerManager from '../core/assets/manager/asset-handler';
import chalk from 'chalk';
import { configureExternalSnapshotService } from './external-snapshot';
import { editorFilesDigest, editorRuntimeDigest } from '../core/engine/runtime-identity';
import { engineSourceDigest } from './environment-identity';
import assetDBManager from '../core/assets/manager/asset-db';

export async function startServer(folder: string, port?: number) {
    const started = performance.now();
    const { GlobalPaths } = await import('../global');
    // Freeze source identity before Launcher can load engine modules. Verify
    // again after startup rather than assigning later disk bytes to that code.
    const startingEngineDigest = engineSourceDigest(GlobalPaths.enginePath);
    const startingFiles = editorFilesDigest(GlobalPaths.enginePath);
    const cocosAPI = await CocosAPI.create();
    const prepared = performance.now();
    const sceneReady = await cocosAPI.startupMcpServer(folder, port);
    const launched = performance.now();
    const { Engine } = await import('../core/engine');
    const engine = Engine.getInfo();
    if (engineSourceDigest(engine.typescript.path) !== startingEngineDigest || editorFilesDigest(engine.typescript.path) !== startingFiles) {
        throw new Error('Engine inputs or runtime changed while the MCP service was starting');
    }
    const { projectEditorRuntime } = await import('../core/engine/engine-check');
    configureExternalSnapshotService({ projectRoot: folder, engineRoot: engine.typescript.path,
        engineRuntimeDigest: editorRuntimeDigest(startingFiles, Engine.getLoadedImportMap()),
        getCurrentEngineRuntime: () => projectEditorRuntime(engine.typescript.path, folder),
        engineVersion: engine.version, engineDigest: startingEngineDigest, importDefaults: assetHandlerManager.importDefaults,
        getCurrentImportDefaults: () => assetHandlerManager.importDefaults, isMutationBusy: () => assetDBManager.hasPendingManagedTasks() });
    const { sceneWorker } = await import('../core/scene/main-process/scene-worker');
    const middleware = new McpMiddleware(assetHandlerManager.importDefaults, sceneWorker);
    register('mcp', middleware.getMiddlewareContribution());
    const registered = performance.now();
    console.debug(`[MCP] startServer prepareMs=${Math.round(prepared - started)} launchMs=${Math.round(launched - prepared)} `
        + `registerMs=${Math.round(registered - launched)} totalMs=${Math.round(registered - started)}`);
    const mcpUrl = `${serverService.url}/mcp`;
    // Existing clients use this marker for the MCP transport, including asset-only workflows.
    if (sceneReady && sceneWorker.status === 'ready') {
        console.log(chalk.green('✓ MCP Server started successfully!'));
    } else {
        console.warn(chalk.yellow('MCP Server started successfully! 资源服务可用，场景功能暂不可用，请检查场景进程日志。'));
    }
    console.log(`${chalk.blueBright(`Server is running on: `)}${chalk.underline.cyan(`${mcpUrl}`)}`);
    console.log(chalk.yellow('Press Ctrl+C to stop the server'));
}
