const fs = require('node:fs');
const path = require('node:path');

// Source checkouts can compile before npm run build. Release packages only ship dist.
const source = fs.existsSync(path.join(__dirname, '../src/core/engine/compile-process.ts'));
if (source) require('tsx/cjs');
const { startCompileEngineProcess } = require(source
    ? '../src/core/engine/compile-process'
    : '../dist/core/engine/compile-process');

startCompileEngineProcess(process.argv.includes('--force')).catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
});
