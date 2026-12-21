import type { Asset } from '@cocos/asset-db';
import { join } from 'path';
import { GlobalPaths } from '../../../global';
import utils from '../../base/utils';
import handler from '../asset-handler/assets/instantiation-asset/asset';

test.each([
    ['win32', join(GlobalPaths.staticDir, 'tools', 'unzip.exe', 'unzip.exe')],
    ['darwin', 'unzip'],
] as const)('实例化资源在 %s 使用正确的解压程序和独立路径参数', async (platform, command) => {
    const original = Object.getOwnPropertyDescriptor(process, 'platform')!;
    const stop = new Error('stop before extraction');
    const spawn = jest.spyOn(utils.Process, 'quickSpawn').mockRejectedValue(stop);
    const asset = { source: '资源 示例.mesh', uuid: 'uuid', _assetDB: { options: { temp: '临时 目录' } } } as Asset;
    try {
        Object.defineProperty(process, 'platform', { value: platform });
        await expect(handler.importer.import(asset)).rejects.toBe(stop);
        expect(spawn).toHaveBeenCalledWith(command, [asset.source, '-d', join('临时 目录', 'uuid')]);
    } finally {
        Object.defineProperty(process, 'platform', original);
        spawn.mockRestore();
    }
});
