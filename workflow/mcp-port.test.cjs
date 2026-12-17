'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const net = require('node:net');
require('tsx/cjs');
const { startServer } = require('../src/server/index.ts');
const { serverService } = require('../src/server/server.ts');

test('MCP binds only its configured port while preview can use a different port', async (t) => {
    const logs = t.mock.method(console, 'log', () => {});
    const errors = t.mock.method(console, 'error', () => {});
    const busy = net.createServer().listen(0);
    await once(busy, 'listening');
    const { port } = busy.address();
    t.after(async () => {
        if (busy.listening) busy.close();
        if (serverService.url.startsWith('http')) await serverService.stop();
    });

    await assert.rejects(startServer(port, undefined, 'fixed'), { code: 'EADDRINUSE' });
    assert.ok(busy.listening);
    assert.equal(errors.mock.callCount(), 1);
    assert.match(errors.mock.calls[0].arguments[0], new RegExp(String(port)));
    assert.ok(!logs.mock.calls.some(({ arguments: [line] }) => line.includes('服务器已启动')));
    assert.equal(serverService.url.startsWith('http'), false);

    await startServer(port);
    assert.ok(serverService.url.startsWith('http'));
    assert.notEqual(serverService.port, port);
    await serverService.stop();

    busy.close();
    await once(busy, 'close');
    await startServer(port, undefined, 'fixed');
    assert.equal(serverService.url, 'http://localhost:' + port);
});

test('fixed ports cannot request an OS-assigned port', async (t) => {
    t.mock.method(console, 'log', () => {});
    await assert.rejects(startServer(0, undefined, 'fixed'), RangeError);
});

test('the MCP command rejects a partially numeric port before opening the project', () => {
    const { spawnSync } = require('node:child_process');
    const result = spawnSync(process.execPath, ['-r', 'tsx/cjs', '-e', `
        const { Command } = require('commander');
        const { McpServerCommand } = require('./src/commands/mcp-server.ts');
        const program = new Command();
        new McpServerCommand(program).register();
        program.parseAsync(['start-mcp-server', '--project', '.', '--port', '9527bad'], { from: 'user' });
    `], { cwd: require('node:path').resolve(__dirname, '..'), encoding: 'utf8' });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /Invalid port number/);
});
