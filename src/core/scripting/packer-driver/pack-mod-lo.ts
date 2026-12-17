import { URL } from 'node:url';
import { ImportMap, ModLo, ModLoOptions, ModuleType, ResolveResult } from '@cocos/creator-programming-mod-lo/lib/mod-lo';

/** QuickPack 会对各导入方分别调用 resolve，只在当前目标的一轮链接中合并重复请求。 */
export class PackModLo extends ModLo {
    private resolutions?: Map<string, ResolveResult>;
    private assetRoots: string[] = [];
    private scoped = false;
    private readonly restricted: boolean;
    private readonly externalRequests = new Set<string>();

    constructor(options: ModLoOptions) {
        super(options);
        this.restricted = !!options.importRestrictions?.length;
    }

    override setAssetPrefixes(prefixes: string[]) {
        super.setAssetPrefixes(prefixes);
        this.assetRoots = prefixes;
    }

    override setImportMap(map: ImportMap, url: URL) {
        super.setImportMap(map, url);
        this.scoped = !!map.scopes;
    }

    override setExternals(externals: string[]) {
        super.setExternals(externals);
        externals.forEach(value => this.externalRequests.add(value));
    }

    async withResolutionCache<T>(link: () => Promise<T>): Promise<T> {
        if (this.scoped || this.restricted) {
            return link();
        }
        this.resolutions = new Map();
        try {
            return await link();
        } finally {
            this.resolutions = undefined;
        }
    }

    override resolve(specifier: string, from?: URL, fromType?: ModuleType): ResolveResult {
        // 省略扩展名的规则取决于导入方是否为资源内的 TS。作用域、导入限制和
        // 外部模块还依赖导入方或原始请求，不能仅凭规范化后的 URL 复用。
        const cache = this.resolutions;
        if (!cache || fromType !== 'esm' || from?.protocol !== 'file:' || !from.pathname.endsWith('.ts')
            || !(specifier.startsWith('./') || specifier.startsWith('../'))
            || from.search || this.externalRequests.has(specifier)
            || !this.assetRoots.some(root => from.href.startsWith(root))) {
            return super.resolve(specifier, from, fromType);
        }
        const key = new URL(specifier, from).href;
        const cached = cache.get(key);
        if (cached) {
            return cached;
        }
        const result = super.resolve(specifier, from, fromType);
        cache.set(key, result);
        return result;
    }
}
