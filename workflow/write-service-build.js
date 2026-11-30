const path = require('path');
const { execFileSync } = require('child_process');
const root = path.resolve(__dirname, '..');
const { writeServiceBuildManifest } = require('../dist/mcp/service-build.js');
const commit = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim();
writeServiceBuildManifest(root, commit);
