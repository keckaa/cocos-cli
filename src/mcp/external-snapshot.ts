import { createHash, randomUUID } from 'crypto';
import { lstatSync, realpathSync } from 'fs';
import { resolve } from 'path';
import { z } from 'zod';
import { readServiceBuildManifest, type ServiceBuildManifest } from './service-build';
import { engineSourceDigest, externalSnapshotEnvironmentDigest, type ExternalSnapshotEnvironment } from './environment-identity';

const sha256 = z.string().regex(/^[0-9a-f]{64}$/);
const relativeAssetPath = z.string().min(1).max(4096).refine(value =>
    (value === 'assets' || value === 'assets.meta' || value.startsWith('assets/'))
    && !value.includes('\\') && !value.includes('\0') && !value.split('/').some(part => !part || part === '.' || part === '..'),
'Expected a normalized project-relative assets path');
const fileEntry = z.object({ path: relativeAssetPath, kind: z.literal('file'), sha256, size: z.number().int().nonnegative().safe() }).strict();
const directoryEntry = z.object({ path: relativeAssetPath, kind: z.literal('directory') }).strict();
export const ExternalSnapshotEntrySchema = z.discriminatedUnion('kind', [fileEntry, directoryEntry]);
export const ExternalSnapshotSchema = z.object({ schemaVersion: z.literal(1), digest: sha256, entries: z.array(ExternalSnapshotEntrySchema).max(250000) }).strict();
export const ExternalSnapshotExpectedSchema = z.object({ instanceId: z.string().uuid(), buildSha256: sha256, environmentDigest: sha256 }).strict();
const commitSha = z.string().regex(/^[0-9a-f]{40}(?:[0-9a-f]{24})?$/);
export const ExternalSnapshotRequestSchema = z.object({
    requestId: z.string().uuid(), snapshot: ExternalSnapshotSchema, expected: ExternalSnapshotExpectedSchema,
    allowedGeneratedMetadataPaths: z.array(relativeAssetPath.refine(value => value.endsWith('.meta'))).max(250000).optional(),
    clientBaseSha: commitSha.optional(), fixedInputDigest: sha256.optional(),
}).strict();
export const ExternalSnapshotStateRequestSchema = z.object({ requestId: z.string().uuid().optional(), expectedInstanceId: z.string().uuid().optional() }).strict();
export const EmptyDirectoryDeleteOptionsSchema = z.object({
    requestId: z.string().uuid(), expectedInstanceId: z.string().uuid(), uuid: z.string().uuid(), metaSha256: sha256,
}).strict();
export const EmptyDirectoryDeleteReceiptSchema = z.object({ dbPath: z.string().min(1), uuid: z.string().uuid(), metaSha256: sha256 }).strict();
type EmptyDirectoryDeleteReceipt = z.infer<typeof EmptyDirectoryDeleteReceiptSchema>;
export type ExternalSnapshotRequest = z.infer<typeof ExternalSnapshotRequestSchema>;
export type ExternalSnapshotEntry = z.infer<typeof ExternalSnapshotEntrySchema>;
export const ExternalSnapshotReceiptSchema = z.object({
    schemaVersion: z.literal(1), projectRoot: z.string().min(1), instanceId: z.string().uuid(), buildSha256: sha256, environmentDigest: sha256,
    inputSnapshotDigest: sha256, snapshotDigest: sha256, generation: z.number().int().nonnegative(), verifiedAssetCount: z.number().int().nonnegative(),
    counts: z.object({ added: z.number().int().nonnegative(), changed: z.number().int().nonnegative(), moved: z.number().int().nonnegative(),
        removed: z.number().int().nonnegative(), unchanged: z.number().int().nonnegative() }).strict(),
    scriptCompilation: z.literal('not-performed'), scriptRegistrationCount: z.number().int().nonnegative(),
}).strict();
export type ExternalSnapshotReceipt = z.infer<typeof ExternalSnapshotReceiptSchema>;
export interface ExternalSnapshotCapability {
    schemaVersion: 2; instanceId: string; projectRoot: string;
    build: { commit: string; sha256: string }; environmentDigest: string; environment: ExternalSnapshotEnvironment;
}
export interface ExternalSnapshotState {
    schemaVersion: 1; instanceId: string; projectRoot: string; activeRequestId: string | null;
    mutationQueueBusy: boolean;
    status: 'idle' | 'running' | 'completed' | 'failed' | 'unknown'; requestId?: string;
    receipt?: ExternalSnapshotReceipt; error?: string;
    operation?: 'delete-empty-directory'; deleteReceipt?: EmptyDirectoryDeleteReceipt;
    deleteConflict?: 'replacement';
}
type TrackedReceipt = ExternalSnapshotReceipt | EmptyDirectoryDeleteReceipt;
type TrackedOperation = 'prepare' | 'delete-empty-directory';
interface RequestRecord {
    operation: TrackedOperation;
    digest: string; status: 'running' | 'completed' | 'failed'; promise: Promise<TrackedReceipt>;
    receipt?: TrackedReceipt; error?: string;
    deleteConflict?: 'replacement';
}
type LowerPrepare = (input: {
    schemaVersion: 1; projectRoot: string; environmentDigest: string; expectedSnapshotDigest: string;
    entries: ExternalSnapshotEntry[]; allowedGeneratedMetadataPaths?: string[];
}) => Promise<Omit<ExternalSnapshotReceipt, 'schemaVersion' | 'projectRoot' | 'instanceId' | 'buildSha256' | 'environmentDigest'>>;

/** One process lifetime identity and bounded in-memory write results, never a disk ledger. */
export class ExternalSnapshotService {
    private activeRequestId: string | null = null;
    private readonly requests = new Map<string, RequestRecord>();
    public readonly capability: Readonly<ExternalSnapshotCapability>;
    public constructor(capability: ExternalSnapshotCapability, private readonly assertLoadedEnvironment?: () => void | Promise<void>,
        private readonly isMutationBusy: () => boolean = () => false) {
        this.capability = Object.freeze({ ...capability, build: Object.freeze({ ...capability.build }), environment: Object.freeze({ ...capability.environment }) });
    }

    public prepare(value: unknown, action: LowerPrepare): Promise<ExternalSnapshotReceipt> {
        const request = ExternalSnapshotRequestSchema.parse(value);
        const capability = this.capability;
        if (request.expected.instanceId !== capability.instanceId || request.expected.buildSha256 !== capability.build.sha256
            || request.expected.environmentDigest !== capability.environmentDigest) throw new Error('External snapshot service identity changed');
        const entries = request.snapshot.entries.map(entry => entry.kind === 'file'
            ? { path: entry.path, kind: entry.kind, sha256: entry.sha256, size: entry.size }
            : { path: entry.path, kind: entry.kind });
        for (let index = 1; index < entries.length; index++) {
            if (entries[index - 1].path >= entries[index].path) throw new Error('External snapshot entries must be uniquely sorted');
        }
        const inputDigest = createHash('sha256').update(JSON.stringify({ schemaVersion: 1, entries })).digest('hex');
        if (inputDigest !== request.snapshot.digest) throw new Error('External snapshot input digest differs');
        return this.track('prepare', request.requestId, request, async () => {
            if (this.assertLoadedEnvironment) await this.assertLoadedEnvironment();
            const result = await action({ schemaVersion: 1, projectRoot: capability.projectRoot,
                environmentDigest: capability.environmentDigest, expectedSnapshotDigest: request.snapshot.digest,
                entries, ...(request.allowedGeneratedMetadataPaths ? { allowedGeneratedMetadataPaths: request.allowedGeneratedMetadataPaths } : {}) });
            if (this.assertLoadedEnvironment) await this.assertLoadedEnvironment();
            const receipt = ExternalSnapshotReceiptSchema.parse({ ...result, schemaVersion: 1, projectRoot: capability.projectRoot,
                instanceId: capability.instanceId, buildSha256: capability.build.sha256, environmentDigest: capability.environmentDigest });
            if (receipt.inputSnapshotDigest !== request.snapshot.digest) throw new Error('External snapshot preparation returned a different input digest');
            return Object.freeze({ ...receipt, counts: Object.freeze({ ...receipt.counts }) });
        });
    }

    public deleteEmptyDirectory(dbPath: string, value: unknown, action: (expectation: { uuid: string; metaSha256: string }) => Promise<unknown>): Promise<EmptyDirectoryDeleteReceipt> {
        const request = EmptyDirectoryDeleteOptionsSchema.parse(value);
        if (request.expectedInstanceId !== this.capability.instanceId) throw new Error('External snapshot service identity changed');
        const expectation = { uuid: request.uuid, metaSha256: request.metaSha256 };
        return this.track('delete-empty-directory', request.requestId, { dbPath, ...request }, async () => {
            if (this.assertLoadedEnvironment) await this.assertLoadedEnvironment();
            await action(expectation);
            return Object.freeze(EmptyDirectoryDeleteReceiptSchema.parse({ dbPath, ...expectation }));
        });
    }

    private track<Receipt extends TrackedReceipt>(operation: TrackedOperation, requestId: string, input: unknown,
        action: () => Promise<Receipt>): Promise<Receipt> {
        const inputDigest = createHash('sha256').update(JSON.stringify(input)).digest('hex');
        const previous = this.requests.get(requestId);
        if (previous) {
            if (previous.operation !== operation || previous.digest !== inputDigest) throw new Error('External snapshot request ID reused with different inputs');
            return previous.promise as Promise<Receipt>;
        }
        if (this.activeRequestId) throw new Error('Another tracked AssetDB write is already running');
        this.activeRequestId = requestId;
        // Defer execution until the record exists, including synchronous throws.
        const promise = Promise.resolve().then(action).then(receipt => {
            record.receipt = receipt;
            record.status = 'completed';
            return receipt;
        }).catch(error => {
            record.status = 'failed';
            record.error = error instanceof Error ? error.message.slice(0, 1000) : 'Tracked AssetDB write failed';
            if (operation === 'delete-empty-directory' && (error as { code?: unknown } | null)?.code === 'ASSET_DIRECTORY_REPLACED') {
                record.deleteConflict = 'replacement';
            }
            throw error;
        }).finally(() => { this.activeRequestId = null; });
        const record: RequestRecord = { operation, digest: inputDigest, status: 'running', promise };
        this.requests.set(requestId, record);
        while (this.requests.size > 128) this.requests.delete(this.requests.keys().next().value!);
        return promise;
    }

    public state(value: unknown = {}): ExternalSnapshotState {
        const request = ExternalSnapshotStateRequestSchema.parse(value);
        const base = { schemaVersion: 1 as const, instanceId: this.capability.instanceId, projectRoot: this.capability.projectRoot,
            activeRequestId: this.activeRequestId, mutationQueueBusy: this.isMutationBusy() };
        if (request.expectedInstanceId && request.expectedInstanceId !== this.capability.instanceId) {
            return { ...base, status: 'unknown', ...(request.requestId ? { requestId: request.requestId } : {}) };
        }
        const requestId = request.requestId ?? this.activeRequestId;
        if (!requestId) return { ...base, status: 'idle' };
        const record = this.requests.get(requestId);
        if (!record) return { ...base, status: 'unknown', requestId };
        const state = { ...base, status: record.status, requestId, ...(record.error ? { error: record.error } : {}) };
        return record.operation === 'delete-empty-directory'
            ? { ...state, operation: record.operation, ...(record.receipt ? { deleteReceipt: record.receipt as EmptyDirectoryDeleteReceipt } : {}),
                ...(record.deleteConflict ? { deleteConflict: record.deleteConflict } : {}) }
            : { ...state, ...(record.receipt ? { receipt: record.receipt as ExternalSnapshotReceipt } : {}) };
    }
}

// Loaded before the project starts. Disk updates after this point cannot change
// the identity of JavaScript already loaded by this process.
const runtimeRoot = resolve(__dirname, '../..');
const loadedBuild: Readonly<ServiceBuildManifest> | undefined = (() => {
    // Source-mode/test execution must never advertise a manifest belonging to
    // different JavaScript in dist.
    if (!__filename.endsWith('.js')) return undefined;
    try { return readServiceBuildManifest(runtimeRoot); } catch { return undefined; }
})();
const processInstanceId = randomUUID();
let configuredService: ExternalSnapshotService | undefined;

export function configureExternalSnapshotService(options: {
    projectRoot: string; engineRoot: string; engineVersion: string; engineDigest?: string;
    engineRuntimeDigest: string; getCurrentEngineRuntime: () => Promise<string>;
    importDefaults?: { schemaVersion: number; sha256: string | null };
    getCurrentImportDefaults?: () => { schemaVersion: number; sha256: string | null } | undefined;
    isMutationBusy?: () => boolean;
}): ExternalSnapshotService | undefined {
    if (!loadedBuild) return undefined;
    const projectRoot = realpathSync(options.projectRoot);
    const engineRoot = realpathSync(options.engineRoot);
    if (!lstatSync(projectRoot).isDirectory() || !lstatSync(engineRoot).isDirectory()) throw new Error('External snapshot needs real project and engine directories');
    if (configuredService) {
        if (configuredService.capability.projectRoot !== projectRoot) throw new Error('External snapshot process is already bound to another project');
        return configuredService;
    }
    const environment: ExternalSnapshotEnvironment = { engineRoot, engineVersion: options.engineVersion,
        engineDigest: options.engineDigest ?? engineSourceDigest(engineRoot), assetImportDefaultsSha256: options.importDefaults?.sha256 ?? null,
        engineRuntimeDigest: options.engineRuntimeDigest, runtimeDigest: loadedBuild.runtimeDigest };
    const environmentDigest = externalSnapshotEnvironmentDigest(environment);
    configuredService = new ExternalSnapshotService({ schemaVersion: 2, instanceId: processInstanceId, projectRoot,
        build: { commit: loadedBuild.commit, sha256: loadedBuild.runtimeDigest }, environmentDigest, environment }, async () => {
        const currentBuild = readServiceBuildManifest(runtimeRoot);
        if (currentBuild.commit !== loadedBuild.commit || currentBuild.runtimeDigest !== loadedBuild.runtimeDigest) throw new Error('Service runtime changed after this process loaded');
        if (engineSourceDigest(engineRoot) !== environment.engineDigest) throw new Error('Engine source changed after this process loaded');
        if (await options.getCurrentEngineRuntime() !== environment.engineRuntimeDigest) {
            throw new Error('引擎产物或工程模块映射已变化，请重启当前工程 MCP');
        }
        const currentDefaults = options.getCurrentImportDefaults ? options.getCurrentImportDefaults() : options.importDefaults;
        if ((currentDefaults?.sha256 ?? null) !== environment.assetImportDefaultsSha256) {
            throw new Error('Applied asset import defaults changed after this process loaded');
        }
    }, options.isMutationBusy);
    return configuredService;
}

export function externalSnapshotService(): ExternalSnapshotService | undefined { return configuredService; }
export function requireExternalSnapshotService(): ExternalSnapshotService {
    if (!configuredService) throw new Error('External snapshot preparation needs a verified service build and bound project; rebuild and restart the project MCP');
    return configuredService;
}
