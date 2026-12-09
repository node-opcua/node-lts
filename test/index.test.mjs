import assert from "node:assert/strict";
import fs from "node:fs";
import { describe, it } from "node:test";

import {
    assertRunningNode,
    compareVersions,
    describeChange,
    fetchNewestLts,
    fetchNewestLtsWithImage,
    INDEX_URL,
    ltsVersions,
    newestLts,
    parseImageTemplate,
    UsageError
} from "../src/index.js";

const release = (version, lts = false) => ({ version, lts });

// The versions and "lts" values of https://nodejs.org/dist/index.json as read on 2026-12-08.
const SNAPSHOT = JSON.parse(fs.readFileSync(new URL("./fixtures/index-2026-12-08.json", import.meta.url), "utf8")).map(
    ([version, lts]) => release(version, lts)
);

const major = (version) => Number(version.slice(1).split(".")[0]);

describe("newestLts", () => {
    it("takes the highest LTS release, not a newer Current or pre-release line", () => {
        const index = [
            release("v27.0.0-alpha.0.2.0"),
            release("v27.1.0"),
            release("v26.14.0", "Lithium"),
            release("v24.20.0", "Krypton")
        ];
        assert.equal(newestLts(index), "26.14.0");
    });

    it("compares numbers, whatever the order of the list", () => {
        const index = [
            release("v9.11.2", "Dubnium"),
            release("v26.9.1", "Lithium"),
            release("v26.14.0", "Lithium"),
            release("v26.14.0-rc.1"),
            release("v26.2.9", "Lithium"),
            release("v8.17.0", "Carbon")
        ];
        // As strings, v9.11.2 and v26.9.1 both sort above v26.14.0.
        assert.equal(newestLts(index), "26.14.0");
        assert.equal(newestLts([...index].reverse()), "26.14.0");
    });

    it("takes a new major as soon as it is LTS", () => {
        assert.equal(newestLts([release("v26.20.0", "Lithium"), release("v28.10.0", "Next")]), "28.10.0");
    });

    it("fails rather than guess", () => {
        assert.throws(() => newestLts([release("v27.1.0")]), /no LTS release/);
        assert.throws(() => newestLts([]), /no LTS release/);
        assert.throws(() => newestLts({ message: "maintenance" }), /not a list/);
        assert.throws(() => newestLts([release("latest", "Lithium"), release("v26.1.0", "Lithium")]), /not a Node.js version/);
    });

    it("fails on a malformed version even when it is the only LTS entry", () => {
        assert.throws(() => newestLts([release("latest", "Lithium")]), /not a Node.js version/);
    });
});

describe('the "lts" field: false, or a code name, and nothing else', () => {
    const good = release("v26.14.0", "Lithium");
    for (const [name, entry] of [
        ["true", release("v28.0.0", true)],
        ["null", release("v28.0.0", null)],
        ["an empty string", release("v28.0.0", "")],
        ["a number", release("v28.0.0", 28)],
        ["missing", { version: "v28.0.0" }]
    ]) {
        // Skipping the entry would answer 26.14.0 without a word.
        it(`fails when it is ${name}`, () => {
            assert.throws(() => newestLts([good, entry]), /unexpected "lts" value for v28\.0\.0/);
        });
    }

    it("fails on an entry that is not a release", () => {
        assert.throws(() => newestLts([good, null]), /unexpected "lts" value/);
    });

    it("was only ever false or a code name in the list of 2026-12-08", () => {
        assert.equal(SNAPSHOT.length, 886);
        assert.equal(SNAPSHOT.filter((e) => e.lts === false).length, 588);
        assert.equal(SNAPSHOT.filter((e) => typeof e.lts === "string" && e.lts !== "").length, 298);
        assert.equal(newestLts(SNAPSHOT), "26.14.0");
    });
});

// "Is an LTS release" and "is a supported LTS release" are different questions.
// Only the first is asked, because the highest LTS release answers both.
describe("end-of-life LTS lines", () => {
    const lines = [...new Set(SNAPSHOT.filter((e) => e.lts !== false).map((e) => major(e.version)))];
    // From https://github.com/nodejs/Release/blob/main/schedule.json: on 2026-12-08 these had ended.
    const ENDED = [4, 6, 8, 10, 12, 14, 16, 18, 20];

    it("keep their code name: 9 of the 12 LTS lines of 2026-12-08 had ended", () => {
        assert.equal(lines.length, 12);
        assert.deepEqual(
            lines.filter((line) => ENDED.includes(line)).sort((a, b) => a - b),
            ENDED
        );
    });

    it("are never selected, because the highest version is taken", () => {
        assert.ok(!ENDED.includes(major(`v${newestLts(SNAPSHOT)}`)));
    });
});

describe("compareVersions", () => {
    it("orders by major, then minor, then patch, with or without the v", () => {
        assert.ok(compareVersions("26.0.0", "9.99.99") > 0);
        assert.ok(compareVersions("v26.2.0", "26.14.0") < 0);
        assert.ok(compareVersions("26.14.1", "v26.14.0") > 0);
        assert.equal(compareVersions("v26.14.0", "26.14.0"), 0);
    });

    it("refuses what is not a version", () => {
        assert.throws(() => compareVersions("26", "26.0.0"), /not a Node.js version/);
        assert.throws(() => compareVersions("26.0.0", undefined), /not a Node.js version/);
    });
});

describe("fetchNewestLts", () => {
    const answer = (body) => ({ ok: true, status: 200, json: async () => body });
    const options = (fetchImpl, log = () => {}) => ({ fetchImpl, delayMs: 0, log });

    it("reads the list of nodejs.org", async () => {
        const urls = [];
        const version = await fetchNewestLts(
            options(async (url) => {
                urls.push(url);
                return answer(SNAPSHOT);
            })
        );
        assert.equal(version, "26.14.0");
        assert.deepEqual(urls, [INDEX_URL]);
    });

    it("tries again after a failure, and says so", async () => {
        const said = [];
        let calls = 0;
        const flaky = async () => {
            if (++calls < 3) throw new Error("connection reset");
            return answer(SNAPSHOT);
        };
        assert.equal(await fetchNewestLts(options(flaky, (m) => said.push(m))), "26.14.0");
        assert.equal(calls, 3);
        assert.equal(said.length, 2);
        assert.match(said[0], /attempt 1 of 3.*connection reset/);
    });

    it("fails when the list cannot be read: there is no default version", async () => {
        let calls = 0;
        const down = async () => {
            calls++;
            return { ok: false, status: 503 };
        };
        await assert.rejects(fetchNewestLts(options(down)), /cannot resolve the newest Node\.js LTS: HTTP 503/);
        assert.equal(calls, 3);
    });

    it("fails when the answer is not the list", async () => {
        const maintenance = async () => answer({ message: "maintenance" });
        await assert.rejects(fetchNewestLts(options(maintenance)), /not a list/);
    });

    it("gives up on a request that does not answer", async () => {
        const silent = (_url, { signal }) =>
            new Promise((_resolve, reject) => {
                // keeps the process alive: the timer of AbortSignal.timeout does not
                const alive = setInterval(() => {}, 1000);
                signal.addEventListener("abort", () => {
                    clearInterval(alive);
                    reject(signal.reason);
                });
            });
        await assert.rejects(fetchNewestLts({ ...options(silent), timeoutMs: 20, attempts: 1 }), /timeout/i);
    });

    it("refuses to make no attempt at all", async () => {
        await assert.rejects(fetchNewestLts({ attempts: 0 }), /at least 1/);
    });
});

describe("ltsVersions", () => {
    it("lists the LTS releases, newest first, as numbers", () => {
        const index = [release("v26.9.1", "Lithium"), release("v27.1.0"), release("v26.14.0", "Lithium"), release("v24.23.0", "Krypton")];
        assert.deepEqual(ltsVersions(index), ["26.14.0", "26.9.1", "24.23.0"]);
    });
});

describe("parseImageTemplate", () => {
    it("reads an official image and an image of an owner", () => {
        assert.deepEqual(parseImageTemplate("node:{version}-alpine"), { namespace: "library", repository: "node", tag: "{version}-alpine" });
        assert.deepEqual(parseImageTemplate("acme/node:{version}"), { namespace: "acme", repository: "node", tag: "{version}" });
    });

    it("refuses what it cannot ask Docker Hub about", () => {
        for (const bad of ["", "node:alpine", "node-{version}", "ghcr.io/acme/node:{version}", "localhost/node:{version}", "reg:5000/node:{version}", "a/b/c:{version}"]) {
            assert.throws(() => parseImageTemplate(bad), UsageError, bad);
        }
    });
});

describe("fetchNewestLtsWithImage", () => {
    // Docker Hub has the tags in `have`, and answers `other` (a status) for the tags in `broken`.
    const hub = ({ have = [], broken = {}, urls = [] } = {}) => async (url) => {
        urls.push(url);
        if (url === INDEX_URL) return { ok: true, status: 200, json: async () => SNAPSHOT };
        const tag = decodeURIComponent(url.split("/tags/")[1]);
        if (tag in broken) {
            if (broken[tag] === "network") throw new Error("connection reset");
            return { ok: false, status: broken[tag] };
        }
        return { ok: have.includes(tag), status: have.includes(tag) ? 200 : 404 };
    };
    const options = (fetchImpl, said = []) => ({ image: "node:{version}-alpine", fetchImpl, delayMs: 0, log: (m) => said.push(m) });

    it("takes the newest LTS when its image exists", async () => {
        const urls = [];
        const result = await fetchNewestLtsWithImage(options(hub({ have: ["26.14.0-alpine"], urls })));
        assert.deepEqual(result, { version: "26.14.0", newest: "26.14.0", skipped: [] });
        assert.equal(urls.at(-1), "https://hub.docker.com/v2/namespaces/library/repositories/node/tags/26.14.0-alpine");
    });

    it("goes to the next version on a 404, and says so", async () => {
        const said = [];
        const result = await fetchNewestLtsWithImage(options(hub({ have: ["26.13.1-alpine"] }), said));
        assert.equal(result.version, "26.13.1");
        assert.equal(result.newest, "26.14.0");
        assert.deepEqual(result.skipped, [{ version: "26.14.0", image: "node:26.14.0-alpine" }]);
        assert.match(said.join("\n"), /SKIPPED v26\.14\.0: Docker Hub has no node:26\.14\.0-alpine yet/);
    });

    it("uses the namespace of an owner", async () => {
        const urls = [];
        await fetchNewestLtsWithImage({ ...options(hub({ have: ["26.14.0"], urls })), image: "acme/node:{version}" });
        assert.equal(urls.at(-1), "https://hub.docker.com/v2/namespaces/acme/repositories/node/tags/26.14.0");
    });

    it("fails on an answer that is not 200 or 404: there is no fallback", async () => {
        let calls = 0;
        const fetchImpl = hub({ have: ["26.13.1-alpine"], broken: { "26.14.0-alpine": 500 } });
        const counted = async (url, init) => {
            if (url !== INDEX_URL) calls++;
            return fetchImpl(url, init);
        };
        await assert.rejects(fetchNewestLtsWithImage(options(counted)), /cannot tell if Docker Hub has the image: HTTP 500/);
        assert.equal(calls, 3);
    });

    it("fails on a network error", async () => {
        const fetchImpl = hub({ have: ["26.13.1-alpine"], broken: { "26.14.0-alpine": "network" } });
        await assert.rejects(fetchNewestLtsWithImage(options(fetchImpl)), /connection reset/);
    });

    it("does not skip more than maxSkipped versions", async () => {
        const urls = [];
        await assert.rejects(fetchNewestLtsWithImage(options(hub({ urls }))), /no image for the 4 newest LTS versions/);
        assert.equal(urls.filter((url) => url !== INDEX_URL).length, 4);
        const result = await fetchNewestLtsWithImage({ ...options(hub({ have: ["26.13.0-alpine"] })), maxSkipped: 2 });
        assert.equal(result.version, "26.13.0");
        await assert.rejects(fetchNewestLtsWithImage({ ...options(hub({ have: ["26.13.0-alpine"] })), maxSkipped: 1 }), /no image for the 2 newest/);
    });

    it("refuses a template that is not for Docker Hub", async () => {
        await assert.rejects(fetchNewestLtsWithImage({ ...options(hub()), image: "ghcr.io/acme/node:{version}" }), UsageError);
    });
});

describe("assertRunningNode", () => {
    it("passes on the same version, with or without the v", () => {
        assert.doesNotThrow(() => assertRunningNode("26.14.0", "v26.14.0"));
        assert.doesNotThrow(() => assertRunningNode(process.version));
    });

    it("throws on any other version", () => {
        assert.throws(() => assertRunningNode("26.14.0", "v26.11.1"), /runs v26\.11\.1, the build resolved v26\.14\.0/);
    });

    it("throws when nothing was resolved", () => {
        assert.throws(() => assertRunningNode("", "v26.14.0"), /not a Node.js version/);
        assert.throws(() => assertRunningNode(undefined, "v26.14.0"), /not a Node.js version/);
    });
});

describe("describeChange", () => {
    const flags = ({ changed, major, downgrade }) => ({ changed, major, downgrade });

    it("shouts on a major change", () => {
        const said = describeChange("22.23.5", "26.14.0", "server:edge");
        assert.deepEqual(flags(said), { changed: true, major: true, downgrade: false });
        assert.match(said.message, /NODE RUNTIME CHANGES MAJOR VERSION: v22\.23\.5 -> v26\.14\.0/);
        assert.match(said.message, /compared with the published server:edge/);
        assert.match(said.message, /=====/);
    });

    it("shouts on a minor change too, without calling it major", () => {
        const said = describeChange("26.14.0", "26.15.0", "server:edge");
        assert.deepEqual(flags(said), { changed: true, major: false, downgrade: false });
        assert.match(said.message, /NODE RUNTIME CHANGES: v26\.14\.0 -> v26\.15\.0/);
        assert.doesNotMatch(said.message, /MAJOR/);
    });

    it("names a downgrade as one", () => {
        const said = describeChange("26.14.0", "26.13.1", "server:edge");
        assert.deepEqual(flags(said), { changed: true, major: false, downgrade: true });
        assert.match(said.message, /NODE RUNTIME DOWNGRADE: v26\.14\.0 -> v26\.13\.1/);
        assert.match(said.message, /OLDER than the published one/);
    });

    it("names a major downgrade as both", () => {
        const said = describeChange("v26.14.0", "24.23.0", "server:edge");
        assert.deepEqual(flags(said), { changed: true, major: true, downgrade: true });
        assert.match(said.message, /NODE RUNTIME DOWNGRADE MAJOR VERSION: v26\.14\.0 -> v24\.23\.0/);
    });

    it("is one line when nothing changes, or when there is nothing to compare with", () => {
        for (const previous of ["26.14.0", "", undefined, null]) {
            const said = describeChange(previous, "26.14.0", "server:edge");
            assert.deepEqual(flags(said), { changed: false, major: false, downgrade: false });
            assert.doesNotMatch(said.message, /\n/);
        }
        assert.match(describeChange("26.14.0", "26.14.0", "s").message, /no runtime change$/);
        assert.match(describeChange("", "26.14.0", "s").message, /no published s to compare with/);
    });

    it("refuses a version it cannot read", () => {
        assert.throws(() => describeChange("26.14.0", "", "s"), /not a Node.js version/);
        assert.throws(() => describeChange("latest", "26.14.0", "s"), /not a Node.js version/);
    });
});
