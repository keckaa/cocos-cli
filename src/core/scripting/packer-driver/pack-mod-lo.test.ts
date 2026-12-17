import fs from 'fs-extra';
import { tmpdir } from 'node:os';
import { join, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { ModLo } from '@cocos/creator-programming-mod-lo/lib/mod-lo';
import { QuickPack } from '@cocos/creator-programming-quick-pack/lib/quick-pack';
import { PackModLo } from './pack-mod-lo';

describe('QuickPack 单轮相对导入解析', () => {
    let root: string;
    let loader: PackModLo;
    const url = (name: string) => pathToFileURL(join(root, name));
    const resolve = (from: string, request: string) => loader.resolve(request, url(from), 'esm');

    beforeEach(async () => {
        root = await fs.realpath(await fs.mkdtemp(join(tmpdir(), '脚本 解析-')));
        await fs.outputFile(join(root, 'assets/shared.ts'), 'export const x = 1;');
        loader = new PackModLo({ _compressUUID: uuid => uuid });
        loader.setAssetPrefixes([url('assets' + sep).href]);
    });

    afterEach(async () => {
        jest.restoreAllMocks();
        await fs.remove(root);
    });

    it('同轮只解析一次，加载磁盘缓存后仍能识别优先级更高的同名文件', async () => {
        await fs.outputFile(join(root, 'assets/a.ts'), "import './shared';");
        await fs.outputFile(join(root, 'assets/sub/b.ts'), "import '../shared';");
        await fs.move(join(root, 'assets/shared.ts'), join(root, 'assets/shared/index.ts'));
        const entries = ['assets/a.ts', 'assets/sub/b.ts'].map(name => url(name).href);
        const spy = jest.spyOn(ModLo.prototype, 'resolve');
        const build = async (dependency: string) => {
            const pack = new QuickPack({ modLo: loader, origin: root, workspace: join(root, 'cache') });
            await pack.loadCache();
            spy.mockClear();
            const { depsGraph } = await loader.withResolutionCache(() => pack.build(entries, { cleanResolution: true }));
            for (const entry of entries) {
                expect(depsGraph[entry]).toEqual([url(dependency).href]);
            }
            expect(spy.mock.calls.filter(([request]) => request.endsWith('/shared'))).toHaveLength(1);
        };
        await build('assets/shared/index.ts');
        await fs.outputFile(join(root, 'assets/shared.ts'), '');
        await build('assets/shared.ts');
    });

    it('失败后释放缓存，缺失文件恢复后可以立即重试', async () => {
        const lookup = () => resolve('assets/a.ts', './shared');
        await expect(loader.withResolutionCache(async () => {
            lookup();
            throw new Error('link failed');
        })).rejects.toThrow('link failed');
        await fs.remove(join(root, 'assets/shared.ts'));
        expect(lookup).toThrow();
        await loader.withResolutionCache(async () => {
            expect(lookup).toThrow();
            await fs.outputFile(join(root, 'assets/shared.ts'), '');
            expect(lookup()).toMatchObject({ url: { href: url('assets/shared.ts').href } });
        });
    });

    it('资源目录外或非 TS 导入方不沿用资源脚本的扩展名补全', async () => {
        await loader.withResolutionCache(async () => {
            resolve('assets/a.ts', './shared');
            expect(() => resolve('outside.ts', './assets/shared')).toThrow();
            expect(() => resolve('assets/b.js', './shared')).toThrow();
        });
    });

    it('不同作用域按各自的映射解析同一请求', async () => {
        await fs.outputFile(join(root, 'assets/other.ts'), '');
        loader.setImportMap({ scopes: {
            [url('assets/b.ts').href]: { [url('assets/shared').href]: url('assets/other.ts').href },
        } }, url('import-map.json'));
        await loader.withResolutionCache(async () => {
            resolve('assets/a.ts', './shared');
            expect(resolve('assets/b.ts', './shared')).toMatchObject({ url: { href: url('assets/other.ts').href } });
        });
    });

    it('同一 URL 的另一种写法仍按原始请求匹配外部模块', async () => {
        loader.setExternals(['../shared']);
        await loader.withResolutionCache(async () => {
            expect(resolve('assets/a.ts', './shared').isExternal).toBe(false);
            expect(resolve('assets/sub/b.ts', '../shared').isExternal).toBe(true);
        });
    });

    it('导入限制仍检查每个导入方', async () => {
        loader = new PackModLo({
            _compressUUID: uuid => uuid,
            importRestrictions: [{ importerPatterns: ['**/b.ts'], banSourcePatterns: ['**/shared.ts'] }],
        });
        loader.setAssetPrefixes([url('assets' + sep).href]);
        await loader.withResolutionCache(async () => {
            resolve('assets/a.ts', './shared');
            expect(() => resolve('assets/b.ts', './shared')).toThrow('Cannot import');
        });
    });
});
