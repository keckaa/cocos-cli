'use strict';

const { spawnSync } = require('node:child_process');
const { runCommand } = require('./utils');

const modules = ['gl', 'sharp'];
const BINDING_FAILURE = 2;

// Loading the bindings checks the ABI and shared libraries without creating a GPU context.
function checkBinding(name) {
    const binding = require(name);
    if (typeof binding !== 'function' || (name === 'sharp' && !binding.versions?.vips)) {
        throw new Error(`${name} 接口异常，请检查依赖版本`);
    }
}

function probe(name) {
    // A separate process releases DLLs on Windows and avoids the Node module cache.
    const result = spawnSync(process.execPath, [__filename, name], { encoding: 'utf8' });
    if (result.error) throw result.error;
    if (result.status === 0) return true;
    console.error(`[cocos-cli] ${name} 加载失败 (Node ${process.version}, ${process.platform}-${process.arch}, ABI ${process.versions.modules})\n${result.stderr.trim()}`);
    if (result.status !== BINDING_FAILURE) throw new Error(`${name} 检查异常，未自动重建 (${result.signal || result.status})`);
    return false;
}

async function ensureNativeBindings() {
    const env = process.env;
    // Electron releases and explicit cross-builds own their target bindings.
    if (process.versions.electron || (env.npm_config_runtime && env.npm_config_runtime !== 'node') ||
        (env.npm_config_arch && env.npm_config_arch !== process.arch) ||
        (env.npm_config_platform && env.npm_config_platform !== process.platform) ||
        (env.npm_config_target && env.npm_config_target.replace(/^v/, '') !== process.versions.node)) return;

    const broken = modules.filter(name => !env[`COCOS_CLI_${name.toUpperCase()}_NODE`] && !probe(name));
    if (!broken.length) return;
    const npm = env.npm_execpath;
    if (!npm || !/npm-cli\.js$/i.test(npm)) throw new Error('请使用 npm install 修复原生依赖');
    if (broken.includes('sharp')) {
        // sharp 0.32.6 treats even an empty vendor directory as a complete libvips install.
        // Use its own platform-specific cleanup, keeping other architectures and npm caches.
        require('sharp/lib/libvips').removeVendoredLibvips();
    }
    console.log(`[cocos-cli] 正在修复原生依赖: ${broken.join(', ')}`);
    await runCommand(process.execPath, [npm, 'rebuild', ...broken, '--foreground-scripts'], { shell: false });
    for (const name of broken) {
        if (!probe(name)) throw new Error(`${name} 修复后仍无法加载，请检查上方安装日志`);
    }
    console.log(`[cocos-cli] 原生依赖已修复: ${broken.join(', ')}`);
}

if (require.main === module) {
    const name = process.argv[2];
    if (!modules.includes(name)) throw new Error('未知原生依赖');
    try {
        checkBinding(name);
    } catch (error) {
        // bindings exposes the tried paths. sharp wraps its native loader error.
        const native = error.code === 'ERR_DLOPEN_FAILED' ||
            (name === 'gl' && Array.isArray(error.tries)) ||
            (name === 'sharp' && error.message.includes('Something went wrong installing the "sharp" module'));
        console.error(error.message.split('\nPossible solutions:')[0].trim());
        process.exitCode = native ? BINDING_FAILURE : 1;
    }
}

module.exports = { checkBinding, ensureNativeBindings };
