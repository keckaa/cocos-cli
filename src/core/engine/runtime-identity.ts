import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { relative, sep } from 'node:path';
import { nodeAdapters, type EngineImportMap } from 'cc/loader';
import { engineDevDir } from '../../engine-root';
import { canonicalEnvironmentDigest } from '../../mcp/environment-identity';
import { inspectArtifacts } from './compile-worker';

/** The Node runtime uses Editor even when the caller also inspects Preview. */
export function editorFilesDigest(root: string, editorDigest?: string) {
    const editor = editorDigest ?? inspectArtifacts(engineDevDir(root), false).editorDigest?.();
    if (!editor) throw new Error('无法核实引擎 Editor 运行产物');
    const adapters = Object.values(nodeAdapters(root)).map(file => ({
        path: relative(root, file).split(sep).join('/'),
        sha256: createHash('sha256').update(readFileSync(file)).digest('hex'),
    }));
    return canonicalEnvironmentDigest({ editor, adapters });
}

export function editorRuntimeDigest(filesDigest: string, importMap: EngineImportMap) {
    return canonicalEnvironmentDigest({ filesDigest, importMap });
}
