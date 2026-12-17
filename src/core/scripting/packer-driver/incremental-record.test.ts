import fs from 'fs-extra';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PackerDriver } from './index';

describe('PackerDriver 增量配置', () => {
    const logger = { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() };
    const config = {
        useDefineForClassFields: true, allowDeclareFields: true, loose: false,
        exportsConditions: ['editor', 'preview'], guessCommonJsExports: false, preserveSymlinks: false,
        importMap: undefined,
    };
    const record = { version: '20', config };
    const url = 'file:///project/import-map.json';
    const validate = PackerDriver['_validateIncrementalRecord'];
    let root: string;
    let version: string;
    let targets: string;
    let chunk: string;

    beforeEach(async () => {
        root = await fs.mkdtemp(join(tmpdir(), 'cocos-增量配置 '));
        version = join(root, 'VERSION');
        targets = join(root, 'targets');
        chunk = join(targets, 'editor', 'chunk.js');
        await fs.outputFile(chunk, 'cached');
    });

    afterEach(async () => {
        await fs.remove(root);
    });

    it('可选字段未写入 JSON 时沿用已有产物', async () => {
        await fs.writeJson(version, record);
        expect(await validate(record, version, targets, logger)).toBe(true);
        expect(await fs.readFile(chunk, 'utf8')).toBe('cached');
    });

    it('映射键顺序变化不清理产物', async () => {
        const imports = { a: './a.ts', b: './b.ts' };
        await fs.writeJson(version, { ...record, config: { ...config, importMap: { url, json: { imports } } } });
        const importMap = { url, json: { imports: { b: imports.b, a: imports.a } } };
        expect(await validate({ ...record, config: { ...config, importMap } }, version, targets, logger)).toBe(true);
        expect(await fs.pathExists(chunk)).toBe(true);
    });

    it.each([
        ['添加预览目标', {}, { previewTarget: 'chrome 90' }],
        ['删除预览目标', { previewTarget: 'chrome 90' }, {}],
        ['删除映射项', { importMap: { url, json: { imports: { old: './old.ts' } } } },
            { importMap: { url, json: { imports: {} } } }],
        ['调整数组顺序', { exportsConditions: ['preview', 'editor'] }, {}],
    ] as const)('%s后清理旧产物并写回可复用的配置', async (_, previous, current) => {
        await fs.writeJson(version, { ...record, config: { ...config, ...previous } });
        const next = { ...record, config: { ...config, ...current } };
        expect(await validate(next, version, targets, logger)).toBe(false);
        expect(await fs.pathExists(chunk)).toBe(false);
        expect(await fs.readJson(version)).toEqual(next);
        expect(await validate(next, version, targets, logger)).toBe(true);
    });
});
