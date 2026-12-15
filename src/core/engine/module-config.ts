import { cloneDeep } from 'lodash';
import { deepMerge } from '../configuration/script/utils';
import type { IEngineProjectConfig } from './@types/config';
import {
    CUSTOM_PIPELINE_MODULE,
    deriveGraphicsConfigFromCustomPipeline,
    deriveGraphicsConfigFromModules,
    ensureCustomPipelineMacroConfig,
    hasOwnConfigKey,
    mergeGraphicsConfigWithModules,
    normalizeIncludeModulesWithGraphics,
} from './graphics-config';

/** Node startup and preview reload must resolve the same module selection. */
export function resolveEngineConfig(defaults: Partial<IEngineProjectConfig> | undefined, project: Partial<IEngineProjectConfig> = {}): IEngineProjectConfig {
    const config: IEngineProjectConfig = cloneDeep(deepMerge(defaults, project));
    const key = config.globalConfigKey || Object.keys(config.configs ?? {})[0];
    const selected = config.configs?.[key];
    if (selected) {
        if (!hasOwnConfigKey(project, 'includeModules')) config.includeModules = selected.includeModules;
        if (!hasOwnConfigKey(project, 'flags')) config.flags = selected.flags;
        if (!hasOwnConfigKey(project, 'noDeprecatedFeatures')) config.noDeprecatedFeatures = selected.noDeprecatedFeatures;
    }
    config.macroConfig = ensureCustomPipelineMacroConfig(config.macroConfig);
    if (hasOwnConfigKey(project, 'graphics') || hasOwnConfigKey(project, 'customPipeline')) {
        config.graphics = hasOwnConfigKey(project, 'graphics')
            ? mergeGraphicsConfigWithModules(config.includeModules, project.graphics)
            : deriveGraphicsConfigFromCustomPipeline(project.customPipeline, config.includeModules);
        config.includeModules = normalizeIncludeModulesWithGraphics(config.includeModules, config.graphics);
    } else {
        config.graphics = deriveGraphicsConfigFromModules(config.includeModules);
    }
    config.customPipeline = config.graphics.pipeline === CUSTOM_PIPELINE_MODULE;
    return config;
}
