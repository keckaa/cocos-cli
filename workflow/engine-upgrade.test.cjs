const { test } = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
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
