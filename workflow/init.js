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
    if (!fs.existsSync(path.join(root, 'editor/exports'))) {
        throw new Error(`构建引擎缺少 editor/exports，请检查 ${root}`);
    }
    // build-cc-module consumes both declarations. The pack tool is the last
    // step of the build engine's postinstall.
    const outputs = ['bin/.declarations/cc.d.ts', 'bin/.declarations/cc.editor.d.ts',
        'scripts/native-pack-tool/dist/index.js'];
    if (outputs.some(file => !fs.statSync(path.join(root, file), { throwIfNoEntry: false })?.size)) {
        await utils.runCommand('npm run install:engine');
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
