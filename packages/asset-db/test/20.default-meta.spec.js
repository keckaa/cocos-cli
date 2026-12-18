'use strict';

const assert = require('assert').strict;
const fs = require('fs-extra');
const { join } = require('path');
const { tmpdir } = require('os');
const { AssetDB, Importer } = require('../dist');
const { fillUserData, setDefaultUserData } = require('../dist/libs/default-meta');

describe('asset import defaults', () => {
    it('copies nested defaults independently and preserves explicit per-asset settings', () => {
        setDefaultUserData('image', { compressSettings: { useCompressTexture: true, presetId: 'shared' }, flipVertical: false });
        const first = {};
        fillUserData('image', first);
        first.compressSettings.presetId = 'custom';
        const second = {};
        fillUserData('image', second);
        assert.deepEqual(second, { compressSettings: { useCompressTexture: true, presetId: 'shared' }, flipVertical: false });
        const explicit = { compressSettings: { useCompressTexture: false }, flipVertical: true };
        fillUserData('image', explicit);
        assert.deepEqual(explicit, { compressSettings: { useCompressTexture: false }, flipVertical: true });
    });

    it('uses database defaults for both main and virtual assets across project changes', async () => {
        class Image extends Importer {
            get name() { return 'image'; }
            async import(asset) {
                await asset.createSubAsset('frame', 'sprite-frame');
                return true;
            }
        }
        class Frame extends Importer {
            get name() { return 'sprite-frame'; }
            async import() { return true; }
        }

        const root = await fs.mkdtemp(join(tmpdir(), '共享 引擎-'));
        const defaults = {};
        async function importImage(name, preset) {
            const target = join(root, name);
            const file = join(target, preset + '.png');
            await fs.outputFile(file, 'image');
            const db = new AssetDB({
                name, target, library: join(root, name + '-library'), level: 0,
                defaultUserData: name === 'internal' ? defaults : undefined,
            });
            db.importerManager.add(Image, ['.png']);
            db.importerManager.add(Frame, []);
            try {
                await db.start();
                const { userData, subMetas } = await fs.readJson(file + '.meta');
                return [userData, Object.values(subMetas)[0].userData];
            } finally {
                await db.stop();
            }
        }
        try {
            for (const presetId of ['A', 'B']) {
                const image = { type: 'texture', compressSettings: { presetId } };
                const frame = { trimType: 'none' };
                setDefaultUserData('image', image);
                setDefaultUserData('sprite-frame', frame);
                defaults.image = { type: 'sprite-frame' };
                // No registered frame defaults must not fall back to the project.
                assert.deepEqual(await importImage('internal', presetId), [defaults.image, {}]);
                assert.deepEqual(await importImage('assets', presetId), [image, frame]);
            }
        } finally {
            await fs.remove(root);
        }
    });
});
