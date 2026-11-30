'use strict';

import { createHash } from 'crypto';
import { createReadStream } from 'fs';
import { lstat, readdir, realpath } from 'fs-extra';
import { isAbsolute, join, resolve } from 'path';

export interface ExternalSnapshotEntry {
    path: string;
    kind: 'file' | 'directory';
    sha256?: string;
    size?: number;
}

export interface ExternalSnapshotInput {
    schemaVersion: 1;
    projectRoot: string;
    environmentDigest: string;
    expectedSnapshotDigest: string;
    entries: ExternalSnapshotEntry[];
    allowedGeneratedMetadataPaths?: string[];
}

export interface ExternalSnapshotReceipt {
    snapshotDigest: string;
    inputSnapshotDigest: string;
    generation: number;
    verifiedAssetCount: number;
    counts: { added: number; changed: number; moved: number; removed: number; unchanged: number };
    scriptCompilation: 'not-performed';
    scriptRegistrationCount: number;
}

export function normalizeExternalSnapshotEntries(entries: readonly ExternalSnapshotEntry[]): ExternalSnapshotEntry[] {
    if (!Array.isArray(entries)) throw new Error('External snapshot entries must be an array');
    const paths = new Set<string>();
    return entries.map((entry) => {
        if (!entry || typeof entry.path !== 'string' || entry.path.includes('\\')
            || (entry.path !== 'assets.meta' && entry.path !== 'assets' && !entry.path.startsWith('assets/'))
            || entry.path.split('/').some((part) => !part || part === '.' || part === '..')
            || paths.has(entry.path)) throw new Error(`Invalid external snapshot path: ${entry?.path}`);
        paths.add(entry.path);
        if (entry.kind === 'directory') {
            if (entry.sha256 !== undefined || entry.size !== undefined || entry.path === 'assets.meta') {
                throw new Error(`Invalid external snapshot directory: ${entry.path}`);
            }
            return { path: entry.path, kind: entry.kind };
        }
        if (entry.kind !== 'file' || !/^[a-f0-9]{64}$/.test(entry.sha256 || '')
            || !Number.isSafeInteger(entry.size) || entry.size! < 0 || entry.path === 'assets') {
            throw new Error(`Invalid external snapshot file: ${entry.path}`);
        }
        return { path: entry.path, kind: entry.kind, sha256: entry.sha256, size: entry.size };
    }).sort((left, right) => left.path < right.path ? -1 : left.path > right.path ? 1 : 0);
}

export function externalSnapshotDigest(entries: readonly ExternalSnapshotEntry[]): string {
    return createHash('sha256').update(JSON.stringify({ schemaVersion: 1, entries: normalizeExternalSnapshotEntries(entries) })).digest('hex');
}

/** Hashes the complete source tree, including hidden files and sidecars. Never follows links. */
export async function collectExternalSnapshot(projectRoot: string): Promise<ExternalSnapshotEntry[]> {
    if (!isAbsolute(projectRoot) || await realpath(projectRoot) !== resolve(projectRoot)) {
        throw new Error('External snapshot project root must be an absolute realpath');
    }
    const entries: ExternalSnapshotEntry[] = [];
    const visit = async (relativePath: string): Promise<void> => {
        const file = join(projectRoot, ...relativePath.split('/'));
        const before = await lstat(file);
        if (before.isSymbolicLink() || await realpath(file) !== file) throw new Error(`External snapshot refuses linked path: ${relativePath}`);
        if (before.isDirectory()) {
            entries.push({ path: relativePath, kind: 'directory' });
            for (const name of (await readdir(file)).sort()) await visit(`${relativePath}/${name}`);
        } else if (before.isFile()) {
            const hash = createHash('sha256');
            for await (const chunk of createReadStream(file)) hash.update(chunk);
            const after = await lstat(file);
            if (!after.isFile() || before.size !== after.size || before.mtimeMs !== after.mtimeMs
                || before.ino !== after.ino || before.dev !== after.dev) {
                throw new Error(`External snapshot changed while reading: ${relativePath}`);
            }
            entries.push({ path: relativePath, kind: 'file', sha256: hash.digest('hex'), size: before.size });
        } else throw new Error(`External snapshot refuses nonregular path: ${relativePath}`);
    };
    await visit('assets');
    try { await lstat(join(projectRoot, 'assets.meta')); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return normalizeExternalSnapshotEntries(entries); throw error; }
    await visit('assets.meta');
    return normalizeExternalSnapshotEntries(entries);
}

export function isExternalSnapshotScript(file: string): boolean {
    return /\.(?:[cm]?[jt]s|[jt]sx)$/i.test(file);
}
