import { spawn } from 'node:child_process';
import { existsSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { GlobalPaths } from '../../global';
import { engineDevDir, REQUIRED_ENGINE_VERSION } from '../../engine-root';
import { createDefaultEngineModuleSettings } from './module-config-defaults';

const { resolveCreatorInstall, creatorPaths } = require('../../../workflow/resolve-engine.js');

/** Run Creator's own compiler in a separate process, without launching the editor UI. */
export async function startCompileEngineProcess(force = false): Promise<void> {
    const install = resolveCreatorInstall(homedir());
    const { executable, resources } = creatorPaths(install);
    if (!existsSync(executable)) {
        throw new Error(`未找到 Creator ${REQUIRED_ENGINE_VERSION} 可执行文件 ${executable}`);
    }
    const root = realpathSync(GlobalPaths.enginePath);
    const builtin = join(resources, 'resources', '3d', 'engine');
    if (existsSync(builtin) && realpathSync(builtin) === root) {
        throw new Error('不能在 Creator 安装目录内编译内置引擎，请配置自定义 3.8.8 引擎。');
    }
    const settings = createDefaultEngineModuleSettings(root);
    const args = [join(__dirname, 'compile-worker.js'), root, engineDevDir(root), REQUIRED_ENGINE_VERSION, JSON.stringify(settings)];
    if (force) args.push('--force');
    console.log(`Creator ${REQUIRED_ENGINE_VERSION} 引擎编译目录 ${root}`);
    await new Promise<void>((resolve, reject) => {
        const child = spawn(executable, ['--max-old-space-size=8192', ...args], {
            env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
            stdio: 'inherit',
            windowsHide: true,
        });
        child.once('error', reject);
        child.once('close', (code, signal) => {
            if (code === 0) resolve();
            else reject(new Error(`Creator 引擎编译失败 (${signal ?? code})`));
        });
    });
}
