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

// The caller can validate an installation before changing either configuration.
async function engineStatus(directory: string, project: string | undefined, all: boolean,
    { prepare = false, ifSelected = false, migrate = false } = {}) {
    const root = realpathSync(directory);
    const projectRoot = project && realpathSync(project);
    const config = projectRoot ? readProject(projectRoot) : {};
    const info = { root, version: REQUIRED_ENGINE_VERSION, creator: creatorSelection(homedir(), root), projectRoot, target: all ? 'all' : 'editor' };
    // This guard protects the JavaScript cache. A different native engine must not
    // prevent existing JS-only installations from preparing their selected bundle.
    const readOnly = ifSelected && !info.creator.javascriptMatches;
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
        : await runEngineBuild(root, !all, features, prepare, migrate);
    const artifacts = before ?? inspectArtifacts(out, all);
    if (!artifacts.digest) return { ...info, ...artifacts, detail: build.detail ?? build.reason };
    const maps = await Promise.all([readMap(), readMap(true)]);
    const mappingDigest = canonicalEnvironmentDigest(maps);
    const engineRuntimeDigest = editorRuntimeDigest(editorFilesDigest(root, artifacts.editorDigest(editorBundle)), maps[0]);
    return { ...info, sourceDigest: engineSourceDigest(root), artifactsDigest: artifacts.digest, mappingDigest, engineRuntimeDigest, ...build };
}

// Validate both targets and runtime maps before either configuration points at this directory.
export function prepareInstallation(root: string) {
    return engineStatus(root, undefined, true, { prepare: true, migrate: true });
}

export async function checkEngine(workspace: string, project?: string, all = false) {
    return engineStatus(resolveEngineRoot(workspace), project, all);
}

export async function prepareEngine(workspace: string, project?: string, all = false, ifSelected = false) {
    return engineStatus(resolveEngineRoot(workspace), project, all, {
        prepare: true, ifSelected, migrate: ifSelected && process.env.COCOS_CLI_MIGRATE_ENGINE === '1',
    });
}
