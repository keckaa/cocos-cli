import chalk from 'chalk';
import { BaseCommand, CommandUtils } from './base';

/**
 * MCP Server 命令类
 */
export class McpServerCommand extends BaseCommand {
    register(): void {
        this.program
            .command('start-mcp-server')
            .description('Start MCP (Model Context Protocol) server for Cocos project')
            .requiredOption('-j, --project <path>', 'Path to the Cocos project (required)')
            .option('-p, --port <number>', 'Port number for the MCP server', '9527')
            .action(async (options: any) => {
                try {
                    const resolvedPath = this.validateProjectPath(options.project);
                    const port = Number(options.port);

                    // 验证端口号
                    if (!/^\d+$/.test(options.port) || port < 1 || port > 65535) {
                        console.error(chalk.red('Error: Invalid port number. Port must be between 1 and 65535.'));
                        process.exit(1);
                    }

                    CommandUtils.showMcpServerInfo(resolvedPath, port);
                    // 启动 MCP 服务器
                    const importStarted = performance.now();
                    const { startServer } = await import('../mcp/start-server');
                    const importMs = Math.round(performance.now() - importStarted);
                    await startServer(resolvedPath, port);
                    console.debug(`[MCP] CLI importMs=${importMs} processMs=${Math.round(process.uptime() * 1000)}`);

                    // 保持进程运行
                    process.stdin.resume();
                } catch (error) {
                    console.error(chalk.red('Failed to start MCP server'));
                    console.error(error);
                    process.exit(1);
                }
            });
    }
}
