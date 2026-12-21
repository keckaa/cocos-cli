const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { execFileSync } = require('node:child_process');
const { ToolDownloader } = require('./download-tools');

function fixture(t, args = []) {
    const root = fs.mkdtempSync(join(tmpdir(), "下载 ' & 空格-"));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    const downloader = new ToolDownloader(args);
    const toolsDir = join(root, 'tools');
    const tempDir = join(root, 'temp');
    const manifestPath = join(toolsDir, 'manifest.json');
    Object.assign(downloader, { projectRoot: root, toolsDir, tempDir, manifestPath });
    fs.mkdirSync(toolsDir);
    fs.mkdirSync(tempDir);
    const tool = { dist: 'demo', url: 'https://example.invalid/demo.zip', entries: ['tool.exe', 'lib/data'] };
    const target = join(toolsDir, tool.dist);
    const run = () => downloader.processTool(tool, 0, 1);
    const fill = (dir, value) => {
        fs.mkdirSync(join(dir, 'lib'), { recursive: true });
        for (const file of tool.entries) fs.writeFileSync(join(dir, file), value);
    };
    return { root, downloader, tool, run, target, fill, toolsDir, tempDir };
}

test('MCP adds import and signing tools to the CI set without pruning full installations', async t => {
    for (const platform of ['win32', 'darwin']) {
        const selected = async (...args) => {
            const { downloader, toolsDir } = fixture(t, args);
            downloader.platform = platform;
            downloader.checkExtractTools = () => true;
            const retained = 'quickgame-toolkit';
            fs.mkdirSync(join(toolsDir, retained));
            fs.writeFileSync(downloader.manifestPath, JSON.stringify({ [retained]: { url: 'previous' } }));
            const names = [];
            downloader.processTool = async tool => {
                names.push(tool.dist);
                downloader.recordTool(tool);
                return { success: true };
            };
            await downloader.downloadTools();
            if (args.includes('--mcp')) {
                assert.ok(fs.existsSync(join(toolsDir, retained)));
                assert.equal(downloader.loadManifestLocalFile()[retained].url, 'previous');
            }
            return names.sort();
        };
        const base = [`PVRTexTool_${platform}`, `mali_${platform}`, `libwebp_${platform}`,
            'astc-encoder', 'lightmap-tools', 'LightFX', 'cmft', 'cmake'];
        const mcp = [...base, 'keystore'];
        if (platform === 'win32') mcp.push('unzip.exe');
        const extra = platform === 'win32' ? ['openSSLWin64', 'Python27-win32'] : ['process-info'];
        assert.deepEqual(await selected('--minimal'), base.sort());
        assert.deepEqual(await selected('--mcp'), mcp.sort());
        assert.deepEqual(await selected(), [...mcp, ...extra, 'xiaomi-pack-tools', 'quickgame-toolkit', 'huawei-rpk-tools'].sort());
    }
});

test('missing and empty entries retry, complete legacy tools are adopted without downloading', async t => {
    const { downloader, run, target, fill, tool } = fixture(t);
    const download = t.mock.method(downloader, 'downloadFile', async () => {});
    let interrupted = true;
    downloader.extractFile = (_, dir) => {
        fill(dir, 'new');
        if (interrupted) throw Error('interrupted');
    };
    fill(target, 'old');
    fs.unlinkSync(join(target, 'lib/data'));
    assert.equal((await run()).success, false);
    assert.equal(downloader.manifest.demo, undefined);
    assert.equal(fs.readFileSync(join(target, 'tool.exe'), 'utf8'), 'old');
    interrupted = false;
    assert.deepEqual(await run(), { success: true, skipped: false });
    assert.equal(downloader.manifest.demo.url, tool.url);
    fs.truncateSync(join(target, 'tool.exe'));
    assert.equal((await run()).skipped, false);
    downloader.manifest = {};
    assert.equal((await run()).skipped, true);
    assert.equal(downloader.manifest.demo.url, tool.url);
    assert.equal(download.mock.callCount(), 3);
});

test('a failed replacement retains the previous tool and URL, including an interrupted swap', async t => {
    const { downloader, tool, run, target, toolsDir, fill } = fixture(t);
    fill(join(toolsDir, '.demo.previous'), 'old');
    fill(join(toolsDir, '.demo.installing'), 'partial');
    downloader.recordTool({ ...tool, url: 'previous' });
    downloader.downloadFile = async () => {};
    downloader.extractFile = (_, dir) => fill(dir, '');
    assert.match((await run()).error, /缺少有效文件/);
    assert.equal(fs.readFileSync(join(target, 'tool.exe'), 'utf8'), 'old');
    downloader.extractFile = (_, dir) => fill(dir, 'new');
    const rename = fs.renameSync;
    const failure = t.mock.method(fs, 'renameSync', (from, to) => {
        if (from.endsWith('.installing')) throw Error('busy');
        rename(from, to);
    });
    assert.match((await run()).error, /busy/);
    failure.mock.restore();
    assert.equal(fs.readFileSync(join(target, 'tool.exe'), 'utf8'), 'old');
    assert.equal(downloader.manifest.demo.url, 'previous');
    assert.equal((await run()).success, true);
    assert.equal(fs.readFileSync(join(target, 'tool.exe'), 'utf8'), 'new');
    assert.deepEqual(fs.readdirSync(toolsDir), ['demo']);
});

test('real ZIP extraction supports spaces, quotes and Chinese paths', async t => {
    const { root, downloader, run, target, fill } = fixture(t);
    const source = join(root, 'source');
    fill(source, 'valid');
    downloader.downloadFile = async (_, file) => {
        if (process.platform === 'win32') {
            execFileSync('powershell.exe', ['-NoProfile', '-Command',
                'Compress-Archive -Path tool.exe,lib -DestinationPath $env:ZIP_FILE -ErrorAction Stop'],
            { cwd: source, env: { ...process.env, ZIP_FILE: file } });
        } else {
            execFileSync('zip', ['-qr', file, 'tool.exe', 'lib'], { cwd: source });
        }
    };
    assert.deepEqual(await run(), { success: true, skipped: false });
    assert.equal(fs.readFileSync(join(target, 'lib/data'), 'utf8'), 'valid');
});

test('a truncated HTTP response fails and does not leave a reusable partial file', async t => {
    const { downloader, tempDir } = fixture(t);
    const server = http.createServer((_, res) => {
        res.writeHead(200, { 'Content-Length': '100', Connection: 'close' });
        res.end('partial');
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    t.after(() => server.close());
    const file = join(tempDir, 'test.exe');
    await assert.rejects(downloader.downloadFile(`http://127.0.0.1:${server.address().port}/test.exe`, file, 1));
    assert.equal(fs.existsSync(file), false);
});

test('manual download and postinstall share the same lock and only publish verified entries', async t => {
    const { downloader, toolsDir } = fixture(t);
    downloader.checkExtractTools = () => true;
    downloader.platform = 'test'; // Only the common tools, with no platform subprocesses.
    downloader.downloadFile = async () => {};
    downloader.extractFile = (_, dir) => {
        fs.writeFileSync(join(dir, 'debug.keystore'), 'fixture');
    };
    const previous = process.env.COCOS_STRICT_TOOL_DOWNLOADS;
    process.env.COCOS_STRICT_TOOL_DOWNLOADS = 'true';
    t.after(() => {
        if (previous === undefined) delete process.env.COCOS_STRICT_TOOL_DOWNLOADS;
        else process.env.COCOS_STRICT_TOOL_DOWNLOADS = previous;
    });
    const processTool = downloader.processTool.bind(downloader);
    downloader.processTool = async (...args) => {
        if (args[1] === 0) await assert.rejects(downloader.run(), { code: 'ELOCKED' });
        return processTool(...args);
    };
    await assert.rejects(downloader.run(), /2 个工具下载失败/);
    assert.deepEqual(Object.keys(downloader.loadManifestLocalFile()), ['keystore']);
    assert.deepEqual(fs.readdirSync(toolsDir).sort(), ['keystore', 'manifest.json']);
});
