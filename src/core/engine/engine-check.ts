import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { gt } from 'semver';
import { engineDevDir, REQUIRED_ENGINE_VERSION, resolveEngineRoot } from '../../engine-root';
import { canonicalEnvironmentDigest, engineSourceDigest } from '../../mcp/environment-identity';
import { ConfigurationManager } from '../configuration/script/manager';
import { inspectProjectMaps } from './index';
import { checkEngineBuild } from './compile-process';
import { inspectArtifacts } from './compile-worker';

const { resolveJavascriptEngine } = require('../../../workflow/resolve-engine.js');

function creatorSelection(root: string) {
    try {
        const selected = resolveJavascriptEngine(homedir());
        return { path: selected, matches: existsSync(selected) && realpathSync(selected) === root };
    } catch (error) {
        return { error: (error as Error).message };
    }
}

function readProject(project: string) {
    const version = JSON.parse(readFileSync(join(project, 'package.json'), 'utf8')).creator?.version;
    if (version !== REQUIRED_ENGINE_VERSION) throw new Error(`工程 Creator 版本为 ${version ?? '未知'}，需要 ${REQUIRED_ENGINE_VERSION}`);
    const file = join(project, 'settings', ConfigurationManager.name);
    if (existsSync(join(project, ConfigurationManager.name)) || !existsSync(file)) return null;
    const config = JSON.parse(readFileSync(file, 'utf8'));
    if (!config.version || gt(ConfigurationManager.VERSION, config.version)) return null;
    return config.engine ?? {};
}

/** Inspect on demand, never initialize the project or execute a bundle. */
export async function checkEngine(workspace: string, project?: string, all = false) {
    const root = realpathSync(resolveEngineRoot(workspace));
    const selection = creatorSelection(root);
    const projectRoot = project && realpathSync(project);
    const config = projectRoot ? readProject(projectRoot) : {};
    const info = { root, version: REQUIRED_ENGINE_VERSION, creator: selection, projectRoot, target: all ? 'all' : 'editor' };
    const artifacts = inspectArtifacts(engineDevDir(root), all);
    if (!artifacts.digest) return { ...info, ...artifacts };
    const disk = { ...info, sourceDigest: engineSourceDigest(root), artifactsDigest: artifacts.digest };
    if (!config) return { ...disk, state: 'unverified', reason: 'project-migration-required' };
    const { maps, features } = await inspectProjectMaps(root, config);
    const mappingDigest = canonicalEnvironmentDigest(maps);
    const build = await checkEngineBuild(root, !all, features);
    return { ...disk, mappingDigest, ...build };
}
