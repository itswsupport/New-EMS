// Starts `next dev` with a larger heap so Next's render workers don't OOM on the
// heavier pages ("Jest worker encountered child process exceptions, exceeding
// retry limit" on /data/[meter], /chart/[metric]).
//
// It sets NODE_OPTIONS (which the worker child processes inherit) and then runs
// Next's CLI *in this process* — no child_process.spawn, which fails with
// "spawn UNKNOWN" on Windows. Being plain `node dev.mjs`, it works the same from
// cmd, PowerShell or Git Bash.
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";

const HEAP = "--max-old-space-size=4096";
if (!(process.env.NODE_OPTIONS ?? "").includes("max-old-space-size")) {
  process.env.NODE_OPTIONS = `${process.env.NODE_OPTIONS ?? ""} ${HEAP}`.trim();
}

const require = createRequire(import.meta.url);
const nextBin = require.resolve("next/dist/bin/next");

// Make Next's CLI parse:  dev -p 3400
process.argv = [process.argv[0], nextBin, "dev", "-p", "3400"];
await import(pathToFileURL(nextBin).href);
