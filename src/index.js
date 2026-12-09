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

/** The LTS releases of the list as X.Y.Z, newest first. */
export function ltsVersions(index) {
    if (!Array.isArray(index)) throw new Error("the Node.js release list is not a list");
    const lts = index.filter(isLts).map((entry) => bare(entry.version));
    if (lts.length === 0) throw new Error("the Node.js release list names no LTS release");
    return lts.sort((a, b) => compareVersions(b, a));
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

/** The command line or the options were misused. The command exits with 2. */
export class UsageError extends Error {}

export const HUB_URL = "https://hub.docker.com/v2";

/**
 * Splits an image template such as `node:{version}-alpine` into the Docker Hub
 * namespace, the repository and the tag template. Only Docker Hub is supported:
 * a template that names another registry is refused.
 */
export function parseImageTemplate(template) {
    if (typeof template !== "string" || template === "") throw new UsageError("--image needs a template");
    const path = template.split("/");
    if (path.length > 2) throw new UsageError(`"${template}": use node:{version} or owner/repo:{version}`);
    if (path.length === 2 && (/[.:]/.test(path[0]) || path[0] === "localhost")) {
        throw new UsageError(`"${template}" names a registry host: only Docker Hub is supported`);
    }
    const [namespace, rest] = path.length === 2 ? path : ["library", path[0]];
    const colon = rest.indexOf(":");
    if (colon < 1) throw new UsageError(`"${template}" has no tag: write it as repo:tag, for example node:{version}-alpine`);
    const repository = rest.slice(0, colon);
    const tag = rest.slice(colon + 1);
    if (!tag.includes("{version}")) throw new UsageError(`"${template}" has no {version} in its tag`);
    return { namespace, repository, tag };
}

/**
 * Asks Docker Hub whether a tag exists, with retries. 200 means yes and 404 means
 * no. Any other answer, a network error or a timeout throws: only a 404 is
 * allowed to send the caller to an older version.
 */
async function tagExists(url, { fetchImpl, attempts, delayMs, timeoutMs, log }) {
    let failure;
    for (let attempt = 1; attempt <= attempts; attempt++) {
        try {
            const response = await fetchImpl(url, { signal: AbortSignal.timeout(timeoutMs) });
            if (response.status === 200) return true;
            if (response.status === 404) return false;
            throw new Error(`HTTP ${response.status}`);
        } catch (error) {
            failure = error;
            log(`[node-lts] cannot ask ${url} (attempt ${attempt} of ${attempts}): ${error.message}`);
            if (attempt < attempts) await new Promise((resolve) => setTimeout(resolve, delayMs));
        }
    }
    throw new Error(`cannot tell if Docker Hub has the image: ${failure.message}`, { cause: failure });
}

/**
 * The newest LTS version for which the Docker image exists. An image often comes
 * hours or days after the release, so the newest LTS may have none yet.
 *
 * It walks back from the newest LTS release, and only a 404 from Docker Hub
 * sends it to the next one. It skips at most `maxSkipped` versions: a template
 * that is wrong would otherwise walk back for years.
 *
 * Returns `{ version, newest, skipped }`: the version to use, the newest LTS
 * version, and the images that were missing, newest first.
 */
export async function fetchNewestLtsWithImage({
    image,
    fetchImpl = fetch,
    attempts = 3,
    delayMs = 5000,
    timeoutMs = 30_000,
    maxSkipped = 3,
    log = (message) => console.error(message)
} = {}) {
    if (!(attempts >= 1)) throw new Error(`attempts must be at least 1, not ${attempts}`);
    const { namespace, repository, tag } = parseImageTemplate(image);
    let versions;
    let failure;
    for (let attempt = 1; attempt <= attempts && !versions; attempt++) {
        try {
            const response = await fetchImpl(INDEX_URL, { signal: AbortSignal.timeout(timeoutMs) });
            if (!response.ok) throw new Error(`HTTP ${response.status}`);
            versions = ltsVersions(await response.json());
        } catch (error) {
            failure = error;
            log(`[node-lts] cannot resolve from ${INDEX_URL} (attempt ${attempt} of ${attempts}): ${error.message}`);
            if (attempt < attempts) await new Promise((resolve) => setTimeout(resolve, delayMs));
        }
    }
    if (!versions) throw new Error(`cannot resolve the newest Node.js LTS: ${failure.message}`, { cause: failure });

    const skipped = [];
    for (const version of versions.slice(0, maxSkipped + 1)) {
        const wanted = tag.replaceAll("{version}", version);
        const name = `${repository}:${wanted}`;
        const url = `${HUB_URL}/namespaces/${encodeURIComponent(namespace)}/repositories/${encodeURIComponent(repository)}/tags/${encodeURIComponent(wanted)}`;
        if (await tagExists(url, { fetchImpl, attempts, delayMs, timeoutMs, log })) {
            return { version, newest: versions[0], skipped };
        }
        const shown = namespace === "library" ? name : `${namespace}/${name}`;
        skipped.push({ version, image: shown });
        log(`[node-lts] SKIPPED v${version}: Docker Hub has no ${shown} yet`);
    }
    throw new Error(
        `Docker Hub has no image for the ${skipped.length} newest LTS versions (${skipped.map((s) => s.image).join(", ")}); ` +
            "check the template, or raise maxSkipped"
    );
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
