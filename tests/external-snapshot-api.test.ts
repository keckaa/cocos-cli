const mockPrepare = jest.fn();
const mockRequireService = jest.fn();
jest.mock('../src/core/assets', () => ({ assetDBManager: { prepareExternalSnapshot: (...args: unknown[]) => mockPrepare(...args) }, assetManager: {} }));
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
        mockPrepare.mockReset(); mockRequireService.mockReset();
        mockRequireService.mockReturnValue(new ExternalSnapshotService({ schemaVersion: 1, instanceId,
            projectRoot: '/fixture/project', build: { commit: 'b'.repeat(40), sha256: hash }, environmentDigest: hash,
            environment: { engineRoot: '/fixture/engine', engineVersion: '3.8.8', engineDigest: hash, assetImportDefaultsSha256: null, runtimeDigest: hash } }));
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
});
