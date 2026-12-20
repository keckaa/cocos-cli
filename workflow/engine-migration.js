'use strict';

// The verified filter-repo map changes only the tracked SimulatorApp-Mac.app.
// Keep the original remote intact: it can be shared by other worktrees.
const history = require('./engine-history.json');
const simulator = 'native/simulator/Release/SimulatorApp-Mac.app';
const repository = 'https://github.com/keckaa/cocos-engine.git';
const remote = 'cocos-github';
const tracking = 'refs/remotes/' + remote + '/main';
const backup = 'refs/cocos-cli/legacy-main';

function mainSource(git) {
    if (git('branch', '--show-current') !== 'main') return;
    const upstream = git('for-each-ref', '--format=%(upstream:remotename) %(upstream:remoteref)', 'refs/heads/main');
    const [name, ref] = upstream.split(' ');
    if (!name || name === '.' || ref !== 'refs/heads/main') return;
    const url = git('config', '--get', 'remote.' + name + '.url');
    if (name === 'origin' && /^(?:https?:\/\/(?:[^/]*@)?|ssh:\/\/git@|git@)git\.moonjoy\.com[:/]xygd\/creator\/engine(?:\.git)?\/?$/.test(url)) return 'legacy';
    const https = url.replace(/^(?:ssh:\/\/git@github\.com\/|git@github\.com:)/i, 'https://github.com/');
    if (https.toLowerCase().replace(/(?:\.git)?\/?$/, '') === repository.slice(0, -4)) return 'github';
}

function planMigration(git, fetched) {
    if (mainSource(git) !== 'legacy') {
        if (fetched?.legacy) throw new Error('引擎分支或上游已改变，请重新执行更新。');
        return;
    }
    const head = git('rev-parse', 'HEAD');
    const saved = git('for-each-ref', '--format=%(objectname)', backup);
    const legacy = saved || head;
    const base = history[legacy];
    // A process may have exited between moving main and switching its upstream.
    if (!base || (head !== legacy && head !== base) || (fetched?.legacy && fetched.legacy !== legacy)) {
        throw new Error('旧引擎包含未识别的提交，已保留本地版本，请检查 main 分支。');
    }
    if (git('remote').split(/\r?\n/).includes(remote) &&
        (git('config', '--get-all', 'remote.' + remote + '.url') !== repository ||
         git('config', '--get-all', 'remote.' + remote + '.fetch') !== '+refs/heads/main:' + tracking)) {
        throw new Error('已有不同的 cocos-github 远端，已保留原配置。');
    }
    const staged = git('diff', '--cached', '--name-only', 'HEAD', '--', simulator);
    const resumed = saved && head === legacy && !git('ls-files', '--', simulator);
    if (git('ls-files', '-u') || (staged && !resumed)) {
        throw new Error('请先处理引擎冲突或模拟器暂存修改，已保留本地文件。');
    }
    // An older Manager supplies the old upstream SHA. Never merge that plan
    // into the rewritten history. Only a new, pinned plan skips the fetch.
    if (!fetched?.legacy) {
        if (fetched && fetched.target !== git('rev-parse', '@{upstream}')) throw new Error('引擎更新目标已改变，请重新执行更新。');
        console.log('>> 正在从 GitHub 获取引擎，首次迁移可能需要几分钟');
        git('fetch', '--no-tags', repository, 'refs/heads/main:' + tracking);
    }
    const target = git('rev-parse', '--verify', tracking + '^{commit}');
    if (fetched?.legacy && fetched.target !== target) throw new Error('引擎更新目标已改变，请重新执行更新。');
    git('merge-base', '--is-ancestor', base, target);
    if (git('diff', '--name-only', legacy, base, '--', '.', ':(exclude)' + simulator)) {
        throw new Error('引擎历史对应的源码不一致，未切换仓库。');
    }
    if (git('ls-tree', '--name-only', target, '--', simulator)) throw new Error('目标版本重新跟踪了本地模拟器，已停止迁移。');
    return { legacy, base, target };
}

function switchHistory(git, { legacy, base }) {
    if (!git('remote').split(/\r?\n/).includes(remote)) git('remote', 'add', '-t', 'main', remote, repository);
    if (!git('for-each-ref', '--format=%(objectname)', backup)) git('update-ref', backup, legacy, '');
    const head = git('rev-parse', 'HEAD');
    if (head !== legacy && head !== base) throw new Error('引擎提交已改变，请重新执行更新。');
    if (head === legacy) {
        // Two-tree merge without -u changes just the index, preserving the
        // simulator on disk and unrelated staged entries. Safe to repeat.
        git('read-tree', '-m', '-i', legacy, base);
        git('update-ref', '-m', '迁移至 GitHub 引擎历史', 'refs/heads/main', base, legacy);
    }
    git('config', 'branch.main.remote', remote);
    console.log('>> 引擎 main 已迁移至 GitHub，保留原目录、旧远端和本地文件');
}

module.exports = { repository, mainSource, planMigration, switchHistory };
