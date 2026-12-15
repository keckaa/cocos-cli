import { existsSync, readFileSync } from 'fs';
import { dirname, join, resolve } from 'path';
import Module from 'module';

// Both inspection and preload must select the same adapter for each entry.
export function nodeAdapters(root: string) {
    function adapter(name: string, source: string) {
        const compiled = join(root, 'bin', '.editor', name);
        return existsSync(compiled) ? compiled : join(root, 'platforms', 'nodejs', source, 'index.js');
    }
    return { web: adapter('web-adapter.js', 'builtin'), engine: adapter('engine-adapter.js', 'engine') };
}

export interface IEngineLoader {
    import(id: string): Promise<unknown>;
}

const ModuleInternal = Module as typeof Module & {
    _resolveFilename(this: Module, request: string): void;
    _load(this: Module, request: string): void;
};

export interface EngineImportMap {
    imports: Record<string, string>;
}

const importMapRead = "JSON.parse(fs__default['default'].readFileSync(importMapFile, 'utf8'))";
const dollar = '$';
const virtualPrerequisiteAnchor = `applyImportMap(System, importMap, require${dollar}${dollar}7.pathToFileURL(importMapFile).href);`;
const virtualPrerequisiteHook = `
        const originalInstantiate = System.instantiate.bind(System);
        System.instantiate = function (url, parentUrl) {
            if (typeof url === 'string' && url.startsWith('virtual:///prerequisite-imports/')) {
                return Promise.resolve([[], function () {
                    return { setters: [], execute () {} };
                }]);
            }
            if (url.startsWith('q-bundled:///') && !System.registerRegistry[url]) {
                throw new Error('引擎主包缺少模块，请检查引擎版本与编译结果 ' + url);
            }
            return originalInstantiate(url, parentUrl);
        };

`;

// Keep the real filename as the base for the bundle and ./external URLs. Compile
// only this loader instance, without changing Node's global compilation hook.
function loadEditorLoader(engineDevPath: string, importMap?: EngineImportMap): IEngineLoader {
    const loaderPath = resolve(engineDevPath, 'editor', 'loader.js');
    let source = readFileSync(loaderPath, 'utf8');
    if (importMap) {
        if (!source.includes(importMapRead) || !source.includes(virtualPrerequisiteAnchor)) {
            throw new Error(`无法为当前工程设置引擎模块映射，请检查 Creator 3.8.8 加载器 ${loaderPath}`);
        }
        source = source.replace(importMapRead, 'projectImportMap');
    }
    if (!source.includes('virtual:///prerequisite-imports/')) {
        source = source.replace(virtualPrerequisiteAnchor, () => virtualPrerequisiteAnchor + virtualPrerequisiteHook);
    }
    // Use the same JS realm as the Node adapter (window, CC_CLI and EditorExtends).
    const loader = { exports: {} as { default: IEngineLoader } };
    const execute = new Function('exports', 'require', 'module', '__filename', '__dirname', 'projectImportMap', source);
    execute(loader.exports, Module.createRequire(loaderPath), loader, loaderPath, dirname(loaderPath), importMap);
    return loader.exports.default;
}

export class EngineLoader {
    static isEngineModule(request: string): boolean {
        return request === 'cc' || (request.startsWith('cc/') && !request.startsWith('cc/preload')) || request.startsWith('cce:/internal/');
    }

    private static engineModules: Record<string, any> = {};
    public static getEngineModuleById(id: string): any {
        return EngineLoader.engineModules[id];
    }

    private static loader: IEngineLoader | undefined;

    public static async init(engineDevPath: string, modules: string[], importMap?: EngineImportMap) {
        this.loader = loadEditorLoader(engineDevPath, importMap);
        await this.requiredModules(modules);

        const vendorResolveFilename = ModuleInternal._resolveFilename;
        ModuleInternal._resolveFilename = function (request: string) {
            if (EngineLoader.isEngineModule(request)) {
                return request;
            } else {
                // @ts-ignore

                return vendorResolveFilename.apply(this, arguments);
            }
        };

        const vendorLoad = ModuleInternal._load;
        ModuleInternal._load = function (request: string) {
            if (EngineLoader.isEngineModule(request)) {
                const module = EngineLoader.getEngineModuleById(request);
                if (module) {
                    return module;
                } else {
                    throw new Error(
                        `Can not load engine module: ${request}. Valid engine modules are: ${Object.keys(EngineLoader.engineModules).join(',')}`,
                    );
                }
            } else {
                // @ts-ignore

                return vendorLoad.apply(this, arguments);
            }
        };
    }

    public static async requiredModules(modules: string[]) {
        if (!this.loader) {
            throw new Error(`Failed to load engine module ${modules.join(',')}. ` + 'Loader has not been initialized. engineLoader.init.');
        }

        for (const module of modules) {
            try {
                EngineLoader.engineModules[module] = await this.loader!.import(module);
            } catch (e) {
                if (module === 'cc') throw e;
                console.error(`Failed to load engine module: ${module}  e: ${e}`);
            }
        }
    }

    public static async importModule(module: string) {
        if (!this.loader) {
            throw new Error(`Failed to load engine module ${module}. ` + 'Loader has not been initialized. engineLoader.init.');
        }

        return await this.loader.import(module);
    }
}
