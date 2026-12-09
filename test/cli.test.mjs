import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import { run } from "../src/cli.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const BIN = path.join(ROOT, "bin", "node-lts.js");
const STUB = new URL("./fixtures/stub-fetch.mjs", import.meta.url).href;

const cli = (...args) => spawnSync(process.execPath, ["--import", STUB, BIN, ...args], { encoding: "utf-8" });

describe("the command", () => {
    it("resolve: the bare version on stdout, the banner on stderr", () => {
        const result = cli("resolve");
        assert.equal(result.status, 0, result.stderr);
        assert.equal(result.stdout.trim(), "26.14.0");
        assert.match(result.stderr, /RESOLVED NODE LTS: v26\.14\.0/);
    });

    it("resolve: exits 1 and prints no version when the list cannot be read", async () => {
        const out = [];
        const err = [];
        const code = await run(["resolve"], {
            out: (line) => out.push(line),
            err: (line) => err.push(line),
            fetchOptions: { fetchImpl: async () => ({ ok: false, status: 503 }), delayMs: 0 }
        });
        assert.equal(code, 1);
        assert.deepEqual(out, []);
        assert.match(err.at(-1), /FATAL: cannot resolve the newest Node\.js LTS: HTTP 503/);
    });

    describe("resolve --image", () => {
        const snapshot = [
            { version: "v26.15.0", lts: "Lithium" },
            { version: "v26.14.0", lts: "Lithium" }
        ];
        // Docker Hub has the tags in `have`; the list of nodejs.org is `snapshot`.
        const fake = (have, status = 200) => async (url) => {
            if (url.startsWith("https://nodejs.org")) return { ok: true, status: 200, json: async () => snapshot };
            const tag = decodeURIComponent(url.split("/tags/")[1]);
            return have.includes(tag) ? { ok: true, status } : { ok: false, status: 404 };
        };
        const resolve = async (args, fetchImpl) => {
            const out = [];
            const err = [];
            const code = await run(args, { out: (l) => out.push(l), err: (l) => err.push(l), fetchOptions: { fetchImpl, delayMs: 0 } });
            return { code, out, err: err.join("\n") };
        };

        it("takes the newest version when its image exists", async () => {
            const r = await resolve(["resolve", "--image", "node:{version}-alpine"], fake(["26.15.0-alpine"]));
            assert.equal(r.code, 0);
            assert.deepEqual(r.out, ["26.15.0"]);
            assert.doesNotMatch(r.err, /SKIPPED/);
        });

        it("skips a version with no image, loudly, and prints only the version", async () => {
            const r = await resolve(["resolve", "--image", "node:{version}-alpine"], fake(["26.14.0-alpine"]));
            assert.equal(r.code, 0);
            assert.deepEqual(r.out, ["26.14.0"]);
            assert.match(r.err, /SKIPPED v26\.15\.0: Docker Hub has no node:26\.15\.0-alpine yet/);
            assert.match(r.err, /the newest LTS is v26\.15\.0; this build uses v26\.14\.0/);
            assert.match(r.err, /RESOLVED NODE LTS: v26\.14\.0/);
        });

        it("exits 1 and prints no version when Docker Hub fails", async () => {
            const r = await resolve(["resolve", "--image", "node:{version}-alpine"], async (url) =>
                url.startsWith("https://nodejs.org") ? { ok: true, status: 200, json: async () => snapshot } : { ok: false, status: 500 }
            );
            assert.equal(r.code, 1);
            assert.deepEqual(r.out, []);
            assert.match(r.err, /FATAL: cannot tell if Docker Hub has the image: HTTP 500/);
        });

        it("exits 2 on a template that is wrong", async () => {
            for (const image of ["node:alpine", "node-{version}", "ghcr.io/acme/node:{version}", "localhost:5000/node:{version}"]) {
                const r = await resolve(["resolve", "--image", image], fake([]));
                assert.equal(r.code, 2, image);
                assert.match(r.err, /usage: node-lts resolve/);
                assert.deepEqual(r.out, []);
            }
        });

        it("exits 2 when the template is missing", async () => {
            assert.equal((await resolve(["resolve", "--image"], fake([]))).code, 2);
        });
    });

    it("check: passes on the Node that runs", () => {
        const result = cli("check", process.version.slice(1));
        assert.equal(result.status, 0, result.stderr);
        assert.match(result.stdout, /this job runs v/);
    });

    it("check: fails loudly on another version", () => {
        const result = cli("check", "1.0.0");
        assert.equal(result.status, 1);
        assert.match(result.stderr, /FATAL: this job runs v.*the build resolved v1\.0\.0/);
        assert.match(result.stderr, /=====/);
    });

    it("check: fails when the version is empty, as an unset variable would give", () => {
        const result = cli("check", "");
        assert.equal(result.status, 1);
        assert.match(result.stderr, /not a Node\.js version/);
    });

    it("announce: takes an empty previous version", () => {
        const result = cli("announce", "", "26.14.0", "server:edge");
        assert.equal(result.status, 0, result.stderr);
        assert.match(result.stdout, /no published server:edge to compare with/);
    });

    it("announce: prints the banner of a change", () => {
        const result = cli("announce", "22.23.5", "26.14.0", "server:edge");
        assert.equal(result.status, 0, result.stderr);
        assert.match(result.stdout, /NODE RUNTIME CHANGES MAJOR VERSION/);
    });

    it("announce: fails on a next version that is not one", () => {
        assert.equal(cli("announce", "26.14.0", "", "server:edge").status, 1);
    });

    it("exits 2 with the usage when it does not understand", () => {
        for (const args of [[], ["resolv"], ["check"], ["resolve", "extra"], ["announce", "26.14.0"]]) {
            const result = cli(...args);
            assert.equal(result.status, 2, args.join(" "));
            assert.match(result.stderr, /usage: node-lts resolve/);
            assert.equal(result.stdout, "");
        }
    });
});

// What a consumer gets: the tarball, installed, and run through the link npm
// makes. It catches a file missing from "files", and an entry point that does
// nothing when it is started through that link.
describe("the packed package, once installed", () => {
    const windows = process.platform === "win32";
    // npm is a .cmd file on Windows and needs a shell, which takes one command line.
    const sh = (line, cwd) => {
        const result = spawnSync(line, { cwd, encoding: "utf-8", shell: true });
        assert.equal(result.status, 0, `${line}\n${result.stdout}${result.stderr}`);
        return result.stdout.trim();
    };

    it("runs its command and offers its library", (t) => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), "node-lts-"));
        t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
        sh(`npm pack --silent --pack-destination "${dir}"`, ROOT);
        const tarball = fs.readdirSync(dir).find((file) => file.endsWith(".tgz"));
        fs.writeFileSync(path.join(dir, "package.json"), '{ "private": true }\n');
        sh(`npm install --silent --offline --no-audit --no-fund "./${tarball}"`, dir);

        const bin = path.join(dir, "node_modules", ".bin", windows ? "node-lts.cmd" : "node-lts");
        const checked = sh(`"${bin}" check ${process.version.slice(1)}`, dir);
        assert.match(checked, /this job runs v/);

        fs.writeFileSync(
            path.join(dir, "use.mjs"),
            'import { newestLts } from "@ster5/node-lts";\nconsole.log(newestLts([{ version: "v26.14.0", lts: "Lithium" }]));\n'
        );
        assert.equal(sh(`"${process.execPath}" use.mjs`, dir), "26.14.0");
    });
});
