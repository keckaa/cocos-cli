'use strict';

/* global after, before */

const { expect } = require('chai');
const fse = require('fs-extra');
const path = require('path');

const { AssetDB } = require('../dist/libs/asset-db');
const { Importer } = require('../dist/libs/importer');

describe('虚拟资源导入版本', () => {
    const PATH = {
        ROOT: path.join(__dirname, './virtual-import-version'),
        TARGET: path.join(__dirname, './virtual-import-version/target'),
        LIBRARY: path.join(__dirname, './virtual-import-version/library'),
        TEMP: path.join(__dirname, './virtual-import-version/temp'),
        FILE: path.join(__dirname, './virtual-import-version/target/animation.cached'),
    };

    let childVersionCode = 3;
    let failChildImport = false;
    let parentImportCount = 0;
    let childImportCount = 0;

    class ParentImporter extends Importer {
        get name() {
            return 'versioned-parent';
        }

        get versionCode() {
            return 1;
        }

        async import(asset) {
            parentImportCount++;
            // 模拟耗时导入期间，初始化记录的延迟保存已执行。
            database.dataManager.saveImmediate();
            await asset.saveToLibrary('.parent', 'parent');
            await asset.createSubAsset('animation', 'versioned-child');
            return true;
        }
    }

    class ChildImporter extends Importer {
        get name() {
            return 'versioned-child';
        }

        get versionCode() {
            return childVersionCode;
        }

        async import(asset) {
            childImportCount++;
            if (failChildImport) return false;
            await asset.saveToLibrary('.child', `version-${childVersionCode}`);
            return true;
        }
    }

    let database;

    before(async () => {
        fse.ensureDirSync(PATH.LIBRARY);
        fse.outputFileSync(PATH.FILE, 'animation');

        database = new AssetDB({
            name: 'virtual-import-version',
            target: PATH.TARGET,
            library: PATH.LIBRARY,
            temp: PATH.TEMP,
            level: 0,
        });
        database.importerManager.add(ParentImporter, ['.cached']);
        database.importerManager.add(ChildImporter, []);
        await database.start();
    });

    after(async () => {
        await database.stop();
        fse.removeSync(PATH.ROOT);
    });

    async function checkPersistedVersions() {
        await new Promise((resolve) => setTimeout(resolve, 600));
        const data = fse.readJSONSync(database.dataManager.file);
        const { uuid, subMetas } = fse.readJSONSync(PATH.FILE + '.meta');
        const [child] = Object.values(subMetas);
        expect(data[uuid].versionCode).to.equal(1);
        expect(data[child.uuid].versionCode).to.equal(childVersionCode);
    }

    it('父资源导入期间已写盘，完成后仍会保存父子资源的版本', async () => {
        expect(parentImportCount).to.equal(1);
        expect(childImportCount).to.equal(1);
        await checkPersistedVersions();
    });

    it('仅虚拟子资源的 versionCode 变更时会重新导入子资源', async () => {
        await database.stop();
        parentImportCount = 0;
        childImportCount = 0;
        childVersionCode = 4;

        await database.start();

        expect(parentImportCount).to.equal(0);
        expect(childImportCount).to.equal(1);
        await checkPersistedVersions();
    });

    it('子资源导入失败后普通刷新不重复尝试，重启后重新导入', async () => {
        childVersionCode++;
        childImportCount = 0;
        failChildImport = true;
        await database.refresh(PATH.FILE);
        await database.refresh(PATH.FILE);
        expect(childImportCount).to.equal(1);

        await database.stop();
        failChildImport = false;
        await database.start();
        expect(childImportCount).to.equal(2);
        await checkPersistedVersions();
    });
});
