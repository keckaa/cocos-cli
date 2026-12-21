const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { wrap } = require('node:module');
const { spawnSync } = require('node:child_process');
const yaml = require('js-yaml');

const source = fs.readFileSync(path.join(__dirname, 'postinstall.js'), 'utf8');

async function runPostinstall(env = {}, development = true) {
    const calls = [];
    let complete;
    const completed = new Promise(resolve => { complete = resolve; });
    const utils = {
        hasDevelopmentEnvironment: () => development,
        runCommand: async (command, args) => { calls.push({ command, args: Array.from(args) }); },
    };
    const requireMock = name => {
        if (name === './utils') return utils;
        if (name === './native-bindings') return {
            ensureNativeBindings: () => calls.push({ command: 'check', args: ['./workflow/native-bindings.js'] }),
        };
        throw new Error(`Unexpected dependency: ${name}`);
    };
    requireMock.resolve = require.resolve;
    const execute = vm.runInNewContext(wrap(source), {
        process: { env, stdin: {}, stdout: {} },
        console: { log: message => { if (message.includes('所有模块构建完成')) complete(); } },
        setTimeout: () => 1,
        clearTimeout() {},
    });
    const module = { exports: {} };
    execute(module.exports, requireMock, module, path.join(__dirname, 'postinstall.js'), __dirname);
    if (development) await completed;
    return calls;
}

function scripts(calls) {
    return calls.map(call => call.args.find(arg => arg.startsWith('./workflow/')));
}

const preparation = [
    './workflow/patches',
    './workflow/native-bindings.js',
    './workflow/build-cc-module.js',
    './workflow/generate-i18n-types.js',
];

test('closing the SystemJS TypeScript watch cancels a pending source update', () => {
    const ts = require('@cocos/typescript');
    const source = path.resolve(__dirname, '../src/global.ts');
    const host = ts.createWatchCompilerHost([source], {
        noEmit: true, noLib: true, noResolve: true, types: [],
    }, ts.sys, undefined, () => {}, () => {});

    // Deliver the change just before Rollup closes the program, without relying on OS timing.
    let change;
    host.watchFile = (file, callback) => {
        if (path.normalize(file) === source) change = () => callback(file, ts.FileWatcherEventKind.Changed);
        return { close() {} };
    };
    const pending = new Set();
    host.setTimeout = callback => { pending.add(callback); return callback; };
    host.clearTimeout = callback => pending.delete(callback);
    const program = ts.createWatchProgram(host);
    change();
    assert.equal(pending.size, 1);
    program.close();
    assert.equal(pending.size, 0);
});

test('normal local installation still builds the CLI and downloads tools', async () => {
    assert.deepEqual(scripts(await runPostinstall()), [
        ...preparation, './workflow/build-ts.js', './workflow/download-tools.js',
    ]);
});

test('only an explicit true defers the postinstall build', async () => {
    for (const value of ['false', '0', '']) {
        assert.ok(scripts(await runPostinstall({ COCOS_SKIP_POSTINSTALL_BUILD: value })).includes('./workflow/build-ts.js'));
    }
    assert.deepEqual(scripts(await runPostinstall({ COCOS_SKIP_POSTINSTALL_BUILD: 'true' })), [
        ...preparation, './workflow/download-tools.js',
    ]);
});

test('only the explicit MCP profile narrows Manager downloads, independently of build deferral', async () => {
    const env = { COCOS_SKIP_POSTINSTALL_BUILD: 'true' };
    assert.deepEqual((await runPostinstall(env)).at(-1).args, ['./workflow/download-tools.js']);
    for (const extra of [{}, { MINIMAL_DOWNLOAD_TOOLS: 'true' }]) {
        const calls = await runPostinstall({ ...env, ...extra, COCOS_CLI_TOOL_PROFILE: 'mcp' });
        assert.deepEqual(scripts(calls), [...preparation, './workflow/download-tools.js']);
        assert.deepEqual(calls.at(-1).args, ['./workflow/download-tools.js', '--mcp']);
    }
});

test('even FORCE_UPDATE never compiles the engine and still honors minimal downloads', async () => {
    const calls = await runPostinstall({
        COCOS_SKIP_POSTINSTALL_BUILD: 'true', FORCE_UPDATE: 'true', MINIMAL_DOWNLOAD_TOOLS: 'true',
    });
    assert.deepEqual(scripts(calls), [...preparation, './workflow/download-tools.js']);
    assert.deepEqual(calls.at(-1).args, ['./workflow/download-tools.js', '--minimal']);
});

test('non-development installations remain a no-op', async () => {
    assert.deepEqual(await runPostinstall({}, false), []);
    assert.deepEqual(await runPostinstall({ COCOS_SKIP_POSTINSTALL_BUILD: 'true' }, false), []);
});

test('installed native bindings load in Node without a display', () => {
    const { checkBinding } = require('./native-bindings');
    checkBinding('gl');
    checkBinding('sharp');
});

test('shared CI setup prepares dependencies and tools before exactly one explicit build', async () => {
    const action = yaml.load(fs.readFileSync(path.join(__dirname, '../.github/actions/setup-env/action.yml'), 'utf8'));
    const steps = action.runs.steps;
    const installs = steps.filter(step => step.run === 'npm ci');
    assert.equal(installs.length, 1);
    const install = installs[0];
    const calls = await runPostinstall(install.env);
    assert.deepEqual(scripts(calls), [...preparation, './workflow/download-tools.js']);
    const builds = steps.filter(step => step.run === 'npm run build');
    assert.equal(builds.length, 1);
    assert.ok(steps.indexOf(install) < steps.indexOf(builds[0]));
    assert.ok(!builds[0].env?.COCOS_SKIP_POSTINSTALL_BUILD);
});

test('daily builds use the runtime compiler and leave API snapshots to explicit DTS tasks', () => {
    const { scripts } = require('../package.json');
    assert.equal(scripts.build, 'npm run compile');
    assert.equal(scripts.postbuild, undefined);
    assert.doesNotMatch(scripts.compile, /generate:dts|jest/);
    assert.match(scripts.postcompile, /write-service-build/);
    assert.match(scripts['generate:dts'], /dts-snapshot -u/);
    assert.doesNotMatch(scripts['generate:dts:ci'], /-u\b/);
});

test('DTS publishing reuses the installation from shared setup', () => {
    const workflow = yaml.load(fs.readFileSync(path.join(__dirname, '../.github/workflows/publish-dts.yml'), 'utf8'));
    const steps = workflow.jobs.publish.steps;
    const setup = steps.findIndex(step => step.uses === './.github/actions/setup-env');
    assert.ok(setup >= 0);
    assert.ok(!steps.slice(setup + 1).some(step => step.run === 'npm ci' && !step['working-directory']));
    assert.ok(steps.slice(setup + 1).some(step => step.run === 'npm run generate:dts'));
});

test('CI restores downloads before installation and saves them before build or tests can modify them', () => {
    const action = yaml.load(fs.readFileSync(path.join(__dirname, '../.github/actions/setup-env/action.yml'), 'utf8'));
    const steps = action.runs.steps;
    const init = steps.findIndex(step => step.run === 'npm run init');
    const install = steps.findIndex(step => step.run === 'npm ci');
    const build = steps.findIndex(step => step.run === 'npm run build');
    assert.equal(steps[install].env.COCOS_STRICT_TOOL_DOWNLOADS, 'true');
    assert.equal(steps[install].if, undefined);
    assert.equal(steps[init].if, undefined);
    for (const id of ['npm-cache', 'tools-cache']) {
        const restore = steps.findIndex(step => step.id === id);
        const save = steps.findIndex(step => step.uses === 'actions/cache/save@v4' && step.with.key.includes(id));
        assert.ok(restore >= 0 && restore < init);
        assert.ok(save > install && save < build);
        assert.equal(steps[save].with.path, steps[restore].with.path);
        assert.equal(steps[save].if, `steps.${id}.outputs.cache-hit != 'true'`);
    }
    const toolsCache = steps.find(step => step.id === 'tools-cache');
    assert.equal(toolsCache.with['restore-keys'], undefined);
    for (const input of ['runner.os', 'runner.arch', 'MINIMAL_DOWNLOAD_TOOLS', 'workflow/download-tools.js']) {
        assert.ok(toolsCache.with.key.includes(input));
    }
});

function runFailedToolDownload(strict) {
    return spawnSync(process.execPath, ['-e', `
        const { ToolDownloader } = require('./workflow/download-tools');
        const downloader = new ToolDownloader();
        downloader.checkExtractTools = () => true;
        downloader.ensureDir = () => {};
        downloader.cleanupTempDir = () => {};
        downloader.processTool = async () => ({ success: false, error: 'download failed' });
        downloader.run().catch(error => { console.error(error.message); process.exitCode = 1; });
    `], {
        cwd: path.join(__dirname, '..'), encoding: 'utf8',
        env: { ...process.env, COCOS_STRICT_TOOL_DOWNLOADS: strict },
    });
}

test('failed tool downloads fail strict CI preparation so it cannot save an incomplete cache', () => {
    const result = runFailedToolDownload('true');
    assert.equal(result.status, 1, result.stderr);
    assert.match(result.stderr, /工具下载失败/);
});

test('tool download failures retain the default local behavior', () => {
    const result = runFailedToolDownload('false');
    assert.equal(result.status, 0, result.stderr);
});
