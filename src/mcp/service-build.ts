import { createHash } from 'crypto';
import { lstatSync, readdirSync, readFileSync, realpathSync, writeFileSync } from 'fs';
import { join, relative, resolve } from 'path';

export interface ServiceBuildManifest {
    schemaVersion: 1;
    commit: string;
    runtimeDigest: string;
}

/** The executable inventory is shared by build generation and service startup. */
export function serviceRuntimeDigest(root: string): string {
    root = realpathSync(root);
    const entries: Array<{ path: string; sha256: string; size: number }> = [];
    const visit = (file: string): void => {
        const stat = lstatSync(file);
        if (stat.isSymbolicLink()) throw new Error('Service runtime inventory must not contain symlinks');
        if (stat.isDirectory()) {
            for (const name of readdirSync(file).sort()) visit(join(file, name));
        } else if (stat.isFile()) {
            const pathname = relative(root, file).split('\\').join('/');
            if (pathname === 'dist/service-build.json') return;
            const bytes = readFileSync(file);
            entries.push({ path: pathname, sha256: createHash('sha256').update(bytes).digest('hex'), size: bytes.length });
        } else throw new Error('Service runtime inventory contains a non-regular file');
    };
    visit(join(root, 'dist'));
    visit(join(root, 'packages/asset-db/dist'));
    entries.sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
    return createHash('sha256').update(JSON.stringify(entries)).digest('hex');
}

export function writeServiceBuildManifest(root: string, commit: string): ServiceBuildManifest {
    root = realpathSync(root);
    if (!/^[0-9a-f]{40}(?:[0-9a-f]{24})?$/.test(commit)) throw new Error('Service build needs a full commit SHA');
    const manifest: ServiceBuildManifest = { schemaVersion: 1, commit, runtimeDigest: serviceRuntimeDigest(root) };
    writeFileSync(join(root, 'dist/service-build.json'), `${JSON.stringify(manifest, null, 2)}\n`);
    return manifest;
}

export function readServiceBuildManifest(root: string): Readonly<ServiceBuildManifest> {
    root = realpathSync(root);
    const file = join(root, 'dist/service-build.json');
    if (!lstatSync(file).isFile() || realpathSync(file) !== resolve(file)) throw new Error('Service build manifest must be a regular file');
    const value: unknown = JSON.parse(readFileSync(file, 'utf8'));
    const manifest = value as Partial<ServiceBuildManifest> | null;
    if (!manifest || manifest.schemaVersion !== 1 || !/^[0-9a-f]{40}(?:[0-9a-f]{24})?$/.test(manifest.commit ?? '')
        || !/^[0-9a-f]{64}$/.test(manifest.runtimeDigest ?? '') || Object.keys(manifest).sort().join(',') !== 'commit,runtimeDigest,schemaVersion') {
        throw new Error('Service build manifest is invalid');
    }
    if (serviceRuntimeDigest(root) !== manifest.runtimeDigest) throw new Error('Service runtime differs from its build manifest');
    return Object.freeze(manifest as ServiceBuildManifest);
}
