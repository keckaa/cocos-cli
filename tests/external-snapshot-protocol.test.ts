import { createHash, randomUUID } from 'crypto';
import { ExternalSnapshotService, type ExternalSnapshotRequest, type ExternalSnapshotReceipt } from '../src/mcp/external-snapshot';

const digest = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const sha = 'a'.repeat(64);
function fixture() {
    const capability = { schemaVersion: 2 as const, instanceId: randomUUID(), projectRoot: '/fixture/project',
        build: { commit: 'b'.repeat(40), sha256: sha }, environmentDigest: 'c'.repeat(64),
        environment: { engineRoot: '/fixture/engine', engineVersion: '3.8.8', engineDigest: 'e'.repeat(64), engineRuntimeDigest: sha, assetImportDefaultsSha256: null, runtimeDigest: sha } };
    const entries = [{ path: 'assets', kind: 'directory' as const }, { path: 'assets/file.json', kind: 'file' as const, sha256: 'd'.repeat(64), size: 2 }];
    const request: ExternalSnapshotRequest = { requestId: randomUUID(), snapshot: { schemaVersion: 1, entries,
        digest: digest({ schemaVersion: 1, entries }) }, expected: { instanceId: capability.instanceId, buildSha256: sha, environmentDigest: capability.environmentDigest } };
    const result = { inputSnapshotDigest: request.snapshot.digest, snapshotDigest: request.snapshot.digest, generation: 1, verifiedAssetCount: 1,
        counts: { added: 1, changed: 0, moved: 0, removed: 0, unchanged: 0 }, scriptCompilation: 'not-performed' as const, scriptRegistrationCount: 0 };
    return { service: new ExternalSnapshotService(capability), capability, request, result };
}

describe('external snapshot write/state protocol', () => {
    it('binds the lower operation and receipt to the frozen process identity', async () => {
        const { service, capability, request, result } = fixture();
        const action = jest.fn(async () => result);
        const receipt = await service.prepare(request, action);
        expect(action).toHaveBeenCalledTimes(1);
        expect(action).toHaveBeenCalledWith({ schemaVersion: 1, projectRoot: capability.projectRoot,
            environmentDigest: capability.environmentDigest, expectedSnapshotDigest: request.snapshot.digest, entries: request.snapshot.entries });
        expect(receipt).toMatchObject({ ...result, instanceId: capability.instanceId, buildSha256: sha, projectRoot: capability.projectRoot });
        expect(service.state({ requestId: request.requestId })).toMatchObject({ status: 'completed', receipt, activeRequestId: null });
        expect(service.state()).toMatchObject({ status: 'idle', activeRequestId: null });
        capability.build.sha256 = 'f'.repeat(64);
        expect(service.capability.build.sha256).toBe(sha);
    });

    it('retains in-flight state after the caller stops waiting and never executes a repeated ID twice', async () => {
        const { service, request, result } = fixture();
        let finish!: (value: typeof result) => void;
        const action = jest.fn(() => new Promise<typeof result>(resolve => { finish = resolve; }));
        const first = service.prepare(request, action);
        const repeated = service.prepare(request, action);
        expect(first).toBe(repeated);
        await Promise.resolve();
        expect(service.state()).toMatchObject({ status: 'running', requestId: request.requestId, activeRequestId: request.requestId });
        finish(result);
        await first;
        await service.prepare(request, action);
        expect(action).toHaveBeenCalledTimes(1);
    });

    it('rejects a different write while a preparation is running', async () => {
        const { service, request, result } = fixture();
        let finish!: (value: typeof result) => void;
        const first = service.prepare(request, () => new Promise<typeof result>(resolve => { finish = resolve; }));
        expect(() => service.prepare({ ...request, requestId: randomUUID() }, jest.fn())).toThrow('already running');
        await Promise.resolve(); finish(result); await first;
    });

    it('does not interpret an unknown or restarted-process request as terminal failure', () => {
        const { service } = fixture();
        expect(service.state({ requestId: randomUUID() })).toMatchObject({ status: 'unknown', activeRequestId: null });
        expect(service.state({ requestId: randomUUID(), expectedInstanceId: randomUUID() })).toMatchObject({ status: 'unknown', instanceId: service.capability.instanceId });
    });

    it.each(['instanceId', 'buildSha256', 'environmentDigest'] as const)('rejects a stale %s before writes', field => {
        const { service, request } = fixture();
        const action = jest.fn();
        request.expected[field] = field === 'instanceId' ? randomUUID() : 'f'.repeat(64);
        expect(() => service.prepare(request, action)).toThrow('identity changed');
        expect(action).not.toHaveBeenCalled();
    });

    it('validates malformed requests even if generic middleware parameter conversion fell back', () => {
        const { service, request } = fixture();
        const action = jest.fn();
        expect(() => service.prepare({ ...request, allowedGeneratedMetadataPaths: ['../forged.meta'] }, action)).toThrow();
        expect(() => service.prepare({ ...request, requestId: 'not-a-uuid' }, action)).toThrow();
        expect(() => service.prepare({ ...request, snapshot: { ...request.snapshot, unexpected: true } }, action)).toThrow();
        expect(action).not.toHaveBeenCalled();
    });

    it('rejects reordered, repeated, or tampered input inventories', () => {
        const { service, request } = fixture(); const action = jest.fn();
        expect(() => service.prepare({ ...request, snapshot: { ...request.snapshot, entries: [...request.snapshot.entries].reverse() } }, action)).toThrow('uniquely sorted');
        expect(() => service.prepare({ ...request, snapshot: { ...request.snapshot, entries: [request.snapshot.entries[0], request.snapshot.entries[0]] } }, action)).toThrow('uniquely sorted');
        expect(() => service.prepare({ ...request, snapshot: { ...request.snapshot, digest: sha } }, action)).toThrow('digest differs');
        expect(action).not.toHaveBeenCalled();
    });

    it('rejects reusing a completed request ID for different fixed inputs', async () => {
        const { service, request, result } = fixture();
        await service.prepare(request, async () => result);
        expect(() => service.prepare({ ...request, fixedInputDigest: sha }, jest.fn())).toThrow('different inputs');
    });

    it('retains terminal failure, permits readonly inspection, and does not retry it', async () => {
        const { service, request } = fixture(); const action = jest.fn(async () => { throw new Error('import failed'); });
        await expect(service.prepare(request, action)).rejects.toThrow('import failed');
        expect(service.state({ requestId: request.requestId })).toMatchObject({ status: 'failed', error: 'import failed', activeRequestId: null });
        await expect(service.prepare(request, action)).rejects.toThrow('import failed');
        expect(action).toHaveBeenCalledTimes(1);
    });

    it('never records a mismatched lower input receipt as completed', async () => {
        const { service, request, result } = fixture();
        await expect(service.prepare(request, async () => ({ ...result, inputSnapshotDigest: sha }))).rejects.toThrow('different input digest');
        expect(service.state({ requestId: request.requestId })).toMatchObject({ status: 'failed' });
    });

    it('waits for runtime verification before preparation and constrained deletion', async () => {
        const { capability, request } = fixture();
        const verify = async () => { throw new Error('runtime changed'); };
        const service = new ExternalSnapshotService(capability, verify);
        const action = jest.fn();
        await expect(service.prepare(request, action)).rejects.toThrow('runtime changed');
        await expect(service.deleteEmptyDirectory('db://assets/folder', { requestId: randomUUID(),
            expectedInstanceId: capability.instanceId, uuid: randomUUID(), metaSha256: sha }, action)).rejects.toThrow('runtime changed');
        expect(action).not.toHaveBeenCalled();
    });

    it('checks executable environment before writes and before signing completion', async () => {
        const { capability, request, result } = fixture();
        const before = new ExternalSnapshotService(capability, () => { throw new Error('build changed'); });
        const action = jest.fn(async () => result);
        await expect(before.prepare(request, action)).rejects.toThrow('build changed'); expect(action).not.toHaveBeenCalled();
        const verify = jest.fn().mockImplementationOnce(() => undefined).mockImplementationOnce(() => { throw new Error('engine changed'); });
        const during = new ExternalSnapshotService(capability, verify);
        await expect(during.prepare(request, action)).rejects.toThrow('engine changed');
        expect(during.state({ requestId: request.requestId })).toMatchObject({ status: 'failed', error: 'engine changed' });
        expect(during.state({ requestId: request.requestId }).receipt).toBeUndefined();
    });

    it('reports ordinary mutation backlog independently of the preparation terminal state', async () => {
        const { capability, request, result } = fixture(); let busy = true;
        const service = new ExternalSnapshotService(capability, undefined, () => busy);
        await service.prepare(request, async () => result);
        expect(service.state({ requestId: request.requestId })).toMatchObject({ status: 'completed', mutationQueueBusy: true });
        busy = false;
        expect(service.state()).toMatchObject({ status: 'idle', mutationQueueBusy: false });
    });
});
