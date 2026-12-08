#!/usr/bin/env node
// No "am I the main module" test here, on purpose: npm installs this file behind
// a link, such a test then compares two different paths, and the command would
// print nothing and exit 0.
import { run } from "../src/cli.js";

process.exitCode = await run(process.argv.slice(2));
