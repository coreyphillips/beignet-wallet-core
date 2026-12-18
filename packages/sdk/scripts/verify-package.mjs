// Test the exact artifact that a consumer would install outside the source tree.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { copyFile, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const source = fileURLToPath(new URL("../", import.meta.url));
const cwd = await mkdtemp(join(tmpdir(), "beignet-sdk-"));
const npm = process.platform === "win32" ? "npm.cmd" : "npm";
const run = (cmd, args, opts) => execFileSync(cmd, args, { cwd, encoding: "utf8", ...opts });
try {
  const pkg = JSON.parse(await readFile(join(source, "package.json"), "utf8"));
  run(npm, ["pack", "--loglevel=error"], { cwd: source, stdio: "inherit" });
  const archive = join(source, `beignet-sdk-${pkg.version}.tgz`);
  await writeFile(join(cwd, "package.json"), JSON.stringify({ type: "module", private: true }));
  run(npm, ["install", "--offline", "--ignore-scripts", "--no-audit", "--no-fund", archive]);
  const installed = join(cwd, "node_modules", "@beignet", "sdk");
  for (const entry of Object.values(pkg.exports)) {
    for (const path of typeof entry === "string" ? [entry] : Object.values(entry))
      await readFile(join(installed, path));
  }
  await copyFile(join(installed, "examples/coffee.mjs"), join(cwd, "coffee.mjs"));
  for (const name of ["consumer.ts", "tsconfig.json", "portable.test.mjs"])
    await copyFile(join(source, "test", name), join(cwd, name));
  run(process.execPath, [fileURLToPath(import.meta.resolve("typescript/bin/tsc")), "-p", "tsconfig.json"],
    { stdio: "inherit" });
  run(process.execPath, ["--test", "portable.test.mjs"], { stdio: "inherit" });
  await writeFile(join(cwd, "offline.mjs"), "globalThis.fetch = undefined;");
  for (const input of ["", "\n", "PAY\nPAY\n"]) {
    const output = run(process.execPath, ["--import", "./offline.mjs", "coffee.mjs"], { input, timeout: 5000 });
    assert.match(output, /waiting beignet-demo:request/);
    assert.match(output, /request 2,500 sats pending/);
    if (input.startsWith("PAY")) {
      assert.equal(output.match(/sent 1,200 sats completed/g)?.length, 1);
      assert.match(output, /Available 283,449 sats/);
    } else {
      assert.match(output, /Payment skipped/);
      assert.equal(output.match(/Available 284,650 sats/g)?.length, 2);
    }
  }
  console.log("Installed SDK passed isolated JS, TypeScript, demo and disconnected wallet checks.");
} finally {
  await rm(cwd, { recursive: true, force: true });
}
