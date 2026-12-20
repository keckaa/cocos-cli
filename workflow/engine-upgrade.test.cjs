const { test } = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const { tmpdir } = require('node:os');
const { join, relative } = require('node:path');
const { checkEngineUpdate, pullGitRepository } = require('./resolve-engine');

function fixture(t) {
    const parent = fs.mkdtempSync(join(tmpdir(), '共享 引擎-'));
    t.after(() => fs.rmSync(parent, { recursive: true, force: true }));
    const upstream = join(parent, 'upstream');
    const root = join(parent, 'local');
    const git = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.org',
        '-c', 'commit.gpgSign=false', '-C', cwd, ...args], { encoding: 'utf8' }).trim();
    const write = (dir, name, value) => {
        const file = join(dir, name);
        fs.mkdirSync(join(file, '..'), { recursive: true });
        fs.writeFileSync(file, value);
    };
    git(parent, 'init', '-q', '-b', 'main', upstream);
    write(upstream, 'bin/.cache/dev/VERSION', 'old');
    write(upstream, 'bin/.cache/dev/deleted', 'old');
    write(upstream, 'bin/.cache/logs/log.txt', 'tracked');
    write(upstream, 'source', 'old');
    git(upstream, 'add', '.');
    git(upstream, 'commit', '-qm', 'old');
    git(parent, 'clone', '-q', upstream, root);
    git(upstream, 'rm', '-qr', 'bin/.cache');
    write(upstream, 'bin/.gitignore', '/.cache/dev/\n/.cache/logs/\n/temp/\n');
    write(upstream, 'source', 'updated');
    git(upstream, 'add', '.');
    git(upstream, 'commit', '-qm', 'migration');

    const cache = 'bin/.cache/dev/VERSION';
    write(root, cache, 'local');
    write(root, 'bin/.cache/dev/.debug', 'debug');
    fs.unlinkSync(join(root, 'bin/.cache/dev/deleted'));
    const read = name => fs.readFileSync(join(root, name), 'utf8');
    function verify() {
        assert.equal(read(cache), 'local');
        assert.equal(read('bin/.cache/dev/.debug'), 'debug');
        assert.equal(read('bin/.cache/logs/log.txt'), 'tracked');
        assert.equal(fs.existsSync(join(root, 'bin/.cache/dev/deleted')), false);
        assert.deepEqual(fs.readdirSync(join(root, 'bin/.cache')).sort(), ['dev', 'logs']);
    }
    return { root, cache, git, read, verify, upstream, parent, write };
}

test('preflight fetches once without touching configuration, source or migration caches', async t => {
    const { root, upstream, parent, write, git, read, verify } = fixture(t);
    write(parent, '.CocosCreator/profiles/v2/packages/engine.json', JSON.stringify({
        engine: { 388: { javascript: { builtin: false, custom: root } } },
    }));
    write(root, 'package.json', '{"version":"3.8.8"}');
    const fetched = await checkEngineUpdate(parent, parent);
    assert.equal(fetched.target, git(upstream, 'rev-parse', 'HEAD'));
    assert.equal(read('source'), 'old');
    assert.equal(fs.existsSync(join(parent, 'config.local.json')), false);
    verify();
    fs.renameSync(upstream, upstream + '-offline');
    await assert.rejects(checkEngineUpdate(parent, parent), /fetch/);
    await pullGitRepository(root, { fetched });
    assert.equal(read('source'), 'updated');
    verify();
});

test('ordinary fast-forward preflight rejects conflicting edits and keeps unrelated edits', async t => {
    const { root, upstream, write, git, read } = fixture(t);
    await pullGitRepository(root);
    write(upstream, 'source', 'new');
    git(upstream, 'commit', '-qam', 'next');
    write(root, 'source', 'local');
    await assert.rejects(pullGitRepository(root, { checkOnly: true }), /read-tree/);
    assert.equal(read('source'), 'local');
    git(root, 'restore', 'source');
    fs.utimesSync(join(root, 'source'), 1650000000, 1650000000);
    write(root, 'other', 'untracked');
    const fetched = await pullGitRepository(root, { checkOnly: true });
    assert.equal(read('source'), 'updated');
    await pullGitRepository(root, { fetched });
    assert.equal(read('other'), 'untracked');
    assert.equal(read('source'), 'new');
});

test('fast-forward keeps clean, dirty, deleted and untracked cache files and accepts an older source revision', async t => {
    const { root, read, git, verify } = fixture(t);
    await pullGitRepository(root);
    verify();
    assert.equal(read('source'), 'updated');
    assert.equal(git(root, 'status', '--porcelain'), '');
    await pullGitRepository(root);
    verify();
});

test('source conflicts and staged cache edits abort without losing local work', async t => {
    const { root, read, git, cache, verify } = fixture(t);
    const head = git(root, 'rev-parse', 'HEAD');
    git(root, 'add', cache);
    await assert.rejects(pullGitRepository(root, { checkOnly: true }), /暂存/);
    await assert.rejects(pullGitRepository(root), /暂存/);
    verify();
    assert.equal(git(root, 'show', ':' + cache), 'local');
    git(root, 'restore', '--staged', cache);
    fs.writeFileSync(join(root, 'source'), 'local source');
    await assert.rejects(pullGitRepository(root, { checkOnly: true }), /覆盖本地修改: source/);
    await assert.rejects(pullGitRepository(root), /merge/);
    verify();
    assert.equal(read('source'), 'local source');
    assert.equal(git(root, 'rev-parse', 'HEAD'), head);
});

function legacyFixture(t, oldCache = false) {
    const f = fixture(t);
    const { parent, root, git, upstream, write } = f;
    const simulator = 'native/simulator/Release/SimulatorApp-Mac.app/Contents/Info.plist';
    if (!oldCache) {
        git(root, 'restore', 'bin/.cache');
        git(root, 'pull', '--ff-only');
    }
    const base = git(root, 'rev-parse', 'HEAD');
    write(root, simulator, 'simulator');
    git(root, 'add', simulator);
    git(root, 'commit', '-qm', 'old history');
    const legacy = git(root, 'rev-parse', 'HEAD');
    const history = require('./engine-history.json');
    history[legacy] = base;
    t.after(() => { delete history[legacy]; });
    git(root, 'update-ref', 'refs/remotes/origin/main', legacy);
    git(root, 'remote', 'set-url', 'origin', 'http://git.moonjoy.com/xygd/creator/engine.git');
    git(root, 'config', 'url.' + upstream + '.insteadOf', 'https://github.com/keckaa/cocos-engine.git');
    write(upstream, 'native/.gitignore', '/simulator/Release/SimulatorApp-Mac.app/\n');
    git(upstream, 'add', 'native/.gitignore');
    git(upstream, 'commit', '-qm', 'ignore simulator');
    const target = git(upstream, 'rev-parse', 'HEAD');
    return { ...f, base, simulator, legacy, target };
}

test('migrates offline origin once, keeping index, worktree, simulator and a linked checkout', async t => {
    const { root, git, write, read, parent, legacy, target, simulator } = legacyFixture(t);
    const other = join(parent, 'other');
    git(root, 'worktree', 'add', '-q', '-b', 'other', other, 'origin/main');
    write(root, 'source', 'staged');
    git(root, 'add', 'source');
    write(root, 'source', 'more edits');
    write(root, 'editor/library/file', 'generated');
    write(root, simulator, 'local');
    const fetched = await pullGitRepository(root, { checkOnly: true });
    assert.equal(fetched.legacy, legacy);
    assert.equal(fetched.target, target);
    assert.equal(git(root, 'rev-parse', 'HEAD'), legacy);
    assert.equal(git(root, 'remote'), 'origin');
    await pullGitRepository(root, { fetched });
    assert.equal(git(root, 'rev-parse', 'HEAD'), target);
    assert.equal(git(root, 'rev-parse', '--abbrev-ref', '@{u}'), 'cocos-github/main');
    assert.equal(git(root, 'rev-parse', 'refs/cocos-cli/legacy-main'), legacy);
    assert.equal(git(other, 'rev-parse', '@{u}'), legacy);
    assert.equal(git(other, 'rev-parse', 'HEAD'), legacy);
    assert.equal(git(root, 'show', ':source'), 'staged');
    assert.equal(read('source'), 'more edits');
    assert.equal(read(simulator), 'local');
    assert.equal(read('editor/library/file'), 'generated');
    assert.equal((await pullGitRepository(root, { checkOnly: true })).pending, false);
});

test('old Manager plan and tracked caches migrate together without replacing debug files', async t => {
    const { root, git, legacy, target, verify } = legacyFixture(t, true);
    await pullGitRepository(root, { fetched: { root: fs.realpathSync(root), target: legacy, pending: false } });
    assert.equal(git(root, 'rev-parse', 'HEAD'), target);
    verify();
});

test('migration stops on staged simulator edits, conflicting files or unexpected commits', async t => {
    const { root, git, write, simulator, legacy } = legacyFixture(t);
    write(root, simulator, 'local');
    git(root, 'add', simulator);
    await assert.rejects(pullGitRepository(root, { checkOnly: true }), /暂存/);
    assert.equal(git(root, 'show', ':' + simulator), 'local');
    git(root, 'restore', '--staged', simulator);
    write(root, 'native/.gitignore', 'local');
    await assert.rejects(pullGitRepository(root), /read-tree/);
    assert.equal(git(root, 'rev-parse', 'HEAD'), legacy);
    git(root, 'commit', '--allow-empty', '-qm', 'private change');
    await assert.rejects(pullGitRepository(root), /未识别/);
    assert.equal(git(root, 'remote'), 'origin');
});

test('resumes after interruption between index, main and upstream changes', async t => {
    for (const moved of [false, true]) {
        const { root, git, base, legacy, target, simulator, read } = legacyFixture(t);
        git(root, 'update-ref', 'refs/cocos-cli/legacy-main', legacy);
        git(root, 'read-tree', '-m', legacy, base);
        if (moved) git(root, 'update-ref', 'refs/heads/main', base, legacy);
        await pullGitRepository(root);
        assert.equal(git(root, 'rev-parse', 'HEAD'), target);
        assert.equal(read(simulator), 'simulator');
    }
});

test('setup reuses the selected legacy checkout and migrates without contacting its offline origin', async t => {
    const { setupEngine } = require('./setup-engine');
    const { creatorPaths, creatorSelection } = require('./resolve-engine');
    const { parent, root, git, write, legacy, target, verify } = legacyFixture(t, true);
    const install = join(parent, 'Creator');
    const { executable, resources } = creatorPaths(install);
    write(parent, '.Cocos/profiles/editor.json', JSON.stringify({
        editor: { Creator3D: [{ version: '3.8.8', unzipDist: install }] },
    }));
    write(parent, '.CocosCreator/profiles/v2/packages/engine.json', JSON.stringify({
        engine: { 388: { javascript: { builtin: false, custom: root } } },
    }));
    write(install, relative(install, executable), 'creator');
    write(resources, 'app.asar', 'app');
    write(root, 'package.json', '{"version":"3.8.8"}');
    for (const file of ['native/CMakeLists.txt', 'native/external/CMakeLists.txt',
        'platforms/nodejs/builtin/index.js', 'platforms/nodejs/engine/index.js']) write(root, file, 'ok');
    const fetched = await setupEngine(parent, parent, { checkOnly: true });
    assert.equal(fetched.legacy, legacy);
    assert.equal(git(root, 'rev-parse', 'HEAD'), legacy);
    const path = await setupEngine(parent, parent, { fetched, prepareEngine: async () => verify() });
    assert.equal(path, fs.realpathSync(root));
    assert.equal(creatorSelection(parent, path).matches, true);
    assert.equal(git(root, 'rev-parse', 'HEAD'), target);
    assert.equal((await setupEngine(parent, parent, { checkOnly: true })).pending, false);
    verify();
});
