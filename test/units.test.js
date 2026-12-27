import test from "node:test";
import assert from "node:assert/strict";
import { formatUnits, parseUnits, WalletError } from "../src/index.js";

// An asset's units go up to 2^64-1, far past what a number holds.
const MAX = "18446744073709551615";
const refusedWith = (code) => (error) => error instanceof WalletError && error.code === code;

test("a typed amount is read exactly, whatever its size", () => {
  for (const [text, decimals, units] of [
    ["0", 2, "0"],
    ["0.00", 2, "0"],
    ["12.5", 2, "1250"],
    ["12.50", 2, "1250"],
    [".5", 2, "50"],
    ["5.", 2, "500"],
    ["007", 0, "7"],
    ["  3 ", 0, "3"],
    ["1,234,567.89", 2, "123456789"],
    ["9007199254740993", 0, "9007199254740993"],
    ["90071992547409.93", 2, "9007199254740993"],
    ["0.000000000001", 12, "1"],
    [MAX, 0, MAX],
    ["184467440737.09551615", 8, MAX],
    ["18,446,744.073709551615", 12, MAX],
    // Nobody says where the point goes: whole units.
    ["1250", null, "1250"],
    ["1250", undefined, "1250"],
  ])
    assert.equal(parseUnits(text, decimals), units, `${text} with ${decimals} decimals`);
});

test("an amount that is not one, has too many decimals or is too large is refused", () => {
  const digits = "\u{661}\u{662}";
  for (const text of ["", " ", ".", ",", "-1", "+1", "1e3", "0x10", "1,5", "12,34", "1,2345", ",123", "1,234,56", "0,500", "00,500", "0,500.5",
    "1 000", "1_000", "1.2.3", "1.5,000", "$5", "NaN", digits, 12.5, 12, 12n, null, undefined, {}, ["1"]])
    assert.throws(() => parseUnits(text, 2), refusedWith("INVALID_AMOUNT"), String(text));
  for (const [text, decimals] of [["1.234", 2], ["1.230", 2], ["1.5", 0], ["1.5", null], ["0.0000000000001", 12]])
    assert.throws(() => parseUnits(text, decimals), refusedWith("INVALID_AMOUNT"), text);
  for (const [text, decimals] of [
    ["18446744073709551616", 0], ["184467440737.09551616", 8], [MAX, 1], ["9".repeat(100000), 0],
  ])
    assert.throws(() => parseUnits(text, decimals), refusedWith("INVALID_AMOUNT"));
  for (const decimals of [-1, 13, 1.5, "2", NaN])
    assert.throws(() => parseUnits("1", decimals), refusedWith("INVALID_PARAMS"), String(decimals));
});

test("units are shown with every place their asset has", () => {
  for (const [units, decimals, text] of [
    ["0", 2, "0.00"],
    ["5", 2, "0.05"],
    ["1250", 2, "12.50"],
    ["123456789", 2, "1,234,567.89"],
    ["100", 2, "1.00"],
    ["1250", 0, "1,250"],
    ["1", 12, "0.000000000001"],
    ["9007199254740993", 0, "9,007,199,254,740,993"],
    [MAX, 8, "184,467,440,737.09551615"],
    [MAX, 0, "18,446,744,073,709,551,615"],
    ["1250", null, "1,250"],
    ["1250", undefined, "1,250"],
  ])
    assert.equal(formatUnits(units, decimals), text);
  for (const units of [1250, 1250n, "", "-1", "1.5", "01", "1,000", " 1", null, undefined, "18446744073709551616"])
    assert.throws(() => formatUnits(units, 2), refusedWith("INVALID_AMOUNT"), String(units));
  for (const decimals of [-1, 13, 1.5, "2"])
    assert.throws(() => formatUnits("1", decimals), refusedWith("INVALID_PARAMS"), String(decimals));
});

test("what is shown reads back as the same units", () => {
  let seed = 1n;
  for (let i = 0; i < 2000; i++) {
    seed = (seed * 6364136223846793005n + 1442695040888963407n) % 2n ** 64n;
    // All sizes, not only the large ones a random number mostly is.
    const units = String(seed >> BigInt(i % 64));
    for (const decimals of [0, 2, 8, 12, null])
      assert.equal(parseUnits(formatUnits(units, decimals), decimals), units);
  }
});
