# @ster5/node-lts

Resolve the newest Node.js LTS release when you build, and check that later steps
run exactly that version.

## The problem

A Dockerfile usually says one of two things.

- `FROM node:22-alpine` pins the major. A year later you ship a runtime that
  nobody chose. The pin is easy to miss, and nobody owns it.
- `FROM node:lts-alpine` moves by itself. The version changes under you, and
  nothing in your build says which one you shipped.

## What this does instead

It asks nodejs.org for the newest LTS release, once, and gives you the exact
version, such as `26.14.0`. It prints it in the build log. You pass it on, and
each step can check that it runs it.

**Chosen automatically, recorded explicitly.**

Major versions are included. From Node.js 27, every major release line becomes
LTS, [one a year](https://github.com/nodejs/Release#release-phases), so expect
the major version of your runtime to move each October.

No dependencies. Node.js 22 or later.

## Use it

Resolve once, on the machine that starts the build:

```sh
set -eu
version=$(npx --yes @ster5/node-lts@1 resolve)
docker build --build-arg NODE_LTS_VERSION="$version" -t my-app .
```

Use that version in the Dockerfile, and assert it inside:

```dockerfile
ARG NODE_LTS_VERSION
FROM node:${NODE_LTS_VERSION}-alpine

ARG NODE_LTS_VERSION
RUN npx --yes @ster5/node-lts@1 check "$NODE_LTS_VERSION"
```

The log of the build shows what was chosen:

```text
======================================================================
  RESOLVED NODE LTS: v26.14.0
  from https://nodejs.org/dist/index.json
======================================================================
```

Keep the assignment on a line of its own, so that a failed resolution stops the
script. Written inside another command, as in
`echo "NODE=$(npx --yes @ster5/node-lts@1 resolve)"`, the failure is lost and the
value is empty.

Give the build argument no default: a default is a pin again. Docker warns about
it (`InvalidDefaultArgInFrom`), and a build without the argument fails. An image
tag can also appear some time after nodejs.org lists the release. Until it does,
this build fails.

## It never falls back

A build fails rather than quietly hand you a version nobody asked for.

If the release list cannot be read, after three attempts, or holds something this
package does not understand, `resolve` fails. There is no cached version and no
default: either would be a pin that nobody knows about. The price is that
resolving needs nodejs.org to answer.

## Command line

| Command | What it does |
|---|---|
| `node-lts resolve` | puts the bare version on stdout; retries and the banner go to stderr |
| `node-lts check <version>` | fails unless the Node.js running it is exactly `<version>`; it does not read the release list |
| `node-lts announce <previous> <next> <subject>` | says whether `<subject>` is about to change runtime |

| Exit code | Meaning |
|---|---|
| 0 | done |
| 1 | failed |
| 2 | unknown command, or wrong number of arguments |

There are no options. A version is `X.Y.Z`, with or without a leading `v`.

Use `announce` before you replace something already published:

```sh
node-lts announce 24.23.0 26.14.0 my-app:latest
```

`<previous>` is the version the published one runs; pass `""` when there is
nothing to compare with. A change prints a banner that says whether the major
version moves. A downgrade is named as one, since it is what a stale release list
looks like. `announce` only reports: it exits 0 even for a downgrade.

## Library

```js
import { assertRunningNode, describeChange, fetchNewestLts } from "@ster5/node-lts";

const version = await fetchNewestLts(); // "26.14.0", no leading "v"
assertRunningNode(version); // throws unless this process is that version
const { changed, major, downgrade, message } = describeChange("24.23.0", version, "my-app:latest");
```

| Export | Result |
|---|---|
| `fetchNewestLts(options?)` | the version, or throws |
| `newestLts(index)` | the same choice, from a release list you already have; or throws |
| `assertRunningNode(version, running?)` | nothing, or throws; `running` is `process.version` by default |
| `describeChange(previous, next, subject)` | `{ changed, major, downgrade, message }` |
| `compareVersions(a, b)` | negative, zero or positive; compares numbers, not text |
| `banner(...lines)` | the lines, framed, as one string |
| `INDEX_URL` | the address of the release list |

| Option of `fetchNewestLts` | Default | Meaning |
|---|---|---|
| `attempts` | 3 | how many tries, at least 1 |
| `delayMs` | 5000 | wait between two tries |
| `timeoutMs` | 30000 | time limit of one try |
| `fetchImpl` | `fetch` | the function that makes the request |
| `log` | `console.error` | receives one line for each failed try |

## What counts as LTS

An entry of the release list is LTS when its `lts` field is a code name, and is
not when it is `false`. **Any other value is an error.** Ignoring such an entry
could keep a build on an old release without a word.

The result is the highest LTS version, whatever the order of the list.
End-of-life lines keep their code name but are never the highest, so no support
date is read.

## For maintainers: releasing

When to release is the owner's decision. From `main`:

```sh
npm run release -- <patch|minor|major|x.y.z> [--dry-run] [--no-push]
```

This sets the version, commits, tags `v<version>`, pushes, and reads the tag
back. It first checks that the tree is clean, that `main` matches the published
repository, and that neither the tag nor the version exists. `--dry-run` runs the
checks and prints the commands that would write. `--no-push` stops after the
commit and the tag.

The script publishes nothing from your machine. The workflow of the tag does, on
GitHub, with npm trusted publishing and no stored token
(`.github/workflows/publish.yml`).

It pushes to the git remote whose URL is the `repository` of `package.json`, and
stops when there is none: a tag pushed anywhere else would publish nothing. A
second remote named `gitlab`, when there is one, receives the same push. If that
second push fails, the release stands and the script ends in error.

## Licence

MIT
