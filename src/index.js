// The newest Node.js LTS release listed by nodejs.org, resolved at build time.
//
// There is no fallback: when the list cannot be read, or holds something this
// code does not understand, the call fails. A cached or default version would
// be a pin that nobody knows about.

export const INDEX_URL = "https://nodejs.org/dist/index.json";

const VERSION = /^v?(\d+)\.(\d+)\.(\d+)$/;

function parts(version) {
    const m = typeof version === "string" ? VERSION.exec(version) : null;
    if (!m) throw new Error(`"${version}" is not a Node.js version X.Y.Z`);
    return m.slice(1).map(Number);
}

/** X.Y.Z, without the leading "v". */
const bare = (version) => parts(version).join(".");

/**
 * Negative, zero or positive, as `a` is older than, equal to or newer than `b`.
 * The numbers are compared as numbers: as strings, 9.0.0 sorts above 26.0.0.
 */
export function compareVersions(a, b) {
    const x = parts(a);
    const y = parts(b);
    return x[0] - y[0] || x[1] - y[1] || x[2] - y[2];
}

/**
 * `lts` is `false` for a release that is not LTS, and the code name of the line
 * otherwise. Any other value means the list no longer says what we think it
 * says. Skipping such an entry could keep a build on an old line without a
 * word, and accepting it could ship a release that is not LTS, so it fails.
 */
function isLts(entry) {
    if (entry?.lts === false) return false;
    if (typeof entry?.lts === "string" && entry.lts !== "") return true;
    throw new Error(
        `the Node.js release list has an unexpected "lts" value for ${entry?.version}: ${JSON.stringify(entry?.lts)}`
    );
}

/**
 * The highest LTS release of the list, as X.Y.Z. The order of the list is not
 * relied on.
 *
 * End-of-life lines keep their code name, so they pass the LTS test. They are
 * never the highest version, which is why no support date is read.
 */
export function newestLts(index) {
    if (!Array.isArray(index)) throw new Error("the Node.js release list is not a list");
    const lts = index.filter(isLts).map((entry) => bare(entry.version));
    if (lts.length === 0) throw new Error("the Node.js release list names no LTS release");
    return lts.reduce((best, version) => (compareVersions(version, best) > 0 ? version : best));
}

/** Reads the release list, with retries, and throws when it cannot. */
export async function fetchNewestLts({
    fetchImpl = fetch,
    attempts = 3,
    delayMs = 5000,
    timeoutMs = 30_000,
    log = (message) => console.error(message)
} = {}) {
    if (!(attempts >= 1)) throw new Error(`attempts must be at least 1, not ${attempts}`);
    let failure;
    for (let attempt = 1; attempt <= attempts; attempt++) {
        try {
            const response = await fetchImpl(INDEX_URL, { signal: AbortSignal.timeout(timeoutMs) });
            if (!response.ok) throw new Error(`HTTP ${response.status}`);
            return newestLts(await response.json());
        } catch (error) {
            failure = error;
            log(`[node-lts] cannot resolve from ${INDEX_URL} (attempt ${attempt} of ${attempts}): ${error.message}`);
            if (attempt < attempts) await new Promise((resolve) => setTimeout(resolve, delayMs));
        }
    }
    throw new Error(`cannot resolve the newest Node.js LTS: ${failure.message}`, { cause: failure });
}

/** Throws unless `running` (by default, this process) is exactly `version`. */
export function assertRunningNode(version, running = process.version) {
    const want = bare(version);
    const have = bare(running);
    if (have !== want) throw new Error(`this job runs v${have}, the build resolved v${want}`);
}

/** Lines framed by two rules, so that a build log cannot hide them. */
export function banner(...lines) {
    const rule = "=".repeat(70);
    return [rule, ...lines.map((line) => `  ${line}`), rule].join("\n");
}

/**
 * What to say when a build of `subject` is about to replace a published one: a
 * banner when the runtime changes, one line when it does not.
 *
 * `previous` is the version the published one runs, or empty when there is
 * nothing to compare with. A downgrade is named as such: a stale release list
 * would otherwise look like an ordinary change.
 */
export function describeChange(previous, next, subject) {
    const to = bare(next);
    const quiet = (message) => ({ changed: false, major: false, downgrade: false, message });
    if (previous === undefined || previous === null || previous === "") {
        return quiet(`[node-lts] no published ${subject} to compare with; this build runs v${to}`);
    }
    const from = bare(previous);
    if (from === to) return quiet(`[node-lts] ${subject} already runs v${to}: no runtime change`);

    const major = parts(from)[0] !== parts(to)[0];
    const downgrade = compareVersions(to, from) < 0;
    const headline = `NODE RUNTIME ${downgrade ? "DOWNGRADE" : "CHANGES"}${major ? " MAJOR VERSION" : ""}`;
    const lines = [`${headline}: v${from} -> v${to}`, `compared with the published ${subject}`];
    if (downgrade) {
        lines.push("The new runtime is OLDER than the published one.", "Check that the release list is current before shipping.");
    } else if (major) {
        lines.push("Nobody chose this by hand: the newest LTS is taken automatically.");
    }
    return { changed: true, major, downgrade, message: banner(...lines) };
}
