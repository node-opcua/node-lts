#!/usr/bin/env node
/**
 * Releases the package.
 *
 *   node scripts/release.mjs <patch|minor|major|x.y.z> [--dry-run] [--no-push]
 *       On the developer machine: sets the version, commits, tags, pushes, and reads
 *       the tag back. Nothing is published from this mode.
 *
 *   node scripts/release.mjs --publish <tag>
 *       In the job of a tag: checks the tag, then runs `npm publish`.
 *
 * The publishing remote is the one that pushes to `repository.url` of package.json,
 * whatever its name: that repository runs the publish job. A tag pushed anywhere else
 * publishes nothing, so without such a remote the script stops.
 *
 * A second remote named `gitlab`, when there is one, then receives the same push, so
 * that its copy does not fall behind. If it cannot, the release stands and the script
 * ends in error.
 *
 * The release commit holds package.json and package-lock.json only, and the tag `v<version>`
 * is on it. The checks before anything is written:
 *   - a publishing remote exists, and the publish workflow is in HEAD;
 *   - the branch is `main`, the tree is clean, and HEAD is `main` of the publishing remote;
 *   - the tag does not exist, here or on the remote;
 *   - the version is not on the registry.
 * `--dry-run` runs the checks and prints the commands without running one that writes.
 * `--no-push` stops after the commit and the tag, to look at them first.
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const BRANCH = "main";
const WORKFLOW = ".github/workflows/publish.yml";
const COPY = "gitlab";
const VERSION = /^(\d+)\.(\d+)\.(\d+)$/;

/** The version that `request` (patch, minor, major or x.y.z) gives after `current`. */
export function nextVersion(current, request) {
    const now = VERSION.exec(current);
    if (!now) {
        throw new Error(`the current version "${current}" is not x.y.z`);
    }
    const [major, minor, patch] = now.slice(1).map(Number);
    if (request === "patch") return `${major}.${minor}.${patch + 1}`;
    if (request === "minor") return `${major}.${minor + 1}.0`;
    if (request === "major") return `${major + 1}.0.0`;
    const asked = VERSION.exec(request ?? "");
    if (!asked) {
        throw new Error(`"${request}" is not patch, minor, major or a version x.y.z`);
    }
    const [a, b, c] = asked.slice(1).map(Number);
    const higher = a > major || (a === major && (b > minor || (b === minor && c > patch)));
    if (!higher) {
        throw new Error(`${request} is not higher than the current version ${current}`);
    }
    return request;
}

/** Why `tag` cannot publish the package at `version`, as lines. Empty when it can. */
export function tagProblems(tag, version) {
    if (!/^v\d+\.\d+\.\d+$/.test(tag ?? "")) {
        return [`the tag "${tag}" is not v<x.y.z>`];
    }
    if (tag !== `v${version}`) {
        return [`the tag ${tag} is not the version of package.json (${version}): set the version, then tag (scripts/release.mjs)`];
    }
    return [];
}

/** "host/owner/name" in lower case, from any usual way to write a repository URL, or undefined. */
export function repositoryId(url) {
    const text = String(url ?? "").trim().replace(/^git\+/, "");
    // scheme://[user@]host[:port]/path, or the short form [user@]host:path. A host of one
    // letter is a Windows drive, not a host.
    const found = /^(?:(?:https?|ssh|git):\/\/(?:[^@/]*@)?([^/:]+)(?::\d+)?\/|(?:[^@/:]+@)?([^/:]{2,}):(?!\/))(.+?)(?:\.git)?\/?$/.exec(
        text
    );
    return found ? `${found[1] ?? found[2]}/${found[3]}`.toLowerCase() : undefined;
}

/**
 * The remote whose every push URL is the repository of `repositoryUrl`. Throws when there
 * is none. `remotes` is a list of `{ name, pushUrls }`.
 */
export function publishingRemote(remotes, repositoryUrl) {
    const wanted = repositoryId(repositoryUrl);
    if (!wanted) {
        throw new Error('package.json has no usable "repository.url": it names the repository that publishes');
    }
    const found = remotes.find((r) => r.pushUrls.length > 0 && r.pushUrls.every((url) => repositoryId(url) === wanted));
    if (!found) {
        // Names and repositories only: a URL may carry a credential.
        const seen = remotes.map((r) => `  ${r.name} -> ${r.pushUrls.map((url) => repositoryId(url) ?? "?").join(", ")}`);
        throw new Error(
            [
                `no git remote pushes to ${wanted}, where the publish job runs.`,
                "A tag pushed anywhere else publishes nothing.",
                ...seen,
                `add it with: git remote add <name> <url of ${wanted}>`
            ].join("\n")
        );
    }
    return { name: found.name, url: found.pushUrls[0], id: wanted };
}

/** Throws unless `lsRemote`, the output of `git ls-remote --tags`, shows `tag` on `commit`. */
export function assertTagOnRemote(lsRemote, tag, commit) {
    const refs = new Map(
        lsRemote
            .split("\n")
            .filter(Boolean)
            .map((line) => line.trim().split(/\s+/).reverse())
    );
    // An annotated tag is listed twice: the tag object, and with ^{} the commit it is on.
    const target = refs.get(`refs/tags/${tag}^{}`) ?? refs.get(`refs/tags/${tag}`);
    if (target !== commit) {
        const found = target ? `is on ${target.slice(0, 8)}, not on ${commit.slice(0, 8)}` : "is not there";
        throw new Error(`the tag ${tag} ${found} in the publishing repository: nothing will publish this release`);
    }
}

function run(command, args, { allowFailure = false, show = false } = {}) {
    const options = { cwd: ROOT, encoding: "utf-8", stdio: show ? "inherit" : "pipe" };
    // npm is a .cmd file on Windows: it needs a shell, which takes one command line.
    // Its arguments here are a checked version, the package name and fixed words.
    const result =
        command === "npm"
            ? spawnSync(`npm ${args.join(" ")}`, { ...options, shell: true })
            : spawnSync(command, args, options);
    const text = `${result.stdout ?? ""}${result.stderr ?? ""}`.trim();
    if (result.status !== 0 && !allowFailure) {
        throw new Error(`${command} ${args.join(" ")} failed:\n${text}`);
    }
    return { status: result.status, text, stdout: (result.stdout ?? "").trim() };
}

const manifest = () => JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf-8"));

/** True when `name@version` is on the registry of the package. */
function isPublished(name, version) {
    const registry = manifest().publishConfig?.registry;
    const args = ["view", `${name}@${version}`, "version", ...(registry ? ["--registry", registry] : [])];
    const result = run("npm", args, { allowFailure: true });
    if (result.status === 0) {
        return result.text.split("\n").some((line) => line.trim() === version);
    }
    if (/E404|404 Not Found|is not in this registry/.test(result.text)) {
        return false;
    }
    throw new Error(`cannot read the registry:\n${result.text}`);
}

function assertCleanTree() {
    const dirty = run("git", ["status", "--porcelain"]).text;
    if (dirty) {
        throw new Error(`the tree is not clean:\n${dirty}`);
    }
}

function findPublishingRemote() {
    const remotes = run("git", ["remote"])
        .stdout.split("\n")
        .filter(Boolean)
        .map((name) => ({
            name,
            pushUrls: run("git", ["remote", "get-url", "--push", "--all", name]).stdout.split("\n").filter(Boolean)
        }));
    return publishingRemote(remotes, manifest().repository?.url);
}

/** The commit of `main` in the publishing repository, read from it now. */
function remoteMain(remote) {
    run("git", ["fetch", remote.url, BRANCH]);
    return run("git", ["rev-parse", "FETCH_HEAD"]).stdout;
}

const remoteTag = (remote, tag) => run("git", ["ls-remote", "--tags", remote.url, `refs/tags/${tag}`, `refs/tags/${tag}^{}`]).stdout;

/** Pushes the release to the copy remote, if any. Returns the exit code of the release. */
function updateCopy(publishing, tag) {
    if (publishing.name === COPY || !run("git", ["remote"]).stdout.split("\n").includes(COPY)) {
        return 0;
    }
    const args = ["push", "--atomic", COPY, BRANCH, tag];
    const result = run("git", args, { allowFailure: true });
    if (result.status !== 0) {
        console.error(
            `release: ${tag} is released, but the copy on the remote "${COPY}" was NOT updated:\n${result.text}\nOnce the cause is fixed: git ${args.join(" ")}`
        );
        return 1;
    }
    console.log(`The copy on "${COPY}" has ${tag} too.`);
    return 0;
}

function release(request, { dryRun, push }) {
    const { name, version: current } = manifest();
    const version = nextVersion(current, request);
    const tag = `v${version}`;

    const remote = findPublishingRemote();
    if (run("git", ["cat-file", "-e", `HEAD:${WORKFLOW}`], { allowFailure: true }).status !== 0) {
        throw new Error(`${WORKFLOW} is not in HEAD: no job would publish the tag`);
    }

    const branch = run("git", ["rev-parse", "--abbrev-ref", "HEAD"]).text;
    if (branch !== BRANCH) {
        throw new Error(`the branch is ${branch}: a release is made from ${BRANCH}`);
    }
    assertCleanTree();
    const head = run("git", ["rev-parse", "HEAD"]).stdout;
    const published = remoteMain(remote);
    if (head !== published) {
        throw new Error(
            `HEAD (${head.slice(0, 8)}) is not ${BRANCH} of ${remote.id} (${published.slice(0, 8)}): pull or push first`
        );
    }
    if (run("git", ["tag", "--list", tag]).stdout || remoteTag(remote, tag)) {
        throw new Error(`the tag ${tag} exists`);
    }
    if (isPublished(name, version)) {
        throw new Error(`${name}@${version} is on the registry`);
    }

    const steps = [
        ["npm", ["version", version, "--no-git-tag-version"]],
        ["git", ["add", "package.json", "package-lock.json"]],
        ["git", ["commit", "-m", `chore(release): ${tag}`]],
        ["git", ["tag", "-a", tag, "-m", `version ${version}`]]
    ];
    const pushArgs = ["push", "--atomic", remote.name, BRANCH, tag];
    console.log(`${name}: ${current} -> ${version}, published from ${remote.id}${dryRun ? " (dry run: nothing is written)" : ""}`);
    for (const [command, args] of [...steps, ...(push ? [["git", pushArgs]] : [])]) {
        console.log(`  ${command} ${args.join(" ")}`);
    }
    if (dryRun) {
        return 0;
    }
    for (const [command, args] of steps) {
        run(command, args);
    }
    if (!push) {
        console.log(`Not pushed, so nothing will publish. To release: git ${pushArgs.join(" ")}`);
        return 0;
    }
    try {
        run("git", pushArgs);
    } catch (error) {
        throw new Error(
            `${error.message}\nThe release commit and ${tag} may be local only. Once the cause is fixed: git ${pushArgs.join(" ")}`
        );
    }
    assertTagOnRemote(remoteTag(remote, tag), tag, run("git", ["rev-parse", "HEAD"]).stdout);
    console.log(`${tag} is in ${remote.id}.`);
    console.log(`Nothing is published until its publish job ends: https://${remote.id}/actions`);
    console.log(`Then check: npm view ${name}@${version} version`);
    return updateCopy(remote, tag);
}

function publish(tag) {
    const { name, version } = manifest();
    const problems = tagProblems(tag, version);
    if (problems.length > 0) {
        throw new Error(problems.join("\n"));
    }
    assertCleanTree();
    // A tag on a commit that is not on main would publish code that nobody merged.
    const mainCommit = remoteMain(findPublishingRemote());
    if (run("git", ["merge-base", "--is-ancestor", "HEAD", mainCommit], { allowFailure: true }).status !== 0) {
        throw new Error(`the commit of ${tag} is not on ${BRANCH}`);
    }
    if (isPublished(name, version)) {
        console.log(`${name}@${version} is on the registry: nothing to publish.`);
        return;
    }
    // Shown, not captured: npm may ask for a one-time password.
    run("npm", ["publish"], { show: true });
    console.log(`Published ${name}@${version}.`);
}

function main(argv) {
    const flags = new Set(argv.filter((a) => a.startsWith("--")));
    const [first] = argv.filter((a) => !a.startsWith("--"));
    if (flags.has("--publish")) {
        publish(first);
        return 0;
    }
    if (!first) {
        console.error("usage: release.mjs <patch|minor|major|x.y.z> [--dry-run] [--no-push]\n       release.mjs --publish <tag>");
        return 2;
    }
    return release(first, { dryRun: flags.has("--dry-run"), push: !flags.has("--no-push") });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    try {
        process.exitCode = main(process.argv.slice(2));
    } catch (error) {
        console.error(`release: ${error.message}`);
        process.exitCode = 1;
    }
}
