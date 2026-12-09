// The command line. It only decides what to print and which code to exit with;
// bin/node-lts.js runs it.

import { assertRunningNode, banner, describeChange, fetchNewestLts, fetchNewestLtsWithImage, INDEX_URL, UsageError } from "./index.js";

const USAGE = `usage: node-lts resolve [--image <template>]
       node-lts check <version>
       node-lts announce <previous-version-or-empty> <next-version> <subject>`;

/**
 * Runs one command and returns the exit code: 0 done, 1 failed, 2 misused.
 * `resolve` puts the bare version on stdout and everything else on stderr, so
 * that `version=$(node-lts resolve)` holds the version and the log still shows
 * the banner.
 */
export async function run(argv, { out = console.log, err = console.error, fetchOptions = {} } = {}) {
    const [command, ...rest] = argv;
    try {
        if (command === "resolve" && rest.length === 0) {
            const version = await fetchNewestLts({ log: err, ...fetchOptions });
            err(banner(`RESOLVED NODE LTS: v${version}`, `from ${INDEX_URL}`));
            out(version);
            return 0;
        }
        if (command === "resolve" && rest.length === 2 && rest[0] === "--image") {
            const { version, newest, skipped } = await fetchNewestLtsWithImage({ image: rest[1], log: err, ...fetchOptions });
            const lines = [`RESOLVED NODE LTS: v${version}`, `from ${INDEX_URL}`];
            for (const miss of skipped) lines.push(`SKIPPED v${miss.version}: Docker Hub has no ${miss.image} yet`);
            if (skipped.length > 0) lines.push(`the newest LTS is v${newest}; this build uses v${version}`);
            err(banner(...lines));
            out(version);
            return 0;
        }
        if (command === "check" && rest.length === 1) {
            try {
                assertRunningNode(rest[0]);
            } catch (error) {
                err(banner(`FATAL: ${error.message}`));
                return 1;
            }
            out(`[node-lts] this job runs ${process.version}, the resolved Node.js LTS`);
            return 0;
        }
        if (command === "announce" && rest.length === 3) {
            out(describeChange(...rest).message);
            return 0;
        }
    } catch (error) {
        if (error instanceof UsageError) {
            err(`${error.message}
${USAGE}`);
            return 2;
        }
        err(`FATAL: ${error.message}`);
        return 1;
    }
    err(USAGE);
    return 2;
}
