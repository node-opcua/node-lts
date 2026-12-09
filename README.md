# @ster5/node-lts

This tool finds the newest Node.js LTS version when you build. It can then check
that your later steps run exactly that version.

## The problem

Your Dockerfile probably starts with one of these two lines.

- `FROM node:22-alpine` pins the major version. A year later, you still ship it.
  Nobody chose that, and nobody is watching the line.
- `FROM node:lts-alpine` changes by itself. You get a new version without asking.
  Your build does not tell you which version you shipped.

## What this tool does instead

It reads the release list from nodejs.org. It picks the newest LTS version, such
as `26.14.0`, and prints it in your build log. You pass that version to the next
steps. Each step can check that it really runs it.

**The tool picks the version. Your build log records it.**

You also get new major versions. From Node.js 27,
[every major version becomes LTS](https://github.com/nodejs/Release#release-phases).
There is one a year. Expect your major version to change each October.

The tool has no dependencies. It needs Node.js 22 or later.

## Use it

First, get the version on the machine that starts the build.

```sh
set -eu
version=$(npx --yes @ster5/node-lts@1 resolve)
docker build --build-arg NODE_LTS_VERSION="$version" -t my-app .
```

Then use that version in your Dockerfile, and check it inside the image.

```dockerfile
ARG NODE_LTS_VERSION
FROM node:${NODE_LTS_VERSION}-alpine

ARG NODE_LTS_VERSION
RUN npx --yes @ster5/node-lts@1 check "$NODE_LTS_VERSION"
```

Your build log shows which version was picked.

```text
======================================================================
  RESOLVED NODE LTS: v26.14.0
  from https://nodejs.org/dist/index.json
======================================================================
```

### Things to watch

**Keep `version=$(...)` on its own line.** The script then stops if the command
fails. Do not put the command inside another one, like this:

```sh
echo "NODE=$(npx --yes @ster5/node-lts@1 resolve)"
```

Here the script does not stop. You get an empty value.

**Do not give the build arg a default.** A default is a pin again. Docker warns
you about the missing default (`InvalidDefaultArgInFrom`). That warning is
expected. If you forget to pass the build arg, the build fails.

**A new Docker image can be late.** nodejs.org may list a version before the
`node` image for it exists. Your build fails until the image is there. Use
`resolve --image` to take the newest version that has an image (see below).

## Why it never falls back

A fallback is a spare version, used when the real one cannot be found. This tool
has none.

It tries to read the release list three times. If it cannot, it fails. It also
fails if the list holds something it does not understand.

A cached version is a hidden pin. Nobody knows it is there. A default version has
the same problem. So your build stops, and you know why.

The price is that nodejs.org must answer when you build.

## Command line

| Command | What it does |
|---|---|
| `node-lts resolve` | Prints the newest LTS version. |
| `node-lts resolve --image <template>` | Prints the newest LTS version that has a Docker image. |
| `node-lts check <version>` | Fails if you are not running exactly `<version>`. |
| `node-lts announce <previous> <next> <subject>` | Tells you if the Node.js version is about to change. |

| Exit code | Meaning |
|---|---|
| 0 | It worked. |
| 1 | It failed. |
| 2 | Unknown command, or wrong number of arguments. |

Only `resolve` has an option, `--image`. Write a version as `X.Y.Z`. A leading `v` is also
accepted.

`resolve` puts only the version on stdout. Everything else goes to stderr.

`check` only compares two versions. It does not read the release list.

### resolve --image

A Docker image often comes hours or days after the release. Until then,
`FROM node:26.15.0-alpine` cannot be pulled. Give the image name, with
`{version}` where the version goes.

```sh
version=$(npx --yes @ster5/node-lts@1 resolve --image "node:{version}-alpine")
```

The tool starts with the newest LTS version and asks Docker Hub if the tag
exists. If it does not, the tool tries the next older LTS version. It says so for
each version it skips, and the banner tells you which version you build.

```text
======================================================================
  RESOLVED NODE LTS: v26.14.0
  from https://nodejs.org/dist/index.json
  SKIPPED v26.15.0: Docker Hub has no node:26.15.0-alpine yet
  the newest LTS is v26.15.0; this build uses v26.14.0
======================================================================
```

**Only a 404 skips a version.** If Docker Hub gives any other answer, or does not
answer, the command fails. There is no fallback here either. The tool skips at
most 3 versions. If more are missing, the template is probably wrong, and the
command fails.

Only Docker Hub is supported. `node:{version}` is the official image. Use
`owner/repo:{version}` for the image of another owner. A template with a registry
host, or without `{version}` or a tag, is a usage error (exit code 2).

### announce

Use it before you replace something you already published.

```sh
node-lts announce 24.23.0 26.14.0 my-app:latest
```

The first version is the one you published. The second is the one you are about
to ship. The third value is a name, used in the message. If you have nothing to
compare with, pass `""` as the first version.

If the version changes, you get a banner. The banner says if the major version
changes. If the new version is lower than the old one, the tool says so. That may
mean the release list is out of date.

`announce` only reports. It exits with 0, even for a lower version.

## Library

```js
import { assertRunningNode, describeChange, fetchNewestLts } from "@ster5/node-lts";

const version = await fetchNewestLts(); // "26.14.0", no leading "v"
assertRunningNode(version); // throws unless this process is that version
const { changed, major, downgrade, message } = describeChange("24.23.0", version, "my-app:latest");
```

| Export | What you get |
|---|---|
| `fetchNewestLts(options?)` | The newest LTS version. Throws if it cannot find it. |
| `fetchNewestLtsWithImage(options)` | `{ version, newest, skipped }`: the newest LTS version that has a Docker image. Needs `image`, a template such as `node:{version}-alpine`. Only a 404 skips a version. |
| `parseImageTemplate(template)` | `{ namespace, repository, tag }` of a Docker Hub template. Throws `UsageError`. |
| `ltsVersions(index)` | All LTS versions of a release list, newest first. |
| `newestLts(index)` | The same, from a release list you already have. |
| `assertRunningNode(version, running?)` | Throws if the versions differ. `running` defaults to `process.version`. |
| `describeChange(previous, next, subject)` | `{ changed, major, downgrade, message }` |
| `compareVersions(a, b)` | A negative number, zero or a positive number. Compares numbers, not text. |
| `banner(...lines)` | One string with your lines in a frame. |
| `INDEX_URL` | The address of the release list. |

You can pass these options to `fetchNewestLts`. `fetchNewestLtsWithImage` takes
the same options, and also `image` and `maxSkipped` (default 3). Its `attempts`,
`delayMs` and `timeoutMs` apply to each request to Docker Hub too.

| Option | Default | Meaning |
|---|---|---|
| `attempts` | 3 | Number of tries. At least 1. |
| `delayMs` | 5000 | Wait between two tries. |
| `timeoutMs` | 30000 | Time limit for one try. |
| `fetchImpl` | `fetch` | The function that makes the request. |
| `log` | `console.error` | Receives one line for each failed try. |

## What counts as LTS

Each entry in the release list has an `lts` field. A code name means the entry is
LTS. `false` means it is not.

**Any other value is an error.** Skipping such an entry could leave you on an old
version without telling you.

The tool picks the highest LTS version. The order of the list does not matter.

Old release lines keep their code name. They are never the newest, so the tool
does not need to read any support dates.

## For maintainers: releasing

The owner decides when to release. Run this on `main`.

```sh
npm run release -- <patch|minor|major|x.y.z> [--dry-run] [--no-push]
```

The script first checks these points:

- You are on `main`, with no uncommitted changes.
- Your `main` matches `main` in the published repository.
- The tag and the version do not exist yet.
- The publish workflow is there.

Then it sets the version, commits, creates the tag `v<version>` and pushes.
Finally, it checks that the tag arrived.

- `--dry-run` runs the checks and shows the commands. It changes nothing.
- `--no-push` stops after the commit and the tag.

The script does not publish from your machine. A GitHub workflow publishes the
package when it receives the tag. It uses npm trusted publishing, so no token is
stored. See `.github/workflows/publish.yml`. That workflow runs the same script
with `--publish <tag>`. Do not run that yourself.

The script pushes to the git remote that matches `repository` in `package.json`.
Without such a remote, it stops. A tag pushed anywhere else would publish
nothing.

If you have a second remote named `gitlab`, it gets the same push. If that push
fails, the release still stands. The script then ends with an error.

## Licence

MIT
