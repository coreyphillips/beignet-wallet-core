import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import test from "node:test";
import { fileURLToPath } from "node:url";

const example = fileURLToPath(new URL("../examples/lightning-first.js", import.meta.url));
const run = (input) =>
  execFileSync(process.execPath, [example], { input, encoding: "utf8", timeout: 5000 });

test("the example leaves funds untouched on Enter or end of input", () => {
  for (const input of ["\n", ""]) {
    const output = run(input);
    assert.match(output, /waiting · beignet-demo:request\//);
    assert.match(output, /Payment skipped\./);
    assert.equal(output.match(/Available 284,650 sats/g)?.length, 2);
    assert.doesNotMatch(output, /sent ·/);
  }
});

test("the example simulates one reviewed send and leaves the receipt pending", () => {
  const output = run("PAY\nPAY\n");
  assert.match(output, /Maximum routing fee 1 sat · total up to 1,201 sats/);
  assert.match(output, /Available 283,449 sats/);
  assert.equal(output.match(/sent · 1,200 sats · completed/g)?.length, 1);
  assert.match(output, /request · 2,500 sats · pending/);
});
