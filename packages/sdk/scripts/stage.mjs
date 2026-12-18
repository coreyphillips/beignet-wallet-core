// Build a standalone tarball. Consumers never need the two source checkouts.
import { copyFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const engine = resolve(process.env.BEIGNET_PORTABLE_ENGINE_DIR ||
  resolve(root, "../../../beignet-portable-engine"));
const pkg = JSON.parse(await readFile(resolve(engine, "package.json"), "utf8"));
if (pkg.name !== "@beignet/portable-engine") throw Error("Expected @beignet/portable-engine.");
const dist = resolve(root, "dist");
// The package version alone does not identify the unified payment guard.
// Rebuild the locked engine before updating these hashes.
const pin = JSON.parse(await readFile(resolve(root, "engine.json"), "utf8"));
async function pinnedFile(path, hash) {
  const bytes = await readFile(resolve(engine, path));
  if (createHash("sha256").update(bytes).digest("hex") !== hash)
    throw Error(`Unexpected ${path}. Run npm ci at portable engine revision ${pin.commit}.`);
  return bytes;
}
const bundle = await pinnedFile("dist/portable.mjs", pin.bundleSha256);
const declarations = await pinnedFile("portable/types.d.ts", pin.typesSha256);
await mkdir(resolve(dist, "core"), { recursive: true });
for (const name of ["index.js", "index.d.ts", "direct-funding.js", "funding-envelope.js",
  "lfbw.js", "payment-uri.js", "primary-uri.js"]) {
  await copyFile(resolve(root, "../../src", name), resolve(dist, "core", name));
}
await copyFile(resolve(root, "../../LICENSE"), resolve(root, "LICENSE"));
await copyFile(resolve(engine, "LICENSE"), resolve(dist, "LICENSE-portable"));
await writeFile(resolve(dist, "portable.js"), bundle);
await writeFile(resolve(dist, "portable.d.ts"), declarations);
await copyFile(resolve(root, "engine.json"), resolve(dist, "engine.json"));
for (const name of ["react.js", "react.d.ts"]) {
  await copyFile(resolve(root, "src", name), resolve(dist, name));
}
