import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { ENGINE_EDITOR_DIR, engineDevDir, EngineRootError, resolveEngineRoot } from '../src/engine-root';

function writeEngine(root: string, version: string) {
    mkdirSync(root, { recursive: true });
    writeFileSync(join(root, 'package.json'), JSON.stringify({ name: 'cocos-creator', version }));
}

describe('resolveEngineRoot', () => {
    let workspace: string;

    beforeEach(() => {
        workspace = mkdtempSync(join(tmpdir(), 'engine-root-'));
    });

    afterEach(() => {
        rmSync(workspace, { recursive: true, force: true });
    });

    test('缺少 config.local.json 时抛出', () => {
        expect(() => resolveEngineRoot(workspace)).toThrow(EngineRootError);
        expect(() => resolveEngineRoot(workspace)).toThrow(/无法读取 engine/);
    });

    test('缺少 engine 字段时抛出', () => {
        writeFileSync(join(workspace, 'config.local.json'), JSON.stringify({ project: 'x' }));
        expect(() => resolveEngineRoot(workspace)).toThrow(/缺少 engine 字段/);
    });

    test('版本不是 3.8.8 时抛出', () => {
        const engine = join(workspace, 'engine');
        writeEngine(engine, '4.0.0-alpha.36');
        writeFileSync(join(workspace, 'config.local.json'), JSON.stringify({ engine }));
        expect(() => resolveEngineRoot(workspace)).toThrow(/需要 3\.8\.8/);
    });

    test('相对路径以 CLI 根目录为准，忽略残留的 dev-cli/web', () => {
        const engine = join(workspace, '测试 引擎');
        writeEngine(engine, '3.8.8');
        mkdirSync(join(engine, 'bin/.cache/dev-cli/web'), { recursive: true });
        writeFileSync(join(workspace, 'config.local.json'), JSON.stringify({ engine: './测试 引擎' }));
        expect(resolveEngineRoot(workspace)).toBe(engine);
        expect(engineDevDir(engine)).toBe(join(engine, 'bin/.cache/dev'));
        expect(join(engine, ENGINE_EDITOR_DIR)).toBe(join(engineDevDir(engine), 'editor'));
    });

    test('只读检查不创建产物、不迁移旧配置、不静默使用错误的工程版本', async () => {
        const { checkEngine, prepareEngine } = await import('../src/core/engine/engine-check');
        await expect(checkEngine(workspace)).rejects.toThrow(EngineRootError);
        const engine = join(workspace, '测试 引擎');
        writeEngine(engine, '3.8.8');
        const config = join(workspace, 'config.local.json');
        const original = JSON.stringify({ engine: './测试 引擎' });
        writeFileSync(config, original);
        await expect(checkEngine(workspace)).resolves.toMatchObject({ state: 'missing', target: 'editor' });
        // This temporary engine cannot be the one chosen by the user's Creator.
        await expect(prepareEngine(workspace, undefined, false, true)).resolves.toMatchObject({
            state: 'missing', target: 'editor',
        });
        expect(existsSync(join(engine, 'bin'))).toBe(false);
        const editor = join(engine, ENGINE_EDITOR_DIR);
        mkdirSync(join(editor, 'external'), { recursive: true });
        mkdirSync(join(editor, 'bundled'));
        writeFileSync(join(editor, 'loader.js'), 'throw Error("must not run")');
        writeFileSync(join(editor, 'bundled/index.js'), 'throw Error("must not run")');
        writeFileSync(join(editor, 'partial-import-map.json'), '{"imports":{"cc":"virtual"}}');
        const pkg = join(workspace, 'package.json');
        writeFileSync(pkg, '{"creator":{"version":"3.8.7"}}');
        await expect(checkEngine(workspace, workspace)).rejects.toThrow(/3.8.7/);
        await expect(prepareEngine(workspace, workspace)).rejects.toThrow(/3.8.7/);
        writeFileSync(pkg, '{"creator":{"version":"3.8.8"}}');
        await expect(checkEngine(workspace, workspace)).resolves.toMatchObject({
            state: 'unverified', reason: 'project-migration-required',
        });
        await expect(prepareEngine(workspace, workspace)).resolves.toMatchObject({
            state: 'unverified', reason: 'project-migration-required',
        });
        expect(existsSync(join(workspace, 'settings'))).toBe(false);
        expect(existsSync(join(workspace, 'temp'))).toBe(false);
        expect(readFileSync(config, 'utf8')).toBe(original);
    });

    test('3.8.8 引擎目录可以解析', () => {
        const engine = join(workspace, 'engine');
        writeEngine(engine, '3.8.8');
        writeFileSync(join(workspace, 'config.local.json'), JSON.stringify({ engine }));
        expect(resolveEngineRoot(workspace)).toBe(engine);
    });
});
