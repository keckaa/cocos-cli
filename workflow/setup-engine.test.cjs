const { test } = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const { tmpdir } = require('node:os');
const { join, relative } = require('node:path');
const { repository } = require('./engine-migration');
const { creatorPaths, creatorSelection, engineProfile } = require('./resolve-engine');
const { setupEngine } = require('./setup-engine');

function fixture(t) {
    const parent = fs.mkdtempSync(join(tmpdir(), 'CLI 安装 & '));
    t.after(() => fs.rmSync(parent, { recursive: true, force: true }));
    const home = join(parent, 'user');
    const workspace = join(parent, 'cocos-cli');
    const upstream = join(parent, 'source');
    const dest = join(parent, '团队 引擎');
    const editor = join(home, '.Cocos/profiles/editor.json');
    const profile = engineProfile(home);
    const config = join(workspace, 'config.local.json');
    const write = (file, value) => {
        fs.mkdirSync(join(file, '..'), { recursive: true });
        fs.writeFileSync(file, typeof value === 'string' ? value : JSON.stringify(value));
    };
    const read = file => JSON.parse(fs.readFileSync(file, 'utf8'));
    const install = { version: '3.8.8', unzipDist: join(parent, 'Creator'), state: 'success', progress: 'finish' };
    write(editor, { editor: { Creator3D: [install] } });
    const { executable, resources } = creatorPaths(install.unzipDist);
    write(executable, 'creator');
    write(join(resources, 'app.asar'), 'app');
    const git = (cwd, ...args) => execFileSync('git', ['-C', cwd, '-c', 'user.name=Test',
        '-c', 'user.email=test@example.org', '-c', 'commit.gpgSign=false', ...args], { stdio: 'pipe' });
    git(parent, 'init', '-q', '-b', 'main', upstream);
    write(join(upstream, 'package.json'), { version: '3.8.8' });
    for (const file of ['native/CMakeLists.txt', 'native/external/CMakeLists.txt',
        'platforms/nodejs/builtin/index.js', 'platforms/nodejs/engine/index.js']) write(join(upstream, file), 'ok');
    git(upstream, 'add', '.');
    git(upstream, 'commit', '-qm', 'initial');
    const env = { GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'url.' + upstream.replaceAll('\\', '/') + '.insteadOf',
        GIT_CONFIG_VALUE_0: repository };
    for (const [key, value] of Object.entries(env)) {
        const original = process.env[key];
        process.env[key] = value;
        t.after(() => { if (original === undefined) delete process.env[key]; else process.env[key] = original; });
    }
    const run = options => setupEngine(home, workspace, { directory: dest, prepareEngine: async () => {}, ...options });
    return { run, git, home, workspace, upstream, dest, config, profile, install, editor, read, write };
}

test('仅在缺少 Creator 安装记录时提示 Dashboard，不把解析错误或重复记录当作未安装', async t => {
    const { run, editor, install, write, profile, config, dest } = fixture(t);
    fs.unlinkSync(editor);
    const check = () => run({ checkOnly: true });
    const hint = /Dashboard.*Creator 3\.8\.8.*重试/;
    await assert.rejects(check(), hint);
    for (const data of [{}, { editor: { Creator3D: [{ ...install, version: '3.8.7' }] } }]) {
        write(editor, data);
        await assert.rejects(check(), hint);
    }
    write(editor, '{');
    await assert.rejects(check(), /^ResolveEngineError: 无法解析/);
    write(editor, { editor: { Creator3D: [install, install] } });
    await assert.rejects(check(), error => error.message.includes('有多条') && !hint.test(error.message));
    for (const file of [profile, config, dest]) assert.ok(!fs.existsSync(file));
});

test('首次安装复用克隆流程，预检无写入，准备成功后才切换引擎，重复运行不重写配置', async t => {
    const { run, home, dest, config, profile, read, write } = fixture(t);
    const fetched = await run({ checkOnly: true });
    assert.equal(fetched.clone, true);
    for (const file of [dest, config, profile]) assert.ok(!fs.existsSync(file));
    await assert.rejects(run({ fetched, prepareEngine: async () => { throw Error('compile failed'); } }), /compile failed/);
    assert.ok(fs.existsSync(join(dest, '.git')));
    assert.ok(!fs.existsSync(profile) && !fs.existsSync(config));
    write(config, { project: 'keep' });
    const root = await run();
    assert.deepEqual(read(config), { engine: root.replaceAll('\\', '/'), project: 'keep' });
    assert.deepEqual(read(profile), { engine: { 388: {
        javascript: { builtin: false, custom: read(config).engine }, native: { builtin: false },
    } } });
    assert.equal(creatorSelection(home, root).matches, true);
    const before = [config, profile].map(file => fs.statSync(file).mtimeMs);
    const plan = await run({ checkOnly: true });
    assert.equal(plan.pending, false);
    assert.equal(await run({ fetched: plan }), root);
    assert.deepEqual([config, profile].map(file => fs.statSync(file).mtimeMs), before);
});

test('保留其他版本和偏好，复用相对路径，识别并补齐仅 JS 匹配的配置', async t => {
    const { run, home, workspace, dest, config, profile, read, write } = fixture(t);
    const root = await run();
    const original = { __version__: '1.0.12', engine: { 387: { keep: 1 }, 388: {
        javascript: { builtin: false, custom: dest }, keep: true,
    } }, deferred_pipeline: false };
    write(profile, original);
    write(config, { engine: relative(workspace, dest) });
    const selected = creatorSelection(home, root);
    assert.equal(selected.javascriptMatches, true);
    assert.equal(selected.matches, false);
    assert.equal((await run({ checkOnly: true })).pending, true);
    await run({ directory: join(workspace, 'unused') });
    assert.equal(read(config).engine, relative(workspace, dest));
    original.engine[388].native = { builtin: false };
    assert.deepEqual(read(profile), original);
});

test('默认内置引擎与仅有版本号的配置使用 CLI 同级目录，保留无关字段', async t => {
    const { run, install, config, profile, workspace, write, read } = fixture(t);
    const builtin = join(creatorPaths(install.unzipDist).resources, 'resources/3d/engine');
    write(join(builtin, 'package.json'), { version: '3.8.8' });
    write(config, { engine: builtin });
    write(profile, { __version__: '1.0.12' });
    const root = await run({ directory: undefined });
    assert.equal(root, fs.realpathSync(join(workspace, '..', 'cocos-engine-3.8.8')));
    assert.equal(read(profile).__version__, '1.0.12');
    write(profile, { engine: { 388: { javascript: { builtin: true } } } });
    await run();
    assert.equal(read(profile).engine[388].native.builtin, false);
});

test('安装未完成、配置损坏、已有无关目录或自定义选择冲突时保留原状', async t => {
    const { run, editor, install, config, dest, profile, read, write, git, upstream } = fixture(t);
    await assert.rejects(run({ directory: 'relative' }), /绝对路径/);
    write(editor, { editor: { Creator3D: [{ ...install, progress: 'download' }] } });
    await assert.rejects(run(), /Dashboard/);
    write(editor, { editor: { Creator3D: [install] } });
    for (const value of ['{', [], { engine: { 388: { native: { builtin: 'true' } } } },
        { engine: { 388: { javascript: { builtin: false } } } }]) {
        write(profile, value);
        await assert.rejects(run(), /无法解析|不是对象|无效|为空/);
    }
    assert.ok(!fs.existsSync(dest));
    write(profile, {});
    write(join(dest, 'keep'), 'user');
    await assert.rejects(run(), /保留/);
    assert.equal(fs.readFileSync(join(dest, 'keep'), 'utf8'), 'user');
    write(profile, { engine: { 388: { javascript: { custom: upstream, builtin: false } } } });
    await assert.rejects(run(), /保留/);
    git(upstream, 'remote', 'add', 'origin', 'https://example.invalid/other');
    git(upstream, 'config', 'branch.main.remote', 'origin');
    git(upstream, 'config', 'branch.main.merge', 'refs/heads/main');
    await assert.rejects(run(), /保留/);
    write(config, { engine: dest });
    await assert.rejects(run(), /不同/);
    assert.equal(read(profile).engine[388].javascript.custom, upstream);
    assert.equal(read(config).engine, dest);
});

test('拒绝不完整的引擎，不覆盖准备期间被修改的配置', async t => {
    const { run, dest, config, profile, read, write } = fixture(t);
    await assert.rejects(run({ prepareEngine: async () => write(profile, { concurrent: true }) }), /已改变/);
    assert.deepEqual(read(profile), { concurrent: true });
    fs.unlinkSync(join(dest, 'native/CMakeLists.txt'));
    await assert.rejects(run(), /原生引擎/);
    fs.unlinkSync(join(dest, 'platforms/nodejs/builtin/index.js'));
    await assert.rejects(run(), /适配器/);
    assert.ok(!fs.existsSync(config));
});

test('Creator 保存失败时原样恢复 CLI 文件，首次安装不留半份配置', async t => {
    const { run, config, profile, write } = fixture(t);
    const rename = fs.renameSync;
    t.mock.method(fs, 'renameSync', (from, to) => {
        if (to === profile) throw Error('profile locked');
        return rename(from, to);
    });
    await assert.rejects(run(), /profile locked/);
    assert.ok(!fs.existsSync(config) && !fs.existsSync(profile));
    const original = '{"project": "keep"}\n';
    write(config, original);
    await assert.rejects(run(), /profile locked/);
    assert.equal(fs.readFileSync(config, 'utf8'), original);
    assert.ok(!fs.existsSync(profile));
});

test('下载失败不发布残缺目录，重试复用同一目标，过期的首次安装计划不生效', async t => {
    const { run, upstream, dest, profile, config } = fixture(t);
    const fetched = await run({ checkOnly: true });
    fs.renameSync(upstream, upstream + '-offline');
    await assert.rejects(run({ fetched }), /下载失败/);
    for (const file of [dest, profile, config]) assert.ok(!fs.existsSync(file));
    fs.renameSync(upstream + '-offline', upstream);
    await run({ fetched });
    await assert.rejects(run({ fetched }), /重新检查/);
});
