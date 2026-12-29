// The temporary folders of the tests of scripts/. A test file imports `tempFolder` and makes its
// folders with it. They are removed when the tests of the file end, passed or failed.
// Copied from scripts/temp-folder.mjs of peta-journal.
//
// Why: tests that called mkdtemp themselves left their folders, and filled the temporary folder
// of the machine in the end (peta-journal #1407).
//
// A test process that is killed removes nothing: the hook below does not run then.

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after } from 'node:test';

const made = [];

// Not a hook of each test: a helper of a test file has no test to hang it on. This file is
// evaluated outside every test, so the hook belongs to the whole run of the test file
after(() => {
    for (const dir of made.splice(0)) remove(dir);
});

// On Windows a process that is still ending, or a scan of the files, can hold a file for a
// moment. The removal tries again for about a second. If it still fails there, the folder stays
// and the reason is printed, and no test fails for it: the tests themselves passed. On the other
// systems nothing holds a file like that, so a failure is an error of the test file.
function remove(dir) {
    try {
        rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    } catch (error) {
        if (process.platform !== 'win32') throw error;
        console.warn(`the temporary folder ${dir} stays: ${error.message}`);
    }
}

/** Makes a new folder under the temporary folder of the OS. Its name starts with `prefix`. */
export function tempFolder(prefix) {
    const dir = mkdtempSync(join(tmpdir(), prefix));
    made.push(dir);
    return dir;
}
