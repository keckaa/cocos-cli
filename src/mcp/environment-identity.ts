import { createHash } from 'crypto';
import { execFileSync } from 'child_process';
import { lstatSync, readdirSync, readFileSync, readlinkSync, realpathSync } from 'fs';
import { isAbsolute, join, relative, sep } from 'path';

export interface ExternalSnapshotEnvironment {
    engineRoot: string;
    engineVersion: string;
    engineDigest: string;
    engineRuntimeDigest: string;
    assetImportDefaultsSha256: string | null;
    runtimeDigest: string;
}
function canonicalJson(value: unknown): string {
    if (value === null || typeof value !== 'object') return JSON.stringify(value);
    if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
    const record = value as Record<string, unknown>;
    return `{${Object.keys(record).sort().map(key => `${JSON.stringify(key)}:${canonicalJson(record[key])}`).join(',')}}`;
}
export function canonicalEnvironmentDigest(value: unknown): string {
    return createHash('sha256').update(canonicalJson(value)).digest('hex');
}

/** Matches devkit's fixed engine inventory, including its versioned editor-meta proof. */
export function engineSourceDigest(engineRoot: string): string {
    engineRoot = realpathSync(engineRoot);
    const excluded = new Set(['.git', 'node_modules', 'bin', 'native', 'tests', '.cache', 'temp', 'editor/library', 'editor/temp']);
    let files: Array<{ path: string; size: number; sha256: string }> = [];
    const visit = (directory: string): void => {
        for (const name of readdirSync(directory).sort()) {
            const file = join(directory, name);
            const pathname = relative(engineRoot, file).split(sep).join('/');
            if (excluded.has(pathname)) continue;
            const stat = lstatSync(file);
            if (stat.isSymbolicLink()) {
                const real = realpathSync(file), target = relative(engineRoot, real);
                if (target === '..' || target.startsWith(`..${sep}`) || isAbsolute(target)) throw new Error('Engine identity refuses a linked path outside its root');
                const bytes = Buffer.from(`symlink:${readlinkSync(file)}`);
                files.push({ path: pathname, size: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') });
            } else if (stat.isDirectory()) {
                // Gradle writes project caches beside real build scripts and gradle/wrapper inputs.
                if (name === '.gradle' && pathname.startsWith('templates/')) continue;
                visit(file);
            } else if (stat.isFile()) {
                const bytes = readFileSync(file);
                files.push({ path: pathname, size: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') });
            } else throw new Error('Engine identity contains a non-regular input');
        }
    };
    visit(engineRoot);
    const editorMetadata = files.filter(file => file.path.startsWith('editor/assets/') && file.path.endsWith('.meta'));
    let editorMetaSource: string | null = null;
    if (editorMetadata.length) {
        try {
            const tree = execFileSync('git', ['ls-tree', '-rz', 'HEAD', '--', 'editor/assets'], { cwd: engineRoot, maxBuffer: 16 * 1024 * 1024, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
            editorMetaSource = tree.split('\0').filter(line => line.endsWith('.meta')).join('\n');
            if (!editorMetaSource) throw new Error('Engine tree has no versioned editor metadata');
            files = files.filter(file => !file.path.startsWith('editor/assets/') || !file.path.endsWith('.meta'));
        } catch { editorMetaSource = null; }
    }
    return canonicalEnvironmentDigest({ files, editorMetaSource, editorMetaPaths: editorMetadata.map(file => file.path) });
}

export function externalSnapshotEnvironmentDigest(environment: ExternalSnapshotEnvironment): string {
    return canonicalEnvironmentDigest({ schemaVersion: 2, ...environment });
}
