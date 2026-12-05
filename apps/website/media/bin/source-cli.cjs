// Loaded by bin/stacktape. The bundle path matches DEV_TMP_FOLDER_PATH in apps/cli/src/config/project-paths.ts.
const { join } = require('node:path');

require(join(__dirname, '..', '..', '..', 'cli', 'node_modules', '__dev-tmp', 'cli.js')).runUsingCli();
