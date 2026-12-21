const fs = require('fs');
const path = require('path');
const https = require('https');
const http = require('http');
const { execFile, execSync } = require('child_process');
const runFile = require('node:util').promisify(execFile);
const { pipeline } = require('node:stream/promises');

// 工具配置
const tools = {
    win32: [
        {
            url: 'http://download.cocos.com/CocosSDK/tools/unzip.exe',
            dist: 'unzip.exe',
            entries: ['unzip.exe'],
            mcp: true,
        },
        {
            url: 'http://download.cocos.com/CocosSDK/tools/PVRTexToolCLI_win32_20251028.zip',
            dist: 'PVRTexTool_win32',
            entries: ['PVRTexToolCLI.exe'],
            essential: true,
        },
        {
            url: 'http://download.cocos.com/CocosSDK/tools/mali_win32.zip',
            dist: 'mali_win32',
            entries: ['etcpack.exe', 'convert.exe'],
            essential: true,
        },
        {
            url: 'http://download.cocos.com/CocosSDK/tools/libwebp_win32.zip',
            dist: 'libwebp_win32',
            entries: ['bin/cwebp.exe'],
            essential: true,
        },
        {
            url: 'http://download.cocos.com/CocosSDK/tools/openSSLWin64.zip',
            dist: 'openSSLWin64',
            entries: ['bin/openssl.exe'],
        },
        {
            url: 'http://download.cocos.com/CocosSDK/tools/Python27-win32.zip',
            dist: 'Python27-win32',
            entries: ['Python27/python.exe'],
        },
        {
            url: 'http://download.cocos.com/CocosSDK/tools/astcenc/astcenc-win32-5.2.0-250220.zip',
            dist: 'astc-encoder',
            entries: ['astcenc.exe'],
            essential: true,
        },
        {
            url: 'http://download.cocos.com/CocosSDK/tools/xiaomi-pack-tools-win32-202404.zip',
            dist: 'xiaomi-pack-tools',
            entries: ['package.json', 'node_modules/quickgame-cli/bin/index.js'],
        },
        {
            url: 'http://download.cocos.com/CocosSDK/tools/lightmap-tools-win32-230525.zip',
            dist: 'lightmap-tools',
            entries: ['LightFX.exe'],
            essential: true,
        },
        {
            url: 'http://download.cocos.com/CocosSDK/tools/uvunwrap_win32_221025.zip',
            dist: 'LightFX',
            entries: ['uvunwrap.exe'],
            essential: true,
        },
        {
            url: 'http://download.cocos.com/CocosSDK/tools/cmft_win32_x64-20230323.zip',
            dist: 'cmft',
            entries: ['cmftRelease64.exe'],
            essential: true,
        },
        {
            url: 'http://download.cocos.com/CocosSDK/tools/cmake-4.4.2-windows-x86_64.zip',
            dist: 'cmake',
            entries: ['bin/cmake.exe'],
            essential: true,
        },
        // 注意：windows-process-tree 的 URL 可能已失效，暂时注释
        // {
        //     url: 'http://ftp.cocos.org/TestBuilds/Editor-3d/npm/windows-process-tree-0.6.0-28.0.0_win32.zip',
        //     dist: 'windows-process-tree',
        // }
    ],
    darwin: [
        {
            url: 'http://download.cocos.com/CocosSDK/tools/PVRTexToolCLI_darwin_20251028.zip',
            dist: 'PVRTexTool_darwin',
            entries: ['PVRTexToolCLI'],
            essential: true,
        },
        {
            url: 'http://download.cocos.com/CocosSDK/tools/mali_darwin.zip',
            dist: 'mali_darwin',
            entries: ['etcpack', 'convert'],
            essential: true,
        },
        {
            url: 'http://download.cocos.com/CocosSDK/tools/libwebp-1.4.0-mac-universal.zip',
            dist: 'libwebp_darwin',
            entries: ['bin/cwebp'],
            essential: true,
        },
        {
            url: 'http://download.cocos.com/CocosSDK/tools/astcenc/astcenc-darwin-5.2.0-250220.zip',
            dist: 'astc-encoder',
            entries: ['astcenc'],
            essential: true,
        },
        {
            url: 'http://download.cocos.com/CocosSDK/tools/xiaomi-pack-tools-darwin-202404.zip',
            dist: 'xiaomi-pack-tools',
            entries: ['package.json', 'node_modules/quickgame-cli/bin/index.js'],
        },
        {
            url: 'http://download.cocos.com/CocosSDK/tools/lightmap-tools-darwin-20241217.zip',
            dist: 'lightmap-tools',
            entries: ['LightFX'],
            essential: true,
        },
        {
            url: 'http://download.cocos.com/CocosSDK/tools/uvunwrap_darwin_20241217.zip',
            dist: 'LightFX',
            entries: ['uvunwrap'],
            essential: true,
        },
        {
            url: 'http://download.cocos.com/CocosSDK/tools/cmft-darwin-20231124.zip',
            dist: 'cmft',
            entries: ['cmftRelease64'],
            essential: true,
        },
        {
            url: 'http://download.cocos.com/CocosSDK/tools/cmake-4.4.2-macos-universal.zip',
            dist: 'cmake',
            entries: ['bin/cmake'],
            essential: true,
        },
        {
            url: 'http://download.cocos.com/CocosSDK/tools/process-info-20231116-darwin.zip',
            dist: 'process-info',
            entries: ['mac_arm.node', 'mac_x64.node'],
        }
    ],
    common: [
        {
            url: 'http://download.cocos.com/CocosSDK/tools/quickgame-toolkit.zip',
            dist: 'quickgame-toolkit',
            entries: ['package.json', 'lib/bin/index.js'],
        },
        {
            url: 'http://download.cocos.com/CocosSDK/tools/huawei-rpk-tools.zip',
            dist: 'huawei-rpk-tools',
            entries: ['index.js', 'package.json'],
        },
        {
            url: 'http://download.cocos.com/CocosSDK/tools/debug.keystore-201112.zip',
            dist: 'keystore',
            entries: ['debug.keystore'],
            mcp: true,
        }
    ]
};

// 工具类
class ToolDownloader {
    constructor(args = process.argv.slice(2)) {
        this.scriptDir = __dirname;
        this.projectRoot = path.dirname(this.scriptDir);
        this.toolsDir = path.join(this.projectRoot, 'static', 'tools');
        this.tempDir = path.join(this.projectRoot, '.temp');
        this.platform = process.platform;
        // 只用系统自带的 bsdtar，PATH 中的其他 tar 不一定支持 ZIP。
        if (this.platform === 'win32' && process.env.SystemRoot) {
            const tar = path.join(process.env.SystemRoot, 'System32', 'tar.exe');
            if (fs.existsSync(tar)) this.windowsTar = tar;
        }
        this.mcp = args.includes('--mcp');
        this.minimal = args.includes('--minimal');
        this.manifestPath = path.join(this.toolsDir, 'manifest.json');

        if (this.mcp) {
            console.log('正在准备 MCP 工具，完整工具集可通过 npm run download-tools 补齐');
        } else if (this.minimal) {
            console.log('🚀 正在以最小依赖模式 (minimal) 运行，仅下载测试必需工具...');
        }

        this.manifest = {};
        this.manifestDirty = false;
    }

    // 确保目录存在
    ensureDir(dirPath) {
        if (!fs.existsSync(dirPath)) {
            fs.mkdirSync(dirPath, { recursive: true });
            console.log(`📁 创建目录: ${path.relative(this.projectRoot, dirPath)}`);
        }
    }

    // 加载 manifest
    loadManifestLocalFile() {
        if (fs.existsSync(this.manifestPath)) {
            try {
                const data = fs.readFileSync(this.manifestPath, 'utf-8');
                const manifest = JSON.parse(data);
                if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) throw new Error('格式无效');
                return manifest;
            } catch (error) {
                console.warn(`⚠️  无法读取 manifest.json: ${error.message}`);
                return {};
            }
        }
        return {};
    }

    recordTool(tool) {
        this.manifest[tool.dist] = { url: tool.url, timestamp: new Date().toISOString() };
        this.manifestDirty = true;
    }

    saveManifest() { // 先写临时文件，再 rename，避免写入一半导致文件损坏
        const tempManifestPath = this.manifestPath + '.tmp';
        fs.writeFileSync(tempManifestPath, JSON.stringify(this.manifest, null, 2), 'utf-8');
        fs.renameSync(tempManifestPath, this.manifestPath);
        console.log(`📝 更新 manifest.json`);
    }

    // 下载文件（带重试机制）
    async downloadFile(url, destPath, retries = 3) {
        for (let attempt = 1; attempt <= retries; attempt++) {
            try {
                await this._downloadFileSingle(url, destPath);
                return; // 成功则退出
            } catch (error) {
                console.log(`\n⚠️  下载失败 (尝试 ${attempt}/${retries}): ${error.message}`);

                // 清理失败的文件
                if (fs.existsSync(destPath)) {
                    fs.unlinkSync(destPath);
                }

                if (attempt === retries) {
                    throw error; // 最后一次尝试失败，抛出错误
                }

                // 等待一段时间后重试
                const delay = Math.min(1000 * Math.pow(2, attempt - 1), 5000);
                console.log(`⏳ ${delay}ms 后重试...`);
                await new Promise(resolve => setTimeout(resolve, delay));
            }
        }
    }

    async _downloadFileSingle(url, destPath, redirects = 5) {
        console.log(`📥 下载: ${url}`);
        const protocol = url.startsWith('https:') ? https : http;
        const response = await new Promise((resolve, reject) => {
            const request = protocol.get(url, resolve);
            request.on('error', reject);
            request.setTimeout(120000, () => request.destroy(new Error('下载超时 (120秒)')));
        });
        if (response.statusCode !== 200) {
            response.resume();
            const location = response.headers.location;
            if ([301, 302, 303, 307, 308].includes(response.statusCode) && location && redirects > 0) {
                return this._downloadFileSingle(new URL(location, url).href, destPath, redirects - 1);
            }
            throw new Error(`HTTP ${response.statusCode}: ${url}`);
        }
        const total = Number(response.headers['content-length']);
        let received = 0;
        response.on('data', chunk => {
            received += chunk.length;
            if (total > 0) {
                const progress = (received / total * 100).toFixed(1);
                process.stdout.write(`\r📥 下载进度: ${progress}% (${this.formatBytes(received)}/${this.formatBytes(total)})`);
            }
        });
        // Wait for both ends, including premature response close and disk write errors.
        await pipeline(response, fs.createWriteStream(destPath));
        if (!received || (total && received !== total)) throw new Error(`下载不完整: ${url}`);
        console.log(`\n✅ 下载完成: ${path.basename(destPath)}`);
    }

    async extractFile(zipPath, extractDir) {
        console.log(`📦 解压: ${path.basename(zipPath)}`);
        if (this.windowsTar) {
            // Expand-Archive 逐项处理大量小文件很慢。解压失败直接交给原有暂存清理流程。
            await runFile(this.windowsTar, ['-xf', zipPath, '-C', extractDir]);
        } else if (this.platform === 'win32') {
            await runFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
                'Expand-Archive -LiteralPath $env:COCOS_ZIP -DestinationPath $env:COCOS_OUT -Force -ErrorAction Stop'],
                { env: { ...process.env, COCOS_ZIP: zipPath, COCOS_OUT: extractDir } });
        } else {
            await runFile('unzip', ['-qo', zipPath, '-d', extractDir]);
        }
    }

    // 格式化字节数
    formatBytes(bytes) {
        if (bytes === 0) return '0 B';
        const k = 1024;
        const sizes = ['B', 'KB', 'MB', 'GB'];
        const i = Math.floor(Math.log(bytes) / Math.log(k));
        return parseFloat((bytes / Math.pow(k, i)).toFixed(1)) + ' ' + sizes[i];
    }

    // 检查解压工具是否可用
    checkExtractTools() {
        if (this.windowsTar) return true;
        try {
            if (this.platform === 'win32') {
                execSync('powershell -Command "Get-Command Expand-Archive"', { stdio: 'pipe' });
            } else {
                execSync('which unzip', { stdio: 'pipe' });
            }
            return true;
        } catch {
            return false;
        }
    }

    // 检查文件是否需要解压
    isArchiveFile(filePath) {
        const ext = path.extname(filePath).toLowerCase();
        return ['.zip', '.tar', '.gz', '.7z', '.rar'].includes(ext);
    }

    // 复制文件到目标目录
    async copyFile(sourcePath, targetDir) {
        console.log(`📋 复制: ${path.basename(sourcePath)}`);

        try {
            const fileName = path.basename(sourcePath);
            const targetPath = path.join(targetDir, fileName);

            // 确保目标目录存在
            this.ensureDir(targetDir);

            // 复制文件
            fs.copyFileSync(sourcePath, targetPath);
            console.log(`✅ 复制完成: ${fileName}`);
        } catch (error) {
            throw new Error(`复制失败: ${error.message}`);
        }
    }

    missingEntry(tool, dir) {
        return tool.entries.find(name => {
            const stat = fs.statSync(path.join(dir, name), { throwIfNoEntry: false });
            return !stat?.isFile() || !stat.size;
        });
    }

    async processTool(tool, index, total) {
        console.log(`\n[${index + 1}/${total}] 处理: ${tool.dist}`);
        const target = path.join(this.toolsDir, tool.dist);
        const backup = path.join(this.toolsDir, '.' + tool.dist + '.previous');
        const staging = path.join(this.toolsDir, '.' + tool.dist + '.installing');
        const archive = path.join(this.tempDir, path.basename(tool.url));
        try {
            // A previous process may have exited between the two directory renames.
            if (fs.existsSync(backup)) {
                if (!fs.existsSync(target)) {
                    fs.renameSync(backup, target);
                } else if (!this.missingEntry(tool, target)) {
                    fs.rmSync(backup, { recursive: true });
                } else {
                    throw new Error(`工具目录不完整，已保留上次备份，请检查 ${backup}`);
                }
            }
            fs.rmSync(staging, { recursive: true, force: true });
            const existing = this.manifest[tool.dist];
            if ((!existing || existing.url === tool.url) && !this.missingEntry(tool, target)) {
                if (!existing) this.recordTool(tool);
                console.log(`⏭️  跳过 ${tool.dist} (未变化)`);
                return { success: true, skipped: true };
            }

            await this.downloadFile(tool.url, archive);
            fs.mkdirSync(staging);
            if (this.isArchiveFile(archive)) {
                await this.extractFile(archive, staging);
            } else {
                await this.copyFile(archive, staging);
            }
            const missing = this.missingEntry(tool, staging);
            if (missing) throw new Error(`工具缺少有效文件: ${missing}`);
            if (this.platform === 'darwin') await runFile('chmod', ['-R', '+x', staging]);

            if (fs.existsSync(target)) fs.renameSync(target, backup);
            try {
                fs.renameSync(staging, target);
            } catch (error) {
                if (fs.existsSync(backup)) fs.renameSync(backup, target);
                throw error;
            }
            this.recordTool(tool);
            if (fs.existsSync(backup)) fs.rmSync(backup, { recursive: true });
            console.log(`✅ ${tool.dist} 处理完成`);

            // 在 CI 环境下打印目录结构，方便调试
            if (process.env.GITHUB_ACTIONS) {
                try {
                    const files = fs.readdirSync(target);
                    console.log(`🔎 [${tool.dist}] 目录内容: ${files.join(', ')}`);
                } catch {}
            }

            return { success: true, skipped: false };

        } catch (error) {
            console.error(`❌ ${tool.dist} 处理失败:`, error.message);
            return { success: false, error: error.message };
        } finally {
            try {
                fs.rmSync(archive, { force: true });
                fs.rmSync(staging, { recursive: true, force: true });
            } catch (error) {
                console.warn(`清理工具临时文件失败: ${error.message}`);
            }
        }
    }

    // 清理临时目录
    cleanupTempDir() {
        if (fs.existsSync(this.tempDir)) {
            try {
                const files = fs.readdirSync(this.tempDir);
                if (files.length === 0) {
                    fs.rmdirSync(this.tempDir);
                    console.log('🧹 清理临时目录');
                } else {
                    console.log(`⚠️  临时目录中还有 ${files.length} 个文件未清理`);
                }
            } catch (error) {
                console.log(`⚠️  清理临时目录失败: ${error.message}`);
            }
        }
    }

    // 主函数
    async run() {
        // postinstall and manual downloads share the staging directories and manifest.
        const release = await require('proper-lockfile').lock(this.projectRoot, {
            lockfilePath: path.join(this.projectRoot, '.download-tools.lock'), stale: 120000,
        });
        try {
            await this.downloadTools();
        } finally {
            await release();
        }
    }

    async downloadTools() {
        console.log(`🖥️  当前平台: ${this.platform}`);

        // 检查解压工具
        if (!this.checkExtractTools()) {
            console.error('❌ 缺少解压工具，请安装 unzip (macOS/Linux) 或确保系统 tar.exe 或 PowerShell Expand-Archive 可用 (Windows)');
            throw new Error('缺少解压工具');
        }

        // 创建目录
        this.ensureDir(this.tempDir);
        this.ensureDir(this.toolsDir);
        this.manifest = this.loadManifestLocalFile();
        this.manifestDirty = false;

        // 获取工具列表
        const platformTools = tools[this.platform] || [];
        const commonTools = tools.common || [];
        let allTools = [...platformTools, ...commonTools];

        if (this.minimal || this.mcp) {
            // MCP 在 CI 基础工具之外还需要 Windows 资源解压和 Android 调试签名。
            allTools = allTools.filter(tool => tool.essential || (this.mcp && tool.mcp));
        }

        console.log(`📋 需要下载 ${allTools.length} 个工具文件\n`);

        let successCount = 0;
        let skipCount = 0;
        let failCount = 0;

        // 处理每个工具
        for (let i = 0; i < allTools.length; i++) {
            const result = await this.processTool(allTools[i], i, allTools.length);

            if (result.success) {
                if (result.skipped) {
                    skipCount++;
                } else {
                    successCount++;
                }
            } else {
                failCount++;
            }
        }

        // 仅在 manifest 有变化时保存（新建基线或下载成功）
        if (this.manifestDirty) {
            this.saveManifest();
        }
        // 清理临时目录
        this.cleanupTempDir();

        // 显示统计信息
        console.log(`\n🎉 处理完成!`);
        console.log(`✅ 成功: ${successCount}`);
        console.log(`⏭️ 跳过: ${skipCount}`);
        console.log(`❌ 失败: ${failCount}`);

        if (failCount > 0) {
            if (process.env.COCOS_STRICT_TOOL_DOWNLOADS === 'true') {
                throw new Error(`${failCount} 个工具下载失败`);
            }
            console.log(`\n💡 提示:`);
            console.log(`   - 失败的下载可能是网络问题或文件不存在`);
            console.log(`   - 可以重新运行脚本重试: npm run download-tools`);
            console.log(`   - 某些工具可能不是必需的，可以继续使用其他功能`);

            // 不强制退出，让用户决定是否继续
            console.log(`\n⚠️  有 ${failCount} 个工具下载失败，但脚本将继续完成`);
        } else {
            console.log(`\n🎊 所有工具下载成功！`);
        }
    }
}

// 运行脚本
if (require.main === module) {
    const downloader = new ToolDownloader();
    downloader.run().catch((error) => {
        console.error('❌ 脚本执行失败:', error.message);
        process.exit(1);
    });
}

module.exports = { ToolDownloader };
