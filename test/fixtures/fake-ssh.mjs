// Stands in for ssh in the release tests: whatever host git asks for, it serves the
// repository of FAKE_SSH_REPOSITORY. git calls it as: <this> <host> <command>.
import { spawnSync } from "node:child_process";

const [, service] = /^git-(receive-pack|upload-pack) /.exec(process.argv.at(-1)) ?? [];
if (!service) process.exit(1);
process.exit(spawnSync("git", [service, process.env.FAKE_SSH_REPOSITORY], { stdio: "inherit" }).status ?? 1);
