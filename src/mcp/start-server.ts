import { CocosAPI } from '../api';
import { register } from '../server';
import { McpMiddleware } from './mcp.middleware';
import { serverService } from '../server/server';
import assetHandlerManager from '../core/assets/manager/asset-handler';
import chalk from 'chalk';
import { configureExternalSnapshotService } from './external-snapshot';
import { engineSourceDigest } from './environment-identity';
import assetDBManager from '../core/assets/manager/asset-db';

export async function startServer(folder: string, port?: number) {
    const { GlobalPaths } = await import('../global');
    // Freeze source identity before Launcher can load engine modules. Verify
    // again after startup rather than assigning later disk bytes to that code.
    const startingEngineDigest = engineSourceDigest(GlobalPaths.enginePath);
    const cocosAPI = await CocosAPI.create();
    await cocosAPI.startup(folder, port);
    const { Engine } = await import('../core/engine');
    const engine = Engine.getInfo();
    if (engineSourceDigest(engine.typescript.path) !== startingEngineDigest) throw new Error('Engine inputs changed while the MCP service was starting');
    configureExternalSnapshotService({ projectRoot: folder, engineRoot: engine.typescript.path,
        engineVersion: engine.version, engineDigest: startingEngineDigest, importDefaults: assetHandlerManager.importDefaults,
        getCurrentImportDefaults: () => assetHandlerManager.importDefaults, isMutationBusy: () => assetDBManager.hasPendingManagedTasks() });
    const middleware = new McpMiddleware(assetHandlerManager.importDefaults);
    register('mcp', middleware.getMiddlewareContribution());
    const mcpUrl = `${serverService.url}/mcp`;
    console.log(chalk.green('✓ MCP Server started successfully!'));
    console.log(`${chalk.blueBright(`Server is running on: `)}${chalk.underline.cyan(`${mcpUrl}`)}`);
    console.log(chalk.yellow('Press Ctrl+C to stop the server'));
}
