const utils = require('./utils');

if (!utils.hasDevelopmentEnvironment()) return;

// 安装阶段尚未选择项目引擎。只准备 CLI 自身，编译引擎由 compiler:engine 显式触发。
async function prepareCli() {
    // SystemJS uses a short-lived TypeScript watch. Keep this fix separate from native rebuild patches.
    await utils.runCommand(process.execPath, [
        require.resolve('patch-package'), '--patch-dir', './workflow/patches', '--error-on-fail',
    ], { shell: false });
    await require('./native-bindings').ensureNativeBindings();
    await utils.runCommand('node', ['./workflow/build-cc-module.js']);
    await utils.runCommand('node', ['./workflow/generate-i18n-types.js']);
    if (process.env.COCOS_SKIP_POSTINSTALL_BUILD !== 'true') {
        await utils.runCommand('node', ['./workflow/build-ts.js']);
    }
    const args = ['./workflow/download-tools.js'];
    if (process.env.COCOS_CLI_TOOL_PROFILE === 'mcp') args.push('--mcp');
    else if (process.env.MINIMAL_DOWNLOAD_TOOLS) args.push('--minimal');
    await utils.runCommand('node', args);
}

prepareCli().then(() => {
    console.log('\n🎉所有模块构建完成！\n');
});
