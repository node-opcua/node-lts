// scripts/release.mjs: the version it computes, and the tag the publish job accepts.
import assert from "node:assert/strict";
import fs from "node:fs";
import { describe, it } from "node:test";

import { assertTagOnRemote, nextVersion, publishingRemote, repositoryId, tagProblems } from "../scripts/release.mjs";

const read = (file) => fs.readFileSync(new URL(`../${file}`, import.meta.url), "utf8").replace(/\r\n/g, "\n");
const REPOSITORY = "git+https://github.com/node-opcua/node-lts.git";

describe("release: which remote publishes", () => {
    const github = { name: "github", pushUrls: ["git@github.com:node-opcua/node-lts.git"] };
    const other = { name: "origin", pushUrls: ["git@git.example.org:someone/node-lts.git"] };

    it("reads the same repository from every usual way to write it", () => {
        for (const url of [
            REPOSITORY,
            "https://github.com/node-opcua/node-lts",
            "https://user:secret.invalid@github.com/node-opcua/node-lts.git",
            "ssh://git@github.com/node-opcua/node-lts.git",
            "git@github.com:node-opcua/node-lts.git",
            "git@GitHub.com:Node-OPCUA/Node-LTS/"
        ]) {
            assert.equal(repositoryId(url), "github.com/node-opcua/node-lts", url);
        }
    });

    it("reads no repository from a folder", () => {
        for (const url of ["C:/work/node-lts.git", "/srv/git/node-lts.git", "../node-lts", "", undefined]) {
            assert.equal(repositoryId(url), undefined, String(url));
        }
    });

    it("is chosen by its URL, not by its name", () => {
        assert.equal(publishingRemote([other, github], REPOSITORY).name, "github");
    });

    it("must exist", () => {
        assert.throws(() => publishingRemote([other], REPOSITORY), /no git remote pushes to github\.com\/node-opcua\/node-lts/);
        assert.throws(() => publishingRemote([], REPOSITORY), /publishes nothing/);
        const fork = { name: "fork", pushUrls: ["git@github.com:someone/node-lts.git"] };
        assert.throws(() => publishingRemote([fork], REPOSITORY), /no git remote/);
    });

    it("never repeats a credential of a URL in its error", () => {
        const leaky = { name: "origin", pushUrls: ["https://user:hunter2@git.example.org/a/b.git"] };
        assert.throws(
            () => publishingRemote([leaky], REPOSITORY),
            (error) => !error.message.includes("hunter2")
        );
    });

    it("needs package.json to name the repository", () => {
        assert.throws(() => publishingRemote([github], undefined), /no usable "repository\.url"/);
    });

    it("is the repository of this package", () => {
        const { repository } = JSON.parse(read("package.json"));
        assert.equal(repositoryId(repository.url), "github.com/node-opcua/node-lts");
    });
});

describe("release: the tag read back from the publishing repository", () => {
    const commit = "a".repeat(40);
    const object = "b".repeat(40);
    const annotated = `${object}\trefs/tags/v1.0.1\n${commit}\trefs/tags/v1.0.1^{}`;

    it("is accepted on the release commit", () => {
        assert.doesNotThrow(() => assertTagOnRemote(annotated, "v1.0.1", commit));
        assert.doesNotThrow(() => assertTagOnRemote(`${commit}\trefs/tags/v1.0.1`, "v1.0.1", commit));
    });

    it("fails when it is not there", () => {
        assert.throws(() => assertTagOnRemote("", "v1.0.1", commit), /is not there.*nothing will publish/);
        assert.throws(() => assertTagOnRemote(annotated, "v1.0.2", commit), /is not there/);
    });

    it("fails when it is on another commit", () => {
        assert.throws(() => assertTagOnRemote(annotated, "v1.0.1", "c".repeat(40)), /is on aaaaaaaa, not on cccccccc/);
    });
});

describe("release: the next version", () => {
    it("follows patch, minor and major", () => {
        assert.equal(nextVersion("1.6.4", "patch"), "1.6.5");
        assert.equal(nextVersion("1.6.4", "minor"), "1.7.0");
        assert.equal(nextVersion("1.6.4", "major"), "2.0.0");
    });

    it("takes a version given in full, when it is higher", () => {
        assert.equal(nextVersion("1.6.4", "1.10.0"), "1.10.0");
        assert.throws(() => nextVersion("1.6.4", "1.6.4"), /not higher/);
        assert.throws(() => nextVersion("1.6.4", "1.5.9"), /not higher/);
    });

    it("refuses what is not a version", () => {
        assert.throws(() => nextVersion("1.6.4", "next"), /not patch, minor, major or a version/);
        assert.throws(() => nextVersion("1.6.4", undefined), /not patch, minor, major or a version/);
        assert.throws(() => nextVersion("1.6.4-beta.1", "patch"), /is not x\.y\.z/);
    });
});

describe("release: the tag that publishes", () => {
    it("is v<version of package.json>", () => {
        assert.deepEqual(tagProblems("v1.6.5", "1.6.5"), []);
    });

    it("is refused when the version was not set before the tag", () => {
        assert.match(tagProblems("v1.6.5", "1.6.4")[0], /is not the version of package\.json \(1\.6\.4\)/);
    });

    it("is refused when it is not a version tag", () => {
        assert.match(tagProblems("1.6.5", "1.6.5")[0], /is not v<x\.y\.z>/);
        assert.match(tagProblems("v1.6.5-rc1", "1.6.5")[0], /is not v<x\.y\.z>/);
        assert.match(tagProblems(undefined, "1.6.5")[0], /is not v<x\.y\.z>/);
    });
});

describe("release: the publish job", () => {
    const workflow = read(".github/workflows/publish.yml");

    it("runs for a version tag", () => {
        assert.match(workflow, /on:\n {2}push:\n {4}tags:\n {6}- "v\*"/);
    });

    it("publishes through the checked script, after the tests", () => {
        const tests = workflow.indexOf("run: npm test");
        const publish = workflow.indexOf('run: node scripts/release.mjs --publish "$GITHUB_REF_NAME"');
        assert.ok(tests > 0 && publish > tests);
    });

    it("holds no npm token: it identifies itself with OIDC", () => {
        assert.match(workflow, /id-token: write/);
        assert.doesNotMatch(workflow, /secrets\.|_authToken|NODE_AUTH_TOKEN/);
    });

    it("keeps what trusted publishing requires: a GitHub-hosted runner and a recent npm", () => {
        assert.match(workflow, /^ {4}runs-on: ubuntu-latest$/m);
        assert.match(workflow, /node-version: lts\/\*$/m);
        assert.match(workflow, /run: npm install -g npm@latest$/m);
    });

    it("goes to the public registry", () => {
        const { publishConfig } = JSON.parse(read("package.json"));
        assert.deepEqual(publishConfig, { access: "public", registry: "https://registry.npmjs.org/" });
    });
});
