const { test } = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const UpdateRepo = require('./update-repo');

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
