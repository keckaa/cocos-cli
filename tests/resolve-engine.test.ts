import { createRequire } from 'module';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { REQUIRED_ENGINE_VERSION } from '../src/engine-root';

const nodeRequire = createRequire(__filename);
const { checkEngineUpdate, creatorPaths, resolveAndWrite, ResolveEngineError, REQUIRED_ENGINE_VERSION: scriptVersion } = nodeRequire('../workflow/resolve-engine.js');

function writeEngine(root: string, version: string) {
    for (const name of ['builtin', 'engine']) {
        const dir = join(root, 'platforms/nodejs', name);
        mkdirSync(dir, { recursive: true });
        writeFileSync(join(dir, 'index.js'), 'module.exports = {};');
    }
    writeFileSync(join(root, 'package.json'), JSON.stringify({ name: 'cocos-creator', version }));
}

function writeJson(file: string, value: unknown) {
    mkdirSync(join(file, '..'), { recursive: true });
    writeFileSync(file, JSON.stringify(value));
}

function readConfig(workspace: string) {
    return JSON.parse(readFileSync(join(workspace, 'config.local.json'), 'utf-8'));
}

describe('resolveAndWrite', () => {
    let home: string;
    let workspace: string;
    let engine: string;

    beforeEach(() => {
        home = mkdtempSync(join(tmpdir(), 'resolve-engine-home-'));
        workspace = mkdtempSync(join(tmpdir(), 'resolve-engine-workspace-'));
        engine = join(home, 'engine');
        writeEngine(engine, '3.8.8');
    });

    afterEach(() => {
        rmSync(home, { recursive: true, force: true });
        rmSync(workspace, { recursive: true, force: true });
    });

    test('版本常量与 engine-root 一致', () => {
        expect(scriptVersion).toBe(REQUIRED_ENGINE_VERSION);
    });

    test('自定义 JavaScript 引擎写入 engine，并保留 project', async () => {
        writeJson(join(home, '.CocosCreator', 'profiles', 'v2', 'packages', 'engine.json'), {
            engine: { '388': { javascript: { builtin: false, custom: engine } } },
        });
        writeFileSync(join(workspace, 'config.local.json'), JSON.stringify({ project: 'keep-me', engine: 'old' }));

        const written = await resolveAndWrite(home, workspace);

        expect(written).toBe(engine.replace(/\\/g, '/'));
        expect(readConfig(workspace)).toEqual({ project: 'keep-me', engine: written });
    });

    test('自动更新保留开发者的相对路径，不拉取任一不同的仓库', async () => {
        const local = join(workspace, '自定义 引擎');
        writeEngine(local, '3.8.8');
        for (const root of [local, engine]) mkdirSync(join(root, '.git'));
        const config = join(workspace, 'config.local.json');
        const original = '{"project":"keep","engine":"./自定义 引擎"}';
        writeFileSync(config, original);
        const pullGit = jest.fn();
        const update = () => resolveAndWrite(home, workspace, { preserveConfigured: true, pullGit });
        expect(await update()).toBe('./自定义 引擎');
        const profile = join(home, '.CocosCreator', 'profiles', 'v2', 'packages', 'engine.json');
        const select = (custom: string) => writeJson(profile, {
            engine: { '388': { javascript: { builtin: false, custom } } },
        });
        select(engine);
        expect(await update()).toBe('./自定义 引擎');
        expect(pullGit).not.toHaveBeenCalled();
        select(local);
        await update();
        expect(pullGit).toHaveBeenCalledTimes(1);
        expect(pullGit).toHaveBeenCalledWith(local);
        expect(readFileSync(config, 'utf8')).toBe(original);
    });

    test('自动更新不覆盖失效的开发路径，首次安装仍可从 Creator 初始化', async () => {
        writeJson(join(home, '.CocosCreator', 'profiles', 'v2', 'packages', 'engine.json'), {
            engine: { '388': { javascript: { builtin: false, custom: engine } } },
        });
        const update = () => resolveAndWrite(home, workspace, { preserveConfigured: true });
        expect(await update()).toBe(engine.replace(/\\/g, '/'));
        writeJson(join(workspace, 'config.local.json'), { engine: './missing' });
        await expect(update()).rejects.toThrow(/package.json/);
        expect(readConfig(workspace).engine).toBe('./missing');
    });

    test('没有配置文件时只写入 engine', async () => {
        writeJson(join(home, '.CocosCreator', 'profiles', 'v2', 'packages', 'engine.json'), {
            engine: { '388': { javascript: { builtin: false, custom: engine } } },
        });

        await resolveAndWrite(home, workspace);

        expect(readConfig(workspace)).toEqual({ engine: engine.replace(/\\/g, '/') });
    });

    test('Windows 和 macOS 从同一安装目录定位可执行文件及资源', () => {
        const install = join(home, '创作 工具', '3.8.8');
        expect(creatorPaths(install, 'win32')).toEqual({
            executable: join(install, 'CocosCreator.exe'),
            resources: join(install, 'resources'),
        });
        const app = join(install, 'CocosCreator.app');
        expect(creatorPaths(install, 'darwin')).toEqual({
            executable: join(app, 'Contents', 'MacOS', 'CocosCreator'),
            resources: join(app, 'Contents', 'Resources'),
        });
        expect(creatorPaths(app, 'darwin')).toEqual(creatorPaths(install, 'darwin'));
    });

    test('内置引擎使用 Creator 3.8.8 安装目录', async () => {
        const install = join(home, 'Creator', '3.8.8');
        const resources = process.platform === 'darwin' ? join(install, 'CocosCreator.app', 'Contents', 'Resources') : join(install, 'resources');
        const builtin = join(resources, 'resources', '3d', 'engine');
        writeEngine(builtin, '3.8.8');
        writeJson(join(home, '.CocosCreator', 'profiles', 'v2', 'packages', 'engine.json'), {
            engine: { '388': { javascript: { builtin: true } } },
        });
        writeJson(join(home, '.Cocos', 'profiles', 'editor.json'), {
            editor: { Creator3D: [{ version: '3.8.8', unzipDist: install }] },
        });

        mkdirSync(join(builtin, '.git'));
        const pullGit = jest.fn();
        const written = await resolveAndWrite(home, workspace, { pullGit });
        await resolveAndWrite(home, workspace, { pullGit, preserveConfigured: true });
        expect(pullGit).not.toHaveBeenCalled();
        expect(written).toBe(builtin.replace(/\\/g, '/'));
    });

    test('自动安装遇到缺少适配器的内置引擎不写配置，切换 Creator 后可直接重试', async () => {
        const install = join(home, 'Creator', '3.8.8');
        const builtin = join(creatorPaths(install).resources, 'resources/3d/engine');
        writeEngine(builtin, '3.8.8');
        rmSync(join(builtin, 'platforms'), { recursive: true });
        writeJson(join(home, '.Cocos/profiles/editor.json'), { editor: { Creator3D: [{ version: '3.8.8', unzipDist: install }] } });
        const profile = join(home, '.CocosCreator/profiles/v2/packages/engine.json');
        writeJson(profile, { engine: { 388: { javascript: { builtin: true } } } });
        const config = join(workspace, 'config.local.json');
        writeJson(config, { project: 'keep' });
        const update = () => resolveAndWrite(home, workspace, { preserveConfigured: true });
        await expect(checkEngineUpdate(home, workspace)).rejects.toThrow(/Node 适配器/);
        await expect(update()).rejects.toThrow(/Node 适配器/);
        expect(readConfig(workspace)).toEqual({ project: 'keep' });
        writeJson(profile, { engine: { 388: { javascript: { builtin: false, custom: engine } } } });
        await update();
        expect(readConfig(workspace)).toEqual({ project: 'keep', engine: engine.replace(/\\/g, '/') });
        writeJson(config, { engine: builtin });
        await expect(update()).rejects.toThrow(/npm run resolve-engine/);
        expect(readConfig(workspace).engine).toBe(builtin);
    });

    test('自动安装按运行时优先级逐个选择适配器，拉取失败或产物为空时不写配置', async () => {
        writeJson(join(home, '.CocosCreator/profiles/v2/packages/engine.json'), {
            engine: { 388: { javascript: { builtin: false, custom: engine } } },
        });
        mkdirSync(join(engine, '.git'));
        writeJson(join(workspace, 'config.local.json'), { project: 'keep' });
        const update = (pullGit: () => void) => resolveAndWrite(home, workspace, { preserveConfigured: true, pullGit });
        await expect(update(() => { throw Error('offline'); })).rejects.toThrow('offline');
        const adapter = join(engine, 'bin/.editor/web-adapter.js');
        mkdirSync(join(engine, 'bin/.editor'), { recursive: true });
        writeFileSync(adapter, '');
        await expect(update(() => {})).rejects.toThrow(/web-adapter.js/);
        expect(readConfig(workspace)).toEqual({ project: 'keep' });
        rmSync(join(engine, 'platforms/nodejs/builtin/index.js'));
        await update(() => writeFileSync(adapter, 'module.exports = {};'));
        expect(readConfig(workspace).engine).toBe(engine.replace(/\\/g, '/'));
    });

    test('版本不是 3.8.8 时不改已有配置', async () => {
        writeEngine(engine, '4.0.0');
        writeJson(join(home, '.CocosCreator', 'profiles', 'v2', 'packages', 'engine.json'), {
            engine: { '388': { javascript: { builtin: false, custom: engine } } },
        });
        const original = JSON.stringify({ project: 'keep-me', engine: 'old' });
        writeFileSync(join(workspace, 'config.local.json'), original);

        await expect(resolveAndWrite(home, workspace)).rejects.toThrow(ResolveEngineError);
        expect(readFileSync(join(workspace, 'config.local.json'), 'utf-8')).toBe(original);
    });

    test('custom 为空时不写配置', async () => {
        writeJson(join(home, '.CocosCreator', 'profiles', 'v2', 'packages', 'engine.json'), {
            engine: { '388': { javascript: { builtin: false, custom: '' } } },
        });

        await expect(resolveAndWrite(home, workspace)).rejects.toThrow(/custom 为空/);
        expect(() => readConfig(workspace)).toThrow();
    });

    test('多份 3.8.8 安装时退出并列出路径', async () => {
        writeJson(join(home, '.CocosCreator', 'profiles', 'v2', 'packages', 'engine.json'), {
            engine: { '388': { javascript: { builtin: true } } },
        });
        writeJson(join(home, '.Cocos', 'profiles', 'editor.json'), {
            editor: {
                Creator3D: [
                    { version: '3.8.8', unzipDist: 'D:/editors/a' },
                    { version: '3.8.8', unzipDist: 'D:/editors/b' },
                    { version: '2.4.15', unzipDist: 'D:/editors/old' },
                ],
            },
        });

        await expect(resolveAndWrite(home, workspace)).rejects.toThrow(/D:\/editors\/a[\s\S]*D:\/editors\/b/);
        expect(() => readConfig(workspace)).toThrow();
    });

    test('没有 3.8.8 安装目录时不写配置', async () => {
        writeJson(join(home, '.CocosCreator', 'profiles', 'v2', 'packages', 'engine.json'), {
            engine: { '388': { javascript: { builtin: true } } },
        });
        writeJson(join(home, '.Cocos', 'profiles', 'editor.json'), {
            editor: { Creator3D: [{ version: '3.8.7', unzipDist: 'D:/editors/old' }] },
        });
        writeFileSync(join(workspace, 'config.local.json'), '{"project":"keep-me"}');

        await expect(resolveAndWrite(home, workspace)).rejects.toThrow(/没有 version 为 3\.8\.8/);
        expect(readConfig(workspace)).toEqual({ project: 'keep-me' });
    });

    test('引擎是 git 仓库时，写完配置再拉取', async () => {
        writeJson(join(home, '.CocosCreator', 'profiles', 'v2', 'packages', 'engine.json'), {
            engine: { '388': { javascript: { builtin: false, custom: engine } } },
        });
        mkdirSync(join(engine, '.git'));
        const order: string[] = [];
        const pullGit = () => {
            order.push('pull');
            expect(readConfig(workspace).engine).toBe(engine.replace(/\\/g, '/'));
        };

        await resolveAndWrite(home, workspace, { pullGit });

        expect(order).toEqual(['pull']);
    });

    test('引擎不是 git 仓库时不拉取', async () => {
        writeJson(join(home, '.CocosCreator', 'profiles', 'v2', 'packages', 'engine.json'), {
            engine: { '388': { javascript: { builtin: false, custom: engine } } },
        });
        const pullGit = jest.fn();

        await resolveAndWrite(home, workspace, { pullGit });

        expect(pullGit).not.toHaveBeenCalled();
    });

    test('拉取失败时配置已写入，并中断后续步骤', async () => {
        writeJson(join(home, '.CocosCreator', 'profiles', 'v2', 'packages', 'engine.json'), {
            engine: { '388': { javascript: { builtin: false, custom: engine } } },
        });
        mkdirSync(join(engine, '.git'));

        await expect(resolveAndWrite(home, workspace, {
            pullGit: () => {
                throw new ResolveEngineError('拉取引擎失败 (exit 1)');
            },
        })).rejects.toThrow(/拉取引擎失败/);
        expect(readConfig(workspace).engine).toBe(engine.replace(/\\/g, '/'));
    });

    test('没有 388 的 javascript 设置时退出', async () => {
        writeJson(join(home, '.CocosCreator', 'profiles', 'v2', 'packages', 'engine.json'), {
            engine: { '380': { native: { builtin: true } } },
        });

        await expect(resolveAndWrite(home, workspace)).rejects.toThrow(/engine\.388\.javascript/);
    });
});
