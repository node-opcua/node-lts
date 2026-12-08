# @ster5/node-lts

Build on the newest Node.js LTS release, resolved at build time from
<https://nodejs.org/dist/index.json>, major versions included.

Nothing is pinned, so a build can move the runtime on its own. In return, the
package says so loudly and **never falls back**: if the list cannot be read, or
holds something it does not understand, it fails. A cached or default version
would be a pin that nobody knows about.

No dependencies. Node.js 22 or later.

## Command

```sh
node-lts resolve                               # 26.14.0 on stdout, a banner on stderr
node-lts check 26.14.0                         # fails unless THIS node is 26.14.0
node-lts announce 24.23.0 26.14.0 server:edge  # a banner if the runtime changes
```

Exit code: 0 done, 1 failed, 2 not understood.

In a shell script, assign the version on a line of its own, so that a failed
resolution stops the script:

```sh
set -eu
version=$(node-lts resolve)
docker build --build-arg NODE_LTS_VERSION="$version" .
```

Written inside another command, as in `echo "NODE=$(node-lts resolve)"`, the
failure is lost and the value is empty.

`announce` takes the version the published artefact runs, then the one about to
replace it, then a name for it. Pass `""` as the first when there is nothing to
compare with. A downgrade is named as one: it is what a stale release list looks
like.

## Library

```js
import { fetchNewestLts, newestLts, compareVersions, assertRunningNode, describeChange, banner } from "@ster5/node-lts";

const version = await fetchNewestLts(); // "26.14.0", no leading "v"
assertRunningNode(version); // throws unless this process is that version
const { changed, major, downgrade, message } = describeChange("24.23.0", version, "server:edge");
```

| Function | Result |
|---|---|
| `fetchNewestLts(options?)` | the version, or throws; options: `fetchImpl`, `attempts` (3), `delayMs` (5000), `timeoutMs` (30000), `log` |
| `newestLts(index)` | the same choice, from a release list you already have |
| `compareVersions(a, b)` | negative, zero or positive; numeric, per component |
| `assertRunningNode(version, running?)` | nothing, or throws |
| `describeChange(previous, next, subject)` | `{ changed, major, downgrade, message }` |
| `banner(...lines)` | the lines, framed |

## What counts as LTS

An entry is LTS when its `lts` field is a code name, and is not when it is
`false`. **Any other value is an error.** Ignoring such an entry could keep a
build on an old release without a word.

The result is the highest LTS version, whatever the order of the list.
End-of-life lines keep their code name but are never the highest, so no support
date is read.

## Releasing

When to release is the owner's decision.

```sh
npm run release -- <patch|minor|major|x.y.z>
```

On `main`, this sets the version, tags `v<version>`, pushes, and reads the tag
back. It publishes nothing itself: the workflow of the tag does, on GitHub, with
npm trusted publishing and no stored token (`.github/workflows/publish.yml`).

It pushes to the git remote whose URL is the `repository` of `package.json`, and
stops when there is none: a tag pushed anywhere else would publish nothing. A
second remote named `gitlab`, when there is one, receives the same push.

## Licence

MIT
