'use strict';

import type { IAssetFileSystemProvider, IAssetRenameOptions, IAssetWriteFileOptions } from '@cocos/asset-db';
import { createHash } from 'crypto';
import { copy as fsCopy, ensureDir, existsSync, move, outputFile, readFile as fsReadFile, remove } from 'fs-extra';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'path';
import type { IMoveOptions } from '../@types/private';
import type { DeleteAssetOptions, EmptyAssetDirectoryExpectation } from '../@types/public';
import assetConfig from '../asset-config';
import Utils from '../../base/utils';
import type { Stats } from 'fs';
import { link, lstat, readFile, realpath, rmdir, unlink } from 'fs/promises';

const localFileSystemProvider: IAssetFileSystemProvider = {
    async readFile(path: string, encoding?: BufferEncoding): Promise<Buffer | string> {
        if (encoding) {
            return await fsReadFile(path, encoding);
        }

        return await fsReadFile(path);
    },
    async writeFile(path: string, content: Buffer | string | Uint8Array, _options?: IAssetWriteFileOptions): Promise<void> {
        await ensureDir(dirname(path));
        await outputFile(path, content as any);
    },
    async createDirectory(path: string): Promise<void> {
        await ensureDir(path);
    },
    async delete(path: string, options: DeleteAssetOptions = {}): Promise<void> {
        if (options.useTrash !== false) {
            await Utils.File.trashItem(path);
            return;
        }

        await remove(path);
    },
    async rename(oldPath: string, newPath: string, options?: IAssetRenameOptions): Promise<void> {
        await move(oldPath, newPath, { overwrite: !!options?.overwrite });
    },
    async copy(sourcePath: string, destinationPath: string, options?: IAssetRenameOptions): Promise<void> {
        if (options?.overwrite === undefined) {
            await fsCopy(sourcePath, destinationPath);
            return;
        }

        await fsCopy(sourcePath, destinationPath, { overwrite: options.overwrite });
    },
    async installNoReplace(sourcePath: string, destinationPath: string): Promise<void> {
        // Both paths are on the same volume. link() fails atomically with EEXIST.
        // Keep the staged link until the import finishes, as an ownership witness.
        await link(sourcePath, destinationPath);
    },
};

let provider: IAssetFileSystemProvider = localFileSystemProvider;

export function assetDeleteEmptyDirectoryCapability(): { schemaVersion: 1 } | undefined {
    // A custom host may own the writes even when it only overrides part of the provider.
    return provider === localFileSystemProvider ? { schemaVersion: 1 } : undefined;
}

function assignProviderMethod<K extends keyof IAssetFileSystemProvider>(
    targetProvider: IAssetFileSystemProvider,
    key: K,
    method: IAssetFileSystemProvider[K],
): void {
    targetProvider[key] = method;
}

function mergeFileSystemProvider(nextProvider?: IAssetFileSystemProvider): IAssetFileSystemProvider {
    const mergedProvider: IAssetFileSystemProvider = {
        ...localFileSystemProvider,
    };

    if (!nextProvider) {
        return mergedProvider;
    }

    // A host provider must opt in to this stronger publication contract.
    // Falling back to local I/O could escape that provider's write boundary.
    if (!nextProvider.installNoReplace) delete mergedProvider.installNoReplace;

    for (const key of Object.keys(nextProvider) as Array<keyof IAssetFileSystemProvider>) {
        const method = nextProvider[key];
        if (method) {
            assignProviderMethod(mergedProvider, key, method);
        }
    }

    return mergedProvider;
}

export function getFileSystemProvider(): IAssetFileSystemProvider {
    return provider;
}

export function setFileSystemProvider(nextProvider: IAssetFileSystemProvider): void {
    provider = mergeFileSystemProvider(nextProvider);
}

export function resetFileSystemProvider(): void {
    provider = localFileSystemProvider;
}

export async function readPath(path: string, encoding?: BufferEncoding): Promise<Buffer | string> {
    return await Promise.resolve(provider.readFile!(path, encoding));
}

export async function writePath(path: string, content: Buffer | string | Uint8Array, options?: IAssetWriteFileOptions): Promise<void> {
    await Promise.resolve(provider.writeFile!(path, content, options));
}

export async function createDirectoryPath(path: string): Promise<void> {
    await Promise.resolve(provider.createDirectory!(path));
}

export async function deletePath(path: string, options: DeleteAssetOptions = {}): Promise<void> {
    await Promise.resolve(provider.delete!(path, options));
}

export async function renamePath(oldPath: string, newPath: string, options?: IAssetRenameOptions): Promise<void> {
    await Promise.resolve(provider.rename!(oldPath, newPath, options));
}

export async function copyPath(sourcePath: string, destinationPath: string, options?: IAssetRenameOptions): Promise<void> {
    await Promise.resolve(provider.copy!(sourcePath, destinationPath, options));
}

function absentOrEmptyRecord(value: unknown): boolean {
    return value === undefined || !!value && typeof value === 'object' && !Array.isArray(value) && !Object.keys(value).length;
}

const directoryMetaFields = new Set(['ver', 'importer', 'imported', 'uuid', 'files', 'subMetas', 'userData']);

export class EmptyDirectoryReplacementError extends Error {
    readonly code = 'ASSET_DIRECTORY_REPLACED';
}

async function readExpectedDirectoryMeta(file: string, expected: EmptyAssetDirectoryExpectation, previous?: Stats): Promise<Stats> {
    const stat = await lstat(file);
    if (previous && (previous.dev !== stat.dev || previous.ino !== stat.ino)) {
        throw new EmptyDirectoryReplacementError('Directory metadata was replaced');
    }
    if (!stat.isFile() || stat.isSymbolicLink() || await realpath(file) !== file) {
        throw new Error(`Directory metadata is not a regular, canonical file: ${file}`);
    }
    const bytes = await readFile(file);
    if (createHash('sha256').update(bytes).digest('hex') !== expected.metaSha256) {
        if (previous) throw new EmptyDirectoryReplacementError('Directory metadata changed during deletion');
        throw new Error(`Directory metadata changed: ${file}`);
    }
    const meta = JSON.parse(bytes.toString('utf8'));
    if (!meta || meta.importer !== 'directory' || meta.imported !== true || meta.uuid !== expected.uuid
        || !absentOrEmptyRecord(meta.subMetas) || !absentOrEmptyRecord(meta.userData)
        || (meta.files !== undefined && (!Array.isArray(meta.files) || meta.files.length))
        || Object.keys(meta).some(key => !directoryMetaFields.has(key))) {
        throw new Error(`Directory metadata is not an unconfigured directory with the expected UUID: ${file}`);
    }
    return stat;
}

/** Use the filesystem's own empty-directory check at removal time. */
export async function removeEmptyAssetDirectory(root: string, file: string, expected: EmptyAssetDirectoryExpectation, allowMissingDirectory = false): Promise<void> {
    if (!assetDeleteEmptyDirectoryCapability()) throw new Error('Asset filesystem provider does not support removing empty directories');
    const suffix = relative(root, file);
    if (!suffix || isAbsolute(suffix) || suffix === '..' || suffix.startsWith(`..${sep}`)) {
        throw new Error(`Directory is not a child of the project assets root: ${file}`);
    }
    // A launch can spell the project through /tmp. Resolve that prefix only.
    // Paths inside the project's assets tree must all be real directories.
    const absoluteRoot = resolve(root);
    let current = join(await realpath(dirname(absoluteRoot)), basename(absoluteRoot));
    const canonicalTarget = join(current, suffix);
    let directoryExists = true;
    for (const segment of ['', ...suffix.split(sep)]) {
        if (segment) current = join(current, segment);
        const stat = await lstat(current).catch(error => {
            if (allowMissingDirectory && current === canonicalTarget && error.code === 'ENOENT') return undefined;
            throw error;
        });
        if (!stat) {
            directoryExists = false;
            break;
        }
        if (!stat.isDirectory() || stat.isSymbolicLink() || await realpath(current) !== current) {
            throw new Error(`Directory path is not canonical: ${file}`);
        }
    }
    const metaPath = `${current}.meta`;
    const before = await readExpectedDirectoryMeta(metaPath, expected);
    if (!assetDeleteEmptyDirectoryCapability()) throw new Error('Asset filesystem provider changed before deleting the directory');
    if (directoryExists) await rmdir(current);
    try {
        await readExpectedDirectoryMeta(metaPath, expected, before);
        const newTarget = await lstat(current).catch(error => {
            if (error.code === 'ENOENT') return undefined;
            throw error;
        });
        if (newTarget) throw new EmptyDirectoryReplacementError('Directory appeared before its old metadata could be cleared');
        await unlink(metaPath);
    } catch (error) {
        if (!directoryExists || error instanceof EmptyDirectoryReplacementError) throw error;
        const reason = error instanceof Error ? error.message : String(error);
        throw new Error(`Empty directory removed but metadata could not be removed: ${file}: ${reason}`, { cause: error });
    }
}

export async function removeAssetSource(file: string, options: DeleteAssetOptions = {}): Promise<boolean> {
    if (options.emptyDirectory !== undefined) {
        throw new Error('Strict empty-directory removal needs a bound AssetDB operation');
    }
    if (!existsSync(file)) {
        return true;
    }

    const deleteOptions: DeleteAssetOptions = {
        useTrash: options.useTrash !== false,
    };

    try {
        await deletePath(file, deleteOptions);
    } catch (error) {
        console.error(error);
        throw new Error(`asset db removeFile ${file} fail!`);
    }

    try {
        const metaFile = file + '.meta';
        if (existsSync(metaFile)) {
            await deletePath(metaFile, deleteOptions);
        }
    } catch (error) {
        // do nothing
    }

    return true;
}

export async function moveAssetSource(source: string, target: string, options?: IMoveOptions): Promise<void> {
    const moveOptions = options?.overwrite ? options : { overwrite: false };
    const renameOptions = { overwrite: !!moveOptions.overwrite };

    try {
        if (!Utils.Path.contains(source, target)) {
            const originalMeta = !renameOptions.overwrite ? Buffer.from(await readPath(source + '.meta')) : undefined;
            await renamePath(source + '.meta', target + '.meta', renameOptions);
            try {
                await renamePath(source, target, renameOptions);
            } catch (error) {
                // Keep the original UUID when a non-overwriting source move fails.
                // Propagate failure before Asset DB refresh can generate a replacement meta.
                if (originalMeta && existsSync(source)) {
                    try {
                        // A competing destination PNG does not own our metadata. Restore only
                        // the exact bytes moved by this operation, never a replacement meta.
                        if (existsSync(source + '.meta') || !Buffer.from(await readPath(target + '.meta')).equals(originalMeta)) {
                            throw new Error('Asset metadata changed during the failed move; manual recovery is required.');
                        }
                        await renamePath(target + '.meta', source + '.meta', { overwrite: false });
                    } catch (recoveryError) {
                        throw new AggregateError([error, recoveryError], 'Asset move failed and original metadata could not be restored safely.');
                    }
                }
                throw error;
            }
            return;
        }

        const tempDir = join(assetConfig.data.tempRoot, 'move-temp');
        const relativePath = relative(assetConfig.data.root, target);
        const tempPath = join(tempDir, relativePath);
        const tempMetaPath = tempPath + '.meta';

        if (existsSync(tempPath)) {
            await deletePath(tempPath, { useTrash: false });
        }
        if (existsSync(tempMetaPath)) {
            await deletePath(tempMetaPath, { useTrash: false });
        }

        await renamePath(source + '.meta', tempMetaPath, { overwrite: true });
        await renamePath(source, tempPath, { overwrite: true });

        await renamePath(tempMetaPath, target + '.meta', { overwrite: true });
        await renamePath(tempPath, target, renameOptions);
    } catch (error) {
        console.error(`asset db moveFile from ${source} -> ${target} fail!`);
        console.error(error);
        if (!renameOptions.overwrite) throw error;
    }
}
