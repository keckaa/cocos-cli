const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { spawnSync } = require('node:child_process');

test('npm allows install scripts for the locked native bindings and macOS ffprobe binaries', () => {
    const { allowScripts } = require('../package.json');
    const { packages } = require('../package-lock.json');
    for (const name of ['gl', 'sharp', '@ffprobe-installer/darwin-arm64', '@ffprobe-installer/darwin-x64']) {
        const key = name + '@' + packages['node_modules/' + name].version;
        assert.equal(allowScripts[key], true, key);
    }
});

// Exercise the real child probes and npm invocation without touching installed packages.
function fixture(t) {
    const root = fs.mkdtempSync(join(tmpdir(), '原生 模块 & '));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    for (const file of ['native-bindings.js', 'utils.js']) fs.copyFileSync(join(__dirname, file), join(root, file));
    const write = (file, text) => fs.writeFileSync(join(root, file), text);
    const exists = file => fs.existsSync(join(root, file));
    for (const name of ['gl', 'sharp']) {
        fs.mkdirSync(join(root, 'node_modules', name, 'lib'), { recursive: true });
        write(`node_modules/${name}/index.js`, `
            const fs = require('fs');
            const name = '${name}';
            fs.appendFileSync('loads', name + ' ');
            if (fs.existsSync(name + '.js')) require('../../' + name + '.js');
            module.exports = () => { throw Error('must not create a graphics context'); };
            module.exports.versions = { vips: '8.14.5' };
        `);
    }
    write('node_modules/sharp/lib/libvips.js', `
        exports.removeVendoredLibvips = () => require('fs').writeFileSync('cleaned', 'sharp');
    `);
    write('npm-cli.js', `
        const fs = require('fs');
        const args = process.argv.slice(2);
        fs.appendFileSync('calls', args.join(' ') + '\\n');
        if (process.env.FAIL) process.exit(7);
        if (!process.env.NOOP) for (const name of args.slice(1, -1)) fs.unlinkSync(name + '.js');
    `);
    const run = (extra = {}) => {
        const env = { ...process.env };
        for (const key of Object.keys(env)) {
            if (/^(npm_config_(target|arch|runtime|platform)|COCOS_CLI_(GL|SHARP)_NODE)$/i.test(key)) delete env[key];
        }
        return spawnSync(process.execPath, ['-e', "require('./native-bindings').ensureNativeBindings()"], {
            cwd: root, encoding: 'utf8', env: { ...env, npm_execpath: join(root, 'npm-cli.js'), ...extra },
        });
    };
    const read = file => exists(file) ? fs.readFileSync(join(root, file), 'utf8').trim() : '';
    return { run, write, read };
}

const wrongAbi = "throw Object.assign(Error('ABI mismatch'), {code:'ERR_DLOPEN_FAILED'})";
const missingGl = "throw Object.assign(Error('binding missing'), {tries:['webgl.node']})";
const missingSharp = 'throw Error(\'Something went wrong installing the "sharp" module\\nCannot find module sharp.node\')';

test('a healthy install never rebuilds, only the incompatible module is rebuilt and reloaded', t => {
    const { run, read, write } = fixture(t);
    assert.equal(run().status, 0);
    assert.equal(read('calls'), '');
    write('gl.js', wrongAbi);
    const result = run();
    assert.equal(result.status, 0, result.stderr);
    assert.equal(read('loads'), 'gl sharp gl sharp gl');
    assert.equal(read('calls'), 'rebuild gl --foreground-scripts');
    assert.equal(read('cleaned'), '');
});

test('interrupted installations repair both modules in one pass and verify each', t => {
    const { run, read, write } = fixture(t);
    write('gl.js', missingGl);
    write('sharp.js', missingSharp);
    const result = run();
    assert.equal(result.status, 0, result.stderr);
    assert.equal(read('cleaned'), 'sharp');
    assert.equal(read('calls'), 'rebuild gl sharp --foreground-scripts');
    assert.equal(read('loads'), 'gl sharp gl sharp');
});

test('a failed rebuild or an unusable result fails installation without a retry loop', t => {
    const { run, read, write } = fixture(t);
    write('sharp.js', missingSharp);
    const failed = run({ FAIL: '1' });
    assert.notEqual(failed.status, 0);
    assert.match(failed.stderr, /code 7/);
    const incomplete = run({ NOOP: '1' });
    assert.notEqual(incomplete.status, 0);
    assert.match(incomplete.stderr, /sharp 修复后仍无法加载/);
    assert.equal(read('calls').split('\n').length, 2);
});

test('ordinary JS failures do not trigger rebuilds or native cache cleanup', t => {
    const { run, read, write } = fixture(t);
    write('sharp.js', "require('./missing-dependency')");
    const result = run();
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /missing-dependency/);
    assert.equal(read('calls'), '');
    assert.equal(read('cleaned'), '');
});

test('matching Node targets with and without the version prefix still check both modules', t => {
    const { run, read } = fixture(t);
    for (const target of [process.versions.node, process.version]) {
        assert.equal(run({ npm_config_target: target, npm_config_runtime: 'node',
            npm_config_platform: process.platform, npm_config_arch: process.arch }).status, 0);
    }
    assert.equal(read('loads'), 'gl sharp gl sharp');
});

test('cross-builds and host-injected bindings are left to the host', t => {
    const { run, read, write } = fixture(t);
    write('sharp.js', missingSharp);
    assert.equal(run({ npm_config_runtime: 'electron' }).status, 0);
    assert.equal(run({ npm_config_arch: 'other' }).status, 0);
    assert.equal(run({ npm_config_platform: 'other' }).status, 0);
    assert.equal(run({ npm_config_target: '12.0.0' }).status, 0);
    assert.equal(run({ COCOS_CLI_SHARP_NODE: 'host.node' }).status, 0);
    assert.equal(read('loads'), 'gl');
    assert.equal(read('calls'), '');
    assert.equal(read('cleaned'), '');
});
