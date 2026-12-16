import { spawn } from 'node:child_process';
import { existsSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { GlobalPaths } from '../../global';
import { engineDevDir, REQUIRED_ENGINE_VERSION } from '../../engine-root';
import { createDefaultEngineModuleSettings } from './module-config-defaults';
import { stampPath } from './compile-worker';

const { resolveCreatorInstall, creatorPaths } = require('../../../workflow/resolve-engine.js');

function creator(root: string) {
    const { executable, resources } = creatorPaths(resolveCreatorInstall(homedir()));
    if (!existsSync(executable)) {
        throw new Error(`未找到 Creator ${REQUIRED_ENGINE_VERSION} 可执行文件 ${executable}`);
    }
    const builtin = join(resources, 'resources', '3d', 'engine');
    return { executable, builtin: existsSync(builtin) && realpathSync(builtin) === root };
}

/** Use the same QuickCompiler and ccbuild as Creator for both decisions. */
function runWorker(executable: string, root: string, mode: '--check-editor' | '--check' | '--prepare-editor' | '--prepare' | '--force' | '--compile', features?: string[], migrate = false) {
    const check = mode.startsWith('--check');
    const settings = createDefaultEngineModuleSettings(root);
    const args = [join(__dirname, 'compile-worker.js'), root, engineDevDir(root), REQUIRED_ENGINE_VERSION, JSON.stringify(settings), mode];
    if (features) args.push(JSON.stringify(features));
    if (migrate) args.push('--migrate');
    return new Promise<string>((resolve, reject) => {
        const child = spawn(executable, ['--max-old-space-size=8192', ...args], {
            env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
            stdio: check || mode.startsWith('--prepare') ? ['ignore', 'pipe', 'inherit'] : 'inherit',
            windowsHide: true,
        });
        let result = '';
        child.stdout?.setEncoding('utf8').on('data', chunk => { result += chunk; });
        child.once('error', reject);
        child.once('close', (code, signal) => {
            if (code === 0) resolve(result);
            else reject(new Error(`Creator 引擎${check ? '检查' : '编译'}失败 (${signal ?? code})`));
        });
    });
}

export async function runEngineBuild(root: string, editorOnly: boolean, features: string[], prepare: boolean, migrate = false) {
    let install;
    try {
        install = creator(root);
    } catch (error) {
        return { state: 'unverified', reason: 'creator-unavailable', detail: (error as Error).message };
    }
    const { executable, builtin } = install;
    if (builtin) return { state: 'unverified', reason: 'builtin' };
    if (!prepare && !existsSync(stampPath(root))) return { state: 'unverified', reason: 'no-build-record' };
    const mode = prepare ? (editorOnly ? '--prepare-editor' : '--prepare') : (editorOnly ? '--check-editor' : '--check');
    return JSON.parse(await runWorker(executable, root, mode, features, migrate));
}

export async function startCompileEngineProcess(force = false): Promise<void> {
    const root = realpathSync(GlobalPaths.enginePath);
    const { executable, builtin } = creator(root);
    if (builtin) {
        throw new Error('不能在 Creator 安装目录内编译内置引擎，请配置自定义 3.8.8 引擎。');
    }
    console.log(`Creator ${REQUIRED_ENGINE_VERSION} 引擎编译目录 ${root}`);
    await runWorker(executable, root, force ? '--force' : '--compile');
}
