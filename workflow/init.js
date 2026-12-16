const utils = require('./utils');
const fs = require('node:fs');
const path = require('node:path');
const UpdateRepo = require('./update-repo');

// Manager retries must not run update-repo --force against an existing checkout.
async function ensureDependencies(updater = new UpdateRepo()) {
    const repos = updater.readRepoConfig();
    for (const [key, config] of Object.entries(repos)) {
        if (!await updater.cloneRepository(key, config, { missingOnly: true })) {
            throw new Error(`无法下载构建依赖: ${key}`);
        }
    }
    const root = repos.engine.dist;
    const hasFile = file => {
        const stat = fs.statSync(file, { throwIfNoEntry: false });
        return stat?.isFile() && stat.size > 0;
    };
    if (!hasFile(path.join(repos.external.dist, 'CMakeLists.txt'))) {
        throw new Error(`构建依赖缺少 CMakeLists.txt，请检查 ${repos.external.dist}`);
    }
    const exportsDir = path.join(root, 'editor/exports');
    if (!fs.existsSync(exportsDir) || !fs.readdirSync(exportsDir).length) {
        throw new Error(`构建引擎缺少 editor/exports，请检查 ${root}`);
    }
    // build-cc-module consumes both declarations. The pack tool is the last
    // step of the build engine's postinstall.
    const outputs = ['bin/.declarations/cc.d.ts', 'bin/.declarations/cc.editor.d.ts',
        'scripts/native-pack-tool/dist/index.js'];
    const missing = () => outputs.find(file => !hasFile(path.join(root, file)));
    if (missing()) {
        await utils.runCommand('npm run install:engine');
        const file = missing();
        if (file) throw new Error(`构建依赖安装后仍缺少 ${path.join(root, file)}`);
    }
}

async function main() {
    if (process.argv.includes('--ensure')) return ensureDependencies();
    await utils.runCommand('node', ['./workflow/update-repo.js', '--force']);
    await utils.runCommand('npm run install:engine');
}

if (require.main === module) {
    main().catch(error => {
        console.error(error.message);
        process.exitCode = 1;
    });
}

module.exports = { ensureDependencies };
