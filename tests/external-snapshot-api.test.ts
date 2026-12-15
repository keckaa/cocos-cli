const mockPrepare = jest.fn();
const mockRemoveAsset = jest.fn();
const mockRequireService = jest.fn();
jest.mock('../src/core/assets', () => ({
    assetDBManager: { prepareExternalSnapshot: (...args: unknown[]) => mockPrepare(...args) },
    assetManager: { removeAsset: (...args: unknown[]) => mockRemoveAsset(...args) },
}));
jest.mock('../src/core/assets/animation-mask', () => ({}));
jest.mock('../src/api/decorator/decorator.js', () => jest.requireActual('../src/api/decorator/decorator'), { virtual: true });
jest.mock('../src/mcp/external-snapshot', () => ({
    ...jest.requireActual('../src/mcp/external-snapshot'), requireExternalSnapshotService: () => mockRequireService(),
}));

import { createHash, randomUUID } from 'crypto';
import { AssetsApi } from '../src/api/assets/assets';
import { ExternalSnapshotService } from '../src/mcp/external-snapshot';

describe('external snapshot API write boundary', () => {
    const instanceId = randomUUID(), hash = 'a'.repeat(64);
    const snapshot = { schemaVersion: 1 as const, digest: createHash('sha256').update(JSON.stringify({ schemaVersion: 1, entries: [] })).digest('hex'), entries: [] };
    const expected = { instanceId, buildSha256: hash, environmentDigest: hash };
    beforeEach(() => {
        mockPrepare.mockReset(); mockRequireService.mockReset(); mockRemoveAsset.mockReset();
        mockRequireService.mockReturnValue(new ExternalSnapshotService({ schemaVersion: 2, instanceId,
            projectRoot: '/fixture/project', build: { commit: 'b'.repeat(40), sha256: hash }, environmentDigest: hash,
            environment: { engineRoot: '/fixture/engine', engineVersion: '3.8.8', engineDigest: hash, engineRuntimeDigest: hash, assetImportDefaultsSha256: null, runtimeDigest: hash } }));
    });
    it('calls only the strict manager entry and returns an identity-bound receipt', async () => {
        mockPrepare.mockResolvedValue({ inputSnapshotDigest: snapshot.digest, snapshotDigest: snapshot.digest, generation: 1,
            verifiedAssetCount: 0, counts: { added: 0, changed: 0, moved: 0, removed: 0, unchanged: 0 }, scriptCompilation: 'not-performed', scriptRegistrationCount: 0 });
        const result = await new AssetsApi().prepareExternalSnapshot(randomUUID(), snapshot, expected);
        expect(result.code).toBe(200); expect(result.data).toMatchObject({ instanceId, buildSha256: hash, inputSnapshotDigest: snapshot.digest });
        expect(mockPrepare).toHaveBeenCalledWith({ schemaVersion: 1, projectRoot: '/fixture/project', environmentDigest: hash,
            expectedSnapshotDigest: snapshot.digest, entries: [] });
    });
    it('rejects fallback-parsed malformed data before calling the service or manager', async () => {
        const result = await new AssetsApi().prepareExternalSnapshot('invalid', snapshot, expected);
        expect(result.code).toBe(400); expect(mockPrepare).not.toHaveBeenCalled(); expect(mockRequireService).not.toHaveBeenCalled();
    });
    it('fails without a verified bound service and never invokes an unguarded refresh', async () => {
        mockRequireService.mockImplementation(() => { throw new Error('verified service unavailable'); });
        const result = await new AssetsApi().prepareExternalSnapshot(randomUUID(), snapshot, expected);
        expect(result.code).toBe(500); expect(result.reason).toBe('verified service unavailable'); expect(mockPrepare).not.toHaveBeenCalled();
    });
    it('queries unknown request state without any manager write', async () => {
        const result = await new AssetsApi().queryExternalSnapshotState(randomUUID(), instanceId);
        expect(result.code).toBe(200); expect(result.data).toMatchObject({ instanceId, status: 'unknown' }); expect(mockPrepare).not.toHaveBeenCalled();
    });

    it('keeps ordinary deletion and rejects malformed constraints instead of falling back to it', async () => {
        const api = new AssetsApi();
        const dbPath = 'db://assets/obsolete';
        expect((await api.deleteAsset(dbPath)).code).toBe(200);
        expect(mockRemoveAsset).toHaveBeenCalledWith(dbPath);
        mockRemoveAsset.mockClear();
        expect((await api.deleteEmptyDirectory(dbPath, randomUUID(), instanceId, 'invalid', hash)).code).toBe(400);
        expect((await api.deleteEmptyDirectory('', randomUUID(), instanceId, randomUUID(), hash)).code).toBe(400);
        expect(mockRemoveAsset).not.toHaveBeenCalled();
    });

    it('tracks the original constrained request across a lost response and runs it only once', async () => {
        const api = new AssetsApi();
        const requestId = randomUUID(), uuid = randomUUID();
        const dbPath = 'db://assets/obsolete';
        let finish!: () => void;
        mockRemoveAsset.mockImplementation(() => new Promise<void>(resolve => { finish = resolve; }));
        const first = api.deleteEmptyDirectory(dbPath, requestId, instanceId, uuid, hash);
        expect((await api.queryExternalSnapshotState(requestId, instanceId)).data)
            .toMatchObject({ status: 'running', operation: 'delete-empty-directory', activeRequestId: requestId });
        const repeated = api.deleteEmptyDirectory(dbPath, requestId, instanceId, uuid, hash);
        expect((await api.deleteEmptyDirectory(dbPath + '-wrong', requestId, instanceId, uuid, hash)).code).toBe(500);
        finish();
        expect((await first).code).toBe(200);
        expect((await repeated).code).toBe(200);
        expect(mockRemoveAsset).toHaveBeenCalledTimes(1);
        expect(mockRemoveAsset).toHaveBeenCalledWith(dbPath, { emptyDirectory: { uuid, metaSha256: hash } });
        expect((await api.queryExternalSnapshotState(requestId, instanceId)).data).toMatchObject({
            status: 'completed', operation: 'delete-empty-directory', activeRequestId: null, deleteReceipt: { dbPath, uuid, metaSha256: hash },
        });
    });

    it('keeps a partial failure readable for the same process and rejects a stale process identity', async () => {
        const api = new AssetsApi();
        const requestId = randomUUID();
        const dbPath = 'db://assets/obsolete';
        const uuid = randomUUID();
        const partial = 'Empty directory removed but metadata could not be removed';
        mockRemoveAsset.mockRejectedValueOnce(new Error(partial));
        expect((await api.deleteEmptyDirectory(dbPath, requestId, randomUUID(), uuid, hash)).code).toBe(500);
        expect(mockRemoveAsset).not.toHaveBeenCalled();
        expect((await api.deleteEmptyDirectory(dbPath, requestId, instanceId, uuid, hash)).code).toBe(500);
        const state = (await api.queryExternalSnapshotState(requestId, instanceId)).data;
        expect(state).toMatchObject({ status: 'failed', error: partial, operation: 'delete-empty-directory', activeRequestId: null });
        expect(state?.deleteReceipt).toBeUndefined();
    });

    it('indicates that a replacement must be preserved after the delete request ends', async () => {
        const api = new AssetsApi();
        const requestId = randomUUID();
        mockRemoveAsset.mockRejectedValueOnce(Object.assign(new Error('Directory was replaced'), {
            code: 'ASSET_DIRECTORY_REPLACED',
        }));
        expect((await api.deleteEmptyDirectory('db://assets/obsolete', requestId, instanceId, randomUUID(), hash)).code).toBe(500);
        expect((await api.queryExternalSnapshotState(requestId, instanceId)).data).toMatchObject({
            status: 'failed', operation: 'delete-empty-directory', deleteConflict: 'replacement', activeRequestId: null,
        });
    });
});
