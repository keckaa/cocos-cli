const mockGetModules = jest.fn();
const mockGetImportMap = jest.fn();
const mockGetGameConfig = jest.fn();
const mockGetConfigPath = jest.fn();
const mockPathExists = jest.fn();
const mockReadJSON = jest.fn();
const mockStat = jest.fn();
const mockQueryAssetInfo = jest.fn();
const mockScripting = {
    projectPath: '/project',
    getPackerDriverLoaderContext: jest.fn(),
};

jest.mock('../../engine', () => ({
    Engine: {
        getConfig: () => ({ includeModules: mockGetModules() }),
        getImportMap: mockGetImportMap,
        getGameConfig: mockGetGameConfig,
    },
}));

jest.mock('../../configuration', () => ({
    configurationManager: {
        getConfigPath: mockGetConfigPath,
    },
}));

jest.mock('../../assets', () => ({
    assetManager: {
        queryAssetInfo: mockQueryAssetInfo,
    },
    assetDBManager: {
        assetDBInfo: {},
    },
}));

jest.mock('../../scripting', () => ({
    __esModule: true,
    default: mockScripting,
}));

jest.mock('fs-extra', () => ({
    pathExists: mockPathExists,
    readJSON: mockReadJSON,
    stat: mockStat,
    readFile: jest.fn(),
}));

jest.mock('@cocos/module-system', () => ({ build: jest.fn() }));

import { build } from '@cocos/module-system';
import { ProgrammingFacet } from '../../scripting/programming/Facet';
import { scriptingRoutes } from '../scripting-routes';
import { join } from 'path';
import { GlobalPaths } from '../../../global';

describe('preview scripting routes', () => {
    beforeEach(() => {
        jest.clearAllMocks();
        mockScripting.projectPath = '/project';
        mockGetModules.mockReturnValue(['base', 'custom-pipeline']);
        mockGetGameConfig.mockResolvedValue({
            overrideSettings: {
                rendering: {
                    customPipeline: false,
                },
            },
        });
        mockGetConfigPath.mockResolvedValue('E:/project/settings/cocos.config.json');
        mockPathExists.mockResolvedValue(true);
        mockQueryAssetInfo.mockReturnValue(null);
    });

    it('shares the CLI loader across projects without building SystemJS during script initialization', async () => {
        const engine = { root: 'engine', distRoot: 'editor', baseUrl: '/scripting/engine', features: [] };
        for (const project of ['project A', '工程 B']) {
            mockScripting.getPackerDriverLoaderContext.mockReturnValueOnce({ workspace: project });
            const facet = await ProgrammingFacet.create(engine, project);
            expect(facet.systemJsHomeDir).toBe(join(GlobalPaths.workspace, 'dist/preview/systemjs'));
            expect(facet.systemJsIndexFile).toBe('system.js');
            expect(facet.packImportMapURL).toBeDefined();
        }
        expect(build).not.toHaveBeenCalled();
    });

    it.each([
        ['system.js', 'dist/preview/systemjs/system.js'],
        ['system.js.map', 'dist/preview/systemjs/system.js.map'],
        ['extras/named-register.js', 'node_modules/@cocos/systemjs/dist/extras/named-register.js'],
    ])('serves %s without initializing project scripts', async (file, target) => {
        const path = '/scripting/systemjs/' + file;
        const route = scriptingRoutes.find(({ url }) => url instanceof RegExp && url.test(path));
        const res = { sendFile: jest.fn() };
        mockStat.mockResolvedValueOnce({ isFile: () => true });
        await route!.handler({ path } as any, res as any, jest.fn());
        expect(res.sendFile).toHaveBeenCalledWith(join(GlobalPaths.workspace, target));
    });

    it('serves userland custom macro module from project temp programming output', async () => {
        const route = scriptingRoutes.find((item) => item.url === '/userland/macro');
        const next = jest.fn();
        const res = {
            setHeader: jest.fn(),
            sendFile: jest.fn(),
        };

        expect(route).toBeDefined();

        await route!.handler({} as any, res as any, next);

        expect(res.setHeader).toHaveBeenCalledWith('Content-Type', 'application/javascript; charset=utf-8');
        expect(res.sendFile).toHaveBeenCalledWith(join(mockScripting.projectPath, 'temp', 'programming', 'custom-macro.js'));
        expect(next).not.toHaveBeenCalled();
    });

    it('passes userland custom macro requests through when the generated file is missing', async () => {
        mockPathExists.mockResolvedValueOnce(false);
        const route = scriptingRoutes.find((item) => item.url === '/userland/macro');
        const next = jest.fn();
        const res = {
            setHeader: jest.fn(),
            sendFile: jest.fn(),
        };

        expect(route).toBeDefined();

        await route!.handler({} as any, res as any, next);

        expect(res.sendFile).not.toHaveBeenCalled();
        expect(next).toHaveBeenCalledWith();
    });

    it.each(['1', undefined])('serves the selected project map instead of the last shared map (preview=%s)', async preview => {
        const path = '/scripting/engine-dist/import-map.json';
        const route = scriptingRoutes.find(({ url }) => url instanceof RegExp && url.test(path));
        const selected = { includeModules: ['spine-4.2'], flags: { LOAD_SPINE_MANUALLY: true } };
        mockReadJSON.mockResolvedValue({ engine: { globalConfigKey: 'b', configs: {
            a: { includeModules: ['spine-3.8'] }, b: selected,
        } } });
        const map = { imports: { cc: 'q-bundled:///virtual/cc.js' } };
        mockGetImportMap.mockResolvedValue(map);
        const res = { json: jest.fn(), sendFile: jest.fn() };
        await route!.handler({ path, query: { preview } } as any, res as any, jest.fn());
        expect(mockGetImportMap).toHaveBeenCalledWith(selected, preview === '1');
        expect(res.json).toHaveBeenCalledWith(map);
        expect(res.sendFile).not.toHaveBeenCalled();
    });

    it('normalizes disk graphics settings when serving engine modules', async () => {
        mockReadJSON.mockResolvedValue({
            engine: {
                globalConfigKey: 'default',
                configs: {
                    default: {
                        includeModules: ['base', 'custom-pipeline', 'custom-pipeline-post-process'],
                    },
                },
                graphics: {
                    pipeline: 'legacy-pipeline',
                    'custom-pipeline-post-process': true,
                },
            },
        });
        const route = scriptingRoutes.find((item) => item.url === '/scripting/engine/modules');
        const res = {
            json: jest.fn(),
        };

        expect(route).toBeDefined();

        await route!.handler({} as any, res as any, jest.fn());

        expect(res.json).toHaveBeenCalledWith(['base', 'legacy-pipeline']);
    });

    it('falls back to cached engine modules when disk config cannot be read', async () => {
        const debugSpy = jest.spyOn(console, 'debug').mockImplementation();
        mockGetModules.mockReturnValue(['base', 'physics-builtin']);
        mockReadJSON.mockRejectedValue(new Error('broken config'));
        const route = scriptingRoutes.find((item) => item.url === '/scripting/engine/modules');
        const res = {
            json: jest.fn(),
        };

        expect(route).toBeDefined();

        await route!.handler({} as any, res as any, jest.fn());

        expect(res.json).toHaveBeenCalledWith(['base', 'physics-builtin']);
        debugSpy.mockRestore();
    });

    it('normalizes disk graphics settings when serving game config', async () => {
        mockReadJSON.mockResolvedValue({
            engine: {
                globalConfigKey: 'default',
                configs: {
                    default: {
                        includeModules: ['base', 'custom-pipeline'],
                    },
                },
            },
        });
        const route = scriptingRoutes.find((item) => item.url === '/scripting/engine/game-config');
        const req = {
            protocol: 'http',
            get: jest.fn().mockReturnValue('localhost:7456'),
        };
        const res = {
            json: jest.fn(),
        };

        expect(route).toBeDefined();

        await route!.handler(req as any, res as any, jest.fn());

        expect(mockGetGameConfig).toHaveBeenCalledWith(
            'http://localhost:7456',
            'http://localhost:7456/scripting/asset-library',
            'http://localhost:7456/scripting/asset-library',
        );
        expect(res.json).toHaveBeenCalledWith({
            overrideSettings: {
                rendering: {
                    customPipeline: true,
                    effectSettingsPath: 'http://localhost:7456/scripting/engine/effect-settings',
                },
            },
        });
    });

    it('serves explicit asset-library requests by uuid', async () => {
        const uuid = '45e7c0c8-2699-4912-b45f-d42bb8384189';
        mockQueryAssetInfo.mockReturnValue({
            library: {
                '.json': 'E:/project/library/45/45e7c0c8-2699-4912-b45f-d42bb8384189.json',
            },
        });
        const url = `/scripting/asset-library/${uuid.slice(0, 2)}/${uuid}.json`;
        const route = scriptingRoutes.find((item) => item.url instanceof RegExp && item.url.test(url));
        const req = {
            path: url,
        };
        const res = {
            set: jest.fn(),
            sendFile: jest.fn(),
        };

        expect(route).toBeDefined();

        await route!.handler(req as any, res as any, jest.fn());

        expect(res.set).toHaveBeenCalledWith('Cache-Control', 'no-store');
        expect(res.sendFile).toHaveBeenCalledWith(
            'E:/project/library/45/45e7c0c8-2699-4912-b45f-d42bb8384189.json',
            { dotfiles: 'allow' },
        );
    });

    it('serves explicit asset-library requests for files stored under a uuid directory', async () => {
        const uuid = '0835f102-5471-47a3-9a76-01c07ac9cdb2';
        mockQueryAssetInfo.mockReturnValue({
            library: {
                'OpenSans-Regular.ttf': 'E:/engine/editor/library/08/0835f102-5471-47a3-9a76-01c07ac9cdb2/OpenSans-Regular.ttf',
            },
        });
        const url = `/scripting/asset-library/${uuid.slice(0, 2)}/${uuid}/OpenSans-Regular.ttf`;
        const route = scriptingRoutes.find((item) => item.url instanceof RegExp && item.url.test(url));
        const req = {
            path: url,
        };
        const res = {
            set: jest.fn(),
            sendFile: jest.fn(),
        };

        expect(route).toBeDefined();

        await route!.handler(req as any, res as any, jest.fn());

        expect(res.set).toHaveBeenCalledWith('Cache-Control', 'no-store');
        expect(res.sendFile).toHaveBeenCalledWith(
            'E:/engine/editor/library/08/0835f102-5471-47a3-9a76-01c07ac9cdb2/OpenSans-Regular.ttf',
            { dotfiles: 'allow' },
        );

        const otherUuid = 'b5475517-23b9-4873-bc1a-968d96616081';
        expect((route!.url as RegExp).test(
            `/scripting/asset-library/${otherUuid.slice(0, 2)}/${otherUuid}/OpenSans-Bold.ttf`,
        )).toBe(true);
    });

    it('does not match nested or traversing asset-library file requests', () => {
        const uuid = '0835f102-5471-47a3-9a76-01c07ac9cdb2';
        const url = `/scripting/asset-library/${uuid.slice(0, 2)}/${uuid}/OpenSans-Regular.ttf`;
        const route = scriptingRoutes.find((item) => item.url instanceof RegExp && item.url.test(url));

        expect(route).toBeDefined();
        expect((route!.url as RegExp).test(`/scripting/asset-library/${uuid.slice(0, 2)}/${uuid}/fonts/OpenSans-Regular.ttf`)).toBe(false);
        expect((route!.url as RegExp).test(`/scripting/asset-library/${uuid.slice(0, 2)}/${uuid}/../OpenSans-Regular.ttf`)).toBe(false);
    });

    it('does not match implicit root library asset requests', () => {
        const uuid = '45e7c0c8-2699-4912-b45f-d42bb8384189';
        const route = scriptingRoutes.find((item) => item.url instanceof RegExp && item.url.test(`/${uuid.slice(0, 2)}/${uuid}.json`));

        expect(route).toBeUndefined();
    });
});
