import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { StatsQuery } from '@cocos/ccbuild';
import type { IModuleConfig } from '../src/core/engine/@types/modules';
import { engineImportMap } from '../src/core/engine/engine-import-map';
import { ENGINE_EDITOR_DIR } from '../src/engine-root';

const root = mkdtempSync(join(tmpdir(), '共用 引擎-'));
const dir = join(root, ENGINE_EDITOR_DIR);
const partial = join(dir, 'partial-import-map.json');
const shared = join(dir, 'import-map.json');
const base = { imports: { cc: 'q-bundled:///virtual/cc.js', lib: './external/%2540lib.js' } };
const key = 'q-bundled:///fs/spine/version.js';
const modules = {
    envLimitModule: { native: { envList: ['NATIVE'], fallback: 'web' } },
    features: { animation: { flags: { USE_EXTRA: {} } } },
} as unknown as IModuleConfig;
const stats = {
    path: root,
    getFeatures: () => ['base', 'animation', 'spine-3.8', 'spine-4.2', 'native'],
    constantManager: {
        genCCEnvConstants: () => ({ HTML5: true }),
        genBuildTimeConstants: () => ({}),
    },
    getIntrinsicFlagsOfFeatures: (features: string[]) => Object.fromEntries(features.map(id => [id, true])),
    evaluateModuleOverrides: ({ buildTimeConstants: flags }: any) => ({
        [join(root, 'spine', 'version.ts')]: join(root, 'spine', flags['spine-4.2'] ? '4.2.ts' : '3.8.ts'),
        'pal/audio': join(root, '有 空格', flags.web ? 'web.ts' : 'other.ts'),
        ...(flags.USE_EXTRA ? { extra: join(root, 'extra.ts') } : {}),
    }),
} as unknown as StatsQuery;

beforeEach(() => {
    mkdirSync(dir, { recursive: true });
    writeFileSync(partial, JSON.stringify(base));
    writeFileSync(shared, 'unrelated Creator project');
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

test('parallel projects select different implementations without modifying either shared file', async () => {
    const [a, b] = await Promise.all(['3.8', '4.2'].map(version =>
        engineImportMap(stats, { includeModules: ['spine-' + version] }, modules)));
    expect(a.imports[key]).toBe('q-bundled:///fs/spine/3.8.js');
    expect(b.imports[key]).toBe('q-bundled:///fs/spine/4.2.js');
    expect(a.imports.lib).toBe(base.imports.lib);
    expect(b.imports['pal/audio']).toBe('q-bundled:///fs/%E6%9C%89%20%E7%A9%BA%E6%A0%BC/web.js');
    expect(readFileSync(shared, 'utf8')).toBe('unrelated Creator project');
    expect(JSON.parse(readFileSync(partial, 'utf8'))).toEqual(base);
});

test('editor uses shipped features while game preview applies only active feature flags', async () => {
    const config = { includeModules: [], flags: { USE_EXTRA: true } };
    const editor = await engineImportMap(stats, config, modules);
    const game = await engineImportMap(stats, config, modules, true);
    expect(editor.imports.extra).toBe('q-bundled:///fs/extra.js');
    expect(game.imports.extra).toBeUndefined();
    expect(config.includeModules).toEqual([]);
    const enabled = await engineImportMap(stats, { ...config, includeModules: ['animation'] }, modules, true);
    expect(enabled.imports.extra).toEqual(editor.imports.extra);
});

test('a missing base map never falls back to the last Creator project', async () => {
    rmSync(partial);
    await expect(engineImportMap(stats, { includeModules: [] }, modules)).rejects.toMatchObject({ code: 'ENOENT' });
});
