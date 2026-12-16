import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { gt } from 'semver';
import { engineDevDir, REQUIRED_ENGINE_VERSION, resolveEngineRoot } from '../../engine-root';
import { canonicalEnvironmentDigest, engineSourceDigest } from '../../mcp/environment-identity';
import { ConfigurationManager } from '../configuration/script/manager';
import { inspectProjectMaps } from './index';
import { runEngineBuild } from './compile-process';
import { inspectArtifacts } from './compile-worker';
import { editorFilesDigest, editorRuntimeDigest } from './runtime-identity';

const { creatorSelection } = require('../../../workflow/resolve-engine.js');

function readProject(project: string) {
    const version = JSON.parse(readFileSync(join(project, 'package.json'), 'utf8')).creator?.version;
    if (version !== REQUIRED_ENGINE_VERSION) throw new Error(`工程 Creator 版本为 ${version ?? '未知'}，需要 ${REQUIRED_ENGINE_VERSION}`);
    const file = join(project, 'settings', ConfigurationManager.name);
    if (existsSync(join(project, ConfigurationManager.name)) || !existsSync(file)) return null;
    const config = JSON.parse(readFileSync(file, 'utf8'));
    if (!config.version || gt(ConfigurationManager.VERSION, config.version)) return null;
    return config.engine ?? {};
}

export async function projectEditorRuntime(root: string, project: string) {
    const config = readProject(project);
    if (!config) throw new Error('工程配置需要迁移，无法核实引擎模块映射');
    const { readMap } = await inspectProjectMaps(root, config);
    return editorRuntimeDigest(editorFilesDigest(root), await readMap());
}

/** Both commands leave project settings and Creator's selected engine untouched. */
async function engineStatus(workspace: string, project: string | undefined, all: boolean, prepare: boolean, ifSelected = false) {
    const root = realpathSync(resolveEngineRoot(workspace));
    const projectRoot = project && realpathSync(project);
    const config = projectRoot ? readProject(projectRoot) : {};
    const info = { root, version: REQUIRED_ENGINE_VERSION, creator: creatorSelection(homedir(), root), projectRoot, target: all ? 'all' : 'editor' };
    // Resolve once so the guard and the worker always refer to the same real directory.
    const readOnly = ifSelected && !info.creator.matches;
    const out = engineDevDir(root);
    // During a concurrent build the files may be temporarily absent. Only the
    // worker holding the engine lock can decide whether preparation is needed.
    const before = prepare && !readOnly ? undefined : inspectArtifacts(out, all);
    if (before && !before.digest) return { ...info, ...before };
    if (!config) {
        const disk = before && { sourceDigest: engineSourceDigest(root), artifactsDigest: before.digest };
        return { ...info, ...disk, state: 'unverified', reason: 'project-migration-required' };
    }
    const { readMap, features } = await inspectProjectMaps(root, config);
    const { editorBundle, ...build } = readOnly
        ? { state: 'unverified', reason: 'creator-selection-mismatch', detail: info.creator.error ?? info.creator.path }
        : await runEngineBuild(root, !all, features, prepare, ifSelected && process.env.COCOS_CLI_MIGRATE_ENGINE === '1');
    const artifacts = before ?? inspectArtifacts(out, all);
    if (!artifacts.digest) return { ...info, ...artifacts, detail: build.detail ?? build.reason };
    const maps = await Promise.all([readMap(), readMap(true)]);
    const mappingDigest = canonicalEnvironmentDigest(maps);
    const engineRuntimeDigest = editorRuntimeDigest(editorFilesDigest(root, artifacts.editorDigest(editorBundle)), maps[0]);
    return { ...info, sourceDigest: engineSourceDigest(root), artifactsDigest: artifacts.digest, mappingDigest, engineRuntimeDigest, ...build };
}

export function checkEngine(workspace: string, project?: string, all = false) {
    return engineStatus(workspace, project, all, false);
}

export function prepareEngine(workspace: string, project?: string, all = false, ifSelected = false) {
    return engineStatus(workspace, project, all, true, ifSelected);
}
