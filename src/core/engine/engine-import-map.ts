import type { StatsQuery } from '@cocos/ccbuild';
import { readFile } from 'node:fs/promises';
import { isAbsolute, join, relative, sep } from 'node:path';
import { ENGINE_EDITOR_DIR } from '../../engine-root';
import type { IEngineModuleConfig } from './@types/config';
import type { IModuleConfig } from './@types/modules';
import type { ImportMapWithImports } from '../builder/@types/protected/import-map';

// QuickCompiler's named SystemJS bundles use root-relative, URL-encoded file IDs.
// Bare specifiers such as pal/audio are virtual and must stay untouched.
function moduleId(root: string, file: string): string {
    if (!isAbsolute(file)) return file;
    const path = relative(root, file);
    if (isAbsolute(path) || path === '..' || path.startsWith('..' + sep)) {
        throw new Error(`引擎模块超出根目录 ${file}`);
    }
    return 'q-bundled:///fs/' + path.replace(/\.(ts|json)$/i, '.js').split(sep).map(encodeURIComponent).join('/');
}

export function filterEngineModules(features: string[], limits: IModuleConfig['envLimitModule'], env: StatsQuery.ConstantManager.CCEnvConstants) {
    for (const [id, { envList, fallback }] of Object.entries(limits)) {
        const index = features.indexOf(id);
        if (index >= 0 && !envList.some(key => env[key as keyof typeof env])) {
            features.splice(index, 1, ...(fallback ? [fallback] : []));
        }
    }
    return features;
}

// Creator's editor ships all supported features, with one Spine implementation.
export function editorFeatures(stats: StatsQuery, config: IEngineModuleConfig, modules: IModuleConfig) {
    const editor = stats.getFeatures().filter(id => !id.startsWith('spine-'));
    editor.push(config.includeModules.find(id => id.startsWith('spine-')) ?? 'spine-3.8');
    const env = stats.constantManager.genCCEnvConstants({ mode: 'EDITOR', platform: 'HTML5', flags: { DEBUG: true } });
    return filterEngineModules(editor, modules.envLimitModule, env);
}

// buildImportMap writes into the target directory. Use the same ccbuild rules
// in memory so multiple projects can read one immutable Editor bundle.
export async function engineImportMap(
    stats: StatsQuery, config: IEngineModuleConfig, modules: IModuleConfig, preview = false,
): Promise<ImportMapWithImports> {
    const file = join(stats.path, ENGINE_EDITOR_DIR, 'partial-import-map.json');
    const map: ImportMapWithImports = JSON.parse(await readFile(file, 'utf8'));
    if (!map.imports?.cc) throw new Error(`引擎基础映射缺少 cc 入口 ${file}`);

    const platform = 'HTML5';
    const mode = 'PREVIEW';
    const flags = { DEBUG: true };
    const features = preview ? config.includeModules : editorFeatures(stats, config, modules);
    const buildTimeConstants: Record<string, boolean | number | string> = {
        ...stats.constantManager.genBuildTimeConstants({ mode, platform, flags }),
        ...stats.getIntrinsicFlagsOfFeatures(features),
    };
    // CLI stores feature flags flat. Only apply flags declared by active features.
    for (const id of features) {
        const feature = modules.features[id];
        if (!feature || 'options' in feature) continue;
        for (const key of Object.keys(feature.flags ?? {})) {
            if (config.flags?.[key] !== undefined) buildTimeConstants[key] = config.flags[key];
        }
    }
    const overrides = stats.evaluateModuleOverrides({ mode, platform, buildTimeConstants });
    for (const [from, to] of Object.entries(overrides)) {
        map.imports[moduleId(stats.path, from)] = moduleId(stats.path, to);
    }
    return map;
}
