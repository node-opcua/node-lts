// scripts/release.mjs, run for real in throwaway repositories: the tag must reach the
// repository that publishes, or the release must fail. Nothing leaves the machine: the
// "GitHub" remote is served by fixtures/fake-ssh.mjs, the registry by a local server.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REGISTRY_PORT = 47631;
const PUBLISHING_URL = "git@github.com:node-opcua/node-lts.git";
const slashes = (file) => file.replaceAll("\\", "/");

const registry = http.createServer((_request, response) => {
    response.writeHead(404, { "content-type": "application/json" });
    response.end('{"error":"Not found"}');
});

before(() => new Promise((resolve) => registry.listen(REGISTRY_PORT, "127.0.0.1", resolve)));
after(() => new Promise((resolve) => registry.close(resolve)));

/** A project on main, pushed to its publishing repository, with `origin` somewhere else. */
function project(t) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "node-lts-release-"));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const at = (...parts) => path.join(dir, ...parts);
    const write = (file, content) => {
        fs.mkdirSync(path.dirname(at("work", file)), { recursive: true });
        fs.writeFileSync(at("work", file), content);
    };
    fs.writeFileSync(at("empty"), "");

    // No setting of this machine reaches the throwaway repositories: not its git
    // configuration (hooks, signing, URL rewrites), not its npm configuration.
    const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^npm_config_/i.test(key)));
    Object.assign(env, {
        GIT_CONFIG_GLOBAL: at("empty"),
        GIT_CONFIG_NOSYSTEM: "1",
        GIT_AUTHOR_NAME: "test",
        GIT_AUTHOR_EMAIL: "test.invalid",
        GIT_COMMITTER_NAME: "test",
        GIT_COMMITTER_EMAIL: "test.invalid",
        GIT_SSH_COMMAND: `"${slashes(process.execPath)}" "${slashes(path.join(HERE, "fixtures", "fake-ssh.mjs"))}"`,
        GIT_SSH_VARIANT: "simple",
        FAKE_SSH_REPOSITORY: slashes(at("publishing.git")),
        npm_config_userconfig: at("empty"),
        npm_config_update_notifier: "false"
    });
    const git = (cwd, ...args) => {
        const result = spawnSync("git", args, { cwd, env, encoding: "utf-8" });
        assert.equal(result.status, 0, `git ${args.join(" ")}\n${result.stderr}`);
        return result.stdout.trim();
    };

    git(dir, "init", "--quiet", "--bare", "-b", "main", "publishing.git");
    git(dir, "init", "--quiet", "--bare", "-b", "main", "elsewhere.git");
    git(dir, "init", "--quiet", "-b", "main", "work");
    const manifest = {
        name: "release-test",
        version: "1.0.0",
        repository: { type: "git", url: "git+https://github.com/node-opcua/node-lts.git" },
        publishConfig: { registry: `http://127.0.0.1:${REGISTRY_PORT}/` }
    };
    write("package.json", `${JSON.stringify(manifest, null, 2)}\n`);
    write(
        "package-lock.json",
        `${JSON.stringify({ name: "release-test", version: "1.0.0", lockfileVersion: 3, packages: { "": { name: "release-test", version: "1.0.0" } } }, null, 2)}\n`
    );
    write(".github/workflows/publish.yml", "name: publish\n");
    write("scripts/release.mjs", fs.readFileSync(path.join(HERE, "..", "scripts", "release.mjs"), "utf8"));

    const work = at("work");
    git(work, "add", "-A");
    git(work, "commit", "--quiet", "-m", "start");
    git(work, "remote", "add", "origin", slashes(at("elsewhere.git")));
    git(work, "remote", "add", "public", PUBLISHING_URL);
    git(work, "push", "--quiet", "public", "main");

    return {
        at,
        git: (...args) => git(work, ...args),
        tags: (repository) => git(at(repository), "tag", "--list"),
        version: () => JSON.parse(fs.readFileSync(at("work", "package.json"), "utf8")).version,
        // Not spawnSync: the registry server of this process must be able to answer.
        release: (...args) =>
            new Promise((resolve) => {
                const child = spawn(process.execPath, ["scripts/release.mjs", ...args], { cwd: work, env });
                let output = "";
                child.stdout.on("data", (chunk) => (output += chunk));
                child.stderr.on("data", (chunk) => (output += chunk));
                child.on("close", (status) => resolve({ status, output }));
            })
    };
}

describe("release: the tag reaches the repository that publishes", () => {
    it("pushes to it whatever the remote is called, and not to origin", async (t) => {
        const p = project(t);
        const result = await p.release("patch");
        assert.equal(result.status, 0, result.output);
        assert.match(result.output, /v1\.0\.1 is in github\.com\/node-opcua\/node-lts\./);
        assert.match(result.output, /Nothing is published until its publish job ends/);
        assert.equal(p.tags("publishing.git"), "v1.0.1");
        assert.equal(p.git("ls-remote", "public", "refs/heads/main").split("\t")[0], p.git("rev-parse", "HEAD"));
        assert.equal(p.tags("elsewhere.git"), "");
    });

    it("updates the copy on the remote named gitlab too", async (t) => {
        const p = project(t);
        p.git("remote", "add", "gitlab", slashes(p.at("elsewhere.git")));
        const result = await p.release("patch");
        assert.equal(result.status, 0, result.output);
        assert.match(result.output, /The copy on "gitlab" has v1\.0\.1 too\./);
        assert.equal(p.tags("publishing.git"), "v1.0.1");
        assert.equal(p.tags("elsewhere.git"), "v1.0.1");
        assert.equal(p.git("ls-remote", "gitlab", "refs/heads/main").split("\t")[0], p.git("rev-parse", "HEAD"));
    });

    it("releases, but ends in error, when the copy cannot be updated", async (t) => {
        const p = project(t);
        p.git("remote", "add", "gitlab", slashes(p.at("no-such-repository.git")));
        const result = await p.release("patch");
        assert.equal(result.status, 1, result.output);
        assert.match(result.output, /v1\.0\.1 is released, but the copy on the remote "gitlab" was NOT updated/);
        assert.equal(p.tags("publishing.git"), "v1.0.1");
    });

    it("fails, and writes nothing, when no remote pushes there", async (t) => {
        const p = project(t);
        p.git("remote", "remove", "public");
        const head = p.git("rev-parse", "HEAD");

        const result = await p.release("patch");

        assert.equal(result.status, 1, result.output);
        assert.match(result.output, /no git remote pushes to github\.com\/node-opcua\/node-lts/);
        assert.equal(p.version(), "1.0.0");
        assert.equal(p.git("rev-parse", "HEAD"), head);
        assert.equal(p.git("tag", "--list"), "");
        assert.equal(p.tags("elsewhere.git"), "");
    });

    it("fails when the remote also pushes somewhere else", async (t) => {
        const p = project(t);
        p.git("remote", "set-url", "--add", "--push", "public", PUBLISHING_URL);
        p.git("remote", "set-url", "--add", "--push", "public", slashes(p.at("elsewhere.git")));
        const result = await p.release("patch");
        assert.equal(result.status, 1, result.output);
        assert.match(result.output, /no git remote pushes to/);
    });

    it("fails when there is no publish workflow to run", async (t) => {
        const p = project(t);
        p.git("rm", "--quiet", ".github/workflows/publish.yml");
        p.git("commit", "--quiet", "-m", "no workflow");
        const result = await p.release("patch");
        assert.equal(result.status, 1, result.output);
        assert.match(result.output, /publish\.yml is not in HEAD/);
    });

    it("fails, and says the tag is local, when the push is refused", async (t) => {
        const p = project(t);
        const hook = p.at("publishing.git", "hooks", "pre-receive");
        fs.writeFileSync(hook, "#!/bin/sh\nexit 1\n", { mode: 0o755 });

        const result = await p.release("patch");

        assert.equal(result.status, 1, result.output);
        assert.match(result.output, /may be local only/);
        assert.equal(p.tags("publishing.git"), "");
    });

    it("says that nothing will publish with --no-push", async (t) => {
        const p = project(t);
        const result = await p.release("patch", "--no-push");
        assert.equal(result.status, 0, result.output);
        assert.match(result.output, /Not pushed, so nothing will publish\. To release: git push --atomic public main v1\.0\.1/);
        assert.equal(p.tags("publishing.git"), "");
    });

    it("writes nothing with --dry-run", async (t) => {
        const p = project(t);
        const result = await p.release("patch", "--dry-run");
        assert.equal(result.status, 0, result.output);
        assert.equal(p.version(), "1.0.0");
        assert.equal(p.git("tag", "--list"), "");
    });
});
