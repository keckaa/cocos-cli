'use strict';

const { existsSync } = require('node:fs');
const { join } = require('node:path');

// Used before npm install as well as by the compiled loader and runtime digest.
module.exports = function nodeAdapters(root) {
    function adapter(name, source) {
        const compiled = join(root, 'bin', '.editor', name);
        return existsSync(compiled) ? compiled : join(root, 'platforms', 'nodejs', source, 'index.js');
    }
    return { web: adapter('web-adapter.js', 'builtin'), engine: adapter('engine-adapter.js', 'engine') };
};
