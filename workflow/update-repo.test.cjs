const { test } = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const UpdateRepo = require('./update-repo');
const { ensureDependencies } = require('./init');
const utils = require('./utils');

test('ensure resumes missing checkouts and unfinished engine install without resetting local edits', async t => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), '安装 重试-'));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    const repo = path.join(root, 'source');
    const engine = path.join(root, 'engine');
    const external = path.join(engine, 'native/external');
    const git = (...args) => execFileSync('git', args, { cwd: repo });
    fs.mkdirSync(path.join(repo, 'editor/exports'), { recursive: true });
    fs.writeFileSync(path.join(repo, 'editor/exports/main.ts'), 'original');
    fs.writeFileSync(path.join(repo, 'CMakeLists.txt'), 'fixture');
    git('init', '-q');
    git('add', '.');
    git('-c', 'user.name=test', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'init');
    const updater = new UpdateRepo();
    updater.readRepoConfig = () => ({ engine: { repo, dist: engine }, external: { repo, dist: external } });
    t.mock.method(updater, 'updateExistingRepository', () => assert.fail('must not reset dependencies'));
    const install = t.mock.method(utils, 'runCommand', async command => {
        assert.equal(command, 'npm run install:engine');
        for (const file of ['bin/.declarations/cc.d.ts', 'bin/.declarations/cc.editor.d.ts', 'scripts/native-pack-tool/dist/index.js']) {
            fs.mkdirSync(path.dirname(path.join(engine, file)), { recursive: true });
            fs.writeFileSync(path.join(engine, file), 'generated');
        }
    });
    await updater.cloneRepository('engine', updater.readRepoConfig().engine);
    const edited = path.join(engine, 'editor/exports/main.ts');
    fs.writeFileSync(edited, 'local');
    await ensureDependencies(updater);
    assert.ok(fs.existsSync(path.join(external, '.git')));
    await ensureDependencies(updater);
    assert.equal(install.mock.callCount(), 1);
    fs.unlinkSync(path.join(engine, 'bin/.declarations/cc.editor.d.ts'));
    await ensureDependencies(updater);
    assert.equal(install.mock.callCount(), 2);
    assert.equal(fs.readFileSync(edited, 'utf8'), 'local');
    fs.unlinkSync(path.join(external, 'CMakeLists.txt'));
    await assert.rejects(ensureDependencies(updater), /CMakeLists.txt/);
    await assert.rejects(updater.cloneRepository('unknown', { repo, dist: root }, { missingOnly: true }), /保留原目录/);
});

test('init clones branch and tag dependencies under a path with spaces and shell characters', async t => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'CLI 安装 & '));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    const repo = path.join(root, '测试源');
    const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
    git(root, 'init', '-q', '-b', 'main', repo);
    const commit = () => git(repo, '-c', 'user.name=test', '-c', 'user.email=test@example.invalid',
        'commit', '--allow-empty', '-qm', 'fixture');
    commit();
    git(repo, 'tag', 'v1');
    commit();
    const downloader = new UpdateRepo();
    for (const selection of [{ branch: 'main' }, { tag: 'v1' }, {}]) {
        const ref = selection.branch ?? selection.tag ?? 'HEAD';
        const dist = path.join(root, '构建 依赖', ref);
        assert.equal(await downloader.cloneRepository(ref, { repo, dist, ...selection }), true);
        assert.equal(git(dist, 'rev-parse', 'HEAD'), git(repo, 'rev-parse', ref));
    }
});

test('interrupted nested checkout cannot inherit a parent HEAD or be reset', async t => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), '中断-'));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    const git = (...args) => execFileSync('git', args, { cwd: root });
    git('init', '-q');
    git('-c', 'user.name=test', '-c', 'user.email=test@example.invalid', 'commit', '--allow-empty', '-qm', 'root');
    const updater = new UpdateRepo();
    const dist = path.join(root, 'external');
    const clone = () => updater.cloneRepository('external', { repo: root, dist }, { missingOnly: true });
    fs.mkdirSync(path.join(dist, '.git'), { recursive: true });
    fs.writeFileSync(path.join(dist, 'local'), 'keep');
    await assert.rejects(clone(), /有效提交/);
    git('init', '-q', dist);
    await assert.rejects(clone(), /有效提交/);
    assert.equal(fs.readFileSync(path.join(dist, 'local'), 'utf8'), 'keep');
});
