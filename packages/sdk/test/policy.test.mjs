import test from "node:test";
import assert from "node:assert/strict";
import { bech32Encode } from "../dist/core/payment-uri.js";
import { parsePayment } from "../dist/core/index.js";
import { canAutoPay, normalizePaymentLink, parsePubky, payableEndpoints, reviewAlternatives } from "../dist/policy.js";

const address = "bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4";
const regtest = "bcrt1qw508d6qejxtdg4y5r3zarvary0c5xw7kygt080";
// Unsigned parser fixtures with a timestamp of zero and a payment hash.
function invoice(amount = "10u", expiry = []) {
  return bech32Encode("lnbc" + amount, [
    ...Array(7).fill(0), 1, 1, 20, ...Array(52).fill(0), ...expiry, ...Array(104).fill(0),
  ]);
}
const request = invoice();
const policy = { enabled: true, percent: 50 };
const review = {
  destination: request, amountSats: 1000, feeSats: 10, totalSats: 1010,
  expiresAt: 30_000, warnings: [], route: "lightning",
};
const scan = { request, source: "camera", review, availableSats: 2020, policy, now: 1 };

test("payment links only prefill, including a link that names a trusted source", () => {
  assert.deepEqual(normalizePaymentLink(" LIGHTNING:" + request + " "), { source: "link", request });
  const link = "bitcoin:" + address + "?source=tap&lightning=" + request;
  assert.deepEqual(normalizePaymentLink(link), { source: "link", request: link });
  assert.throws(() => { normalizePaymentLink(link).source = "camera"; }, TypeError);
  assert.equal(canAutoPay({ ...scan, ...normalizePaymentLink(link) }), false);
  for (const input of ["chicory-nfc:lightning:" + request, "https://example.org", "lightning:", "", null])
    assert.equal(normalizePaymentLink(input), null);
});

test("auto-pay requires an enabled policy and separately opted-in tap source", () => {
  assert.equal(canAutoPay(scan), true);
  for (const source of ["tap", "manual", "link", "image", "paste", "pubky"])
    assert.equal(canAutoPay({ ...scan, source }), false);
  const withTap = { ...policy, tapToPay: true };
  assert.equal(canAutoPay({ ...scan, source: "tap", policy: withTap }), true);
  assert.equal(canAutoPay({ ...scan, source: "tap", policy: { ...withTap, enabled: false } }), false);
  for (const percent of [0, NaN, -1, 101, 50.5])
    assert.equal(canAutoPay({ ...scan, policy: { ...policy, percent } }), false);
});

test("the whole debit, approved destination, expiry and warnings constrain auto-pay", () => {
  assert.equal(canAutoPay({ ...scan, availableSats: 2019 }), false);
  assert.equal(canAutoPay({ ...scan, now: review.expiresAt }), false);
  assert.equal(canAutoPay({ ...scan, request: invoice("") }), false);
  assert.equal(canAutoPay({ ...scan, request: "bitcoin:" + address + "?lightning=" + request }), true);
  for (const change of [
    { method: "direct-funding" }, { route: "bitcoin" }, { max: true }, { totalSats: 1000 },
    { destination: invoice("9u") }, { feeSats: -5 }, { warnings: null }, { warnings: ["Unknown warning"] },
  ]) assert.equal(canAutoPay({ ...scan, review: { ...review, ...change } }), false);
  const upper = request.toUpperCase();
  const warnings = [parsePayment(upper).warnings[0].message, "Long route may be less reliable"];
  assert.equal(canAutoPay({ ...scan, request: upper, review: { ...review, warnings } }), true);
  assert.equal(canAutoPay({ ...scan, review: { ...review, warnings } }), false);
});

test("Pubky recognition accepts only the three canonical forms", () => {
  const key = "5jsjx1o6fzu6aeeo697r3i5rx15zq41kikcye8wtwdqm4nb4tryo";
  for (const prefix of ["", "pubky", "pubky://"])
    assert.equal(parsePubky(" " + prefix + key + " "), key);
  for (const input of [address, request, key.toUpperCase(), key + "/path", key.slice(0, -1) + "b"])
    assert.equal(parsePubky(input), null);
});

const endpoint = (identifier, payload) => ({ appId: "shop", identifier: "btc-" + identifier, payload });
const options = [
  endpoint("bitcoin-p2wpkh", address),
  endpoint("bitcoin-p2wpkh", "bitcoin:" + address + "?amount=0.00001"),
  endpoint("lightning-bolt11", JSON.stringify({ value: request })),
  endpoint("lightning-bolt11", invoice("20u")),
  endpoint("lightning-bolt11", invoice("")),
  endpoint("regtest-p2wpkh", regtest),
  endpoint("lightning-bolt11", address),
  endpoint("lightning-bolt11", "{"),
  endpoint("lightning-bolt12", request),
];

test("resolved lists prefer valid invoices, preserve order and enforce the network and expiry margin", () => {
  const sorted = payableEndpoints(options, "mainnet", 0);
  assert.deepEqual(sorted.map(x => x.endpoint), [2, 3, 4, 0, 1].map(i => options[i]));
  assert.deepEqual(sorted.map(x => x.amountSats), [1000, 2000, null, null, 1000]);
  assert.deepEqual(payableEndpoints(options, "regtest", 0).map(x => x.request), [regtest]);
  assert.deepEqual(payableEndpoints(options, "testnet", 0), []);
  assert.equal(payableEndpoints(options, "mainnet", 3_600_000).length, 2);
  const short = [endpoint("lightning-bolt11", invoice("10u", [6, 0, 2, 1, 28]))];
  assert.equal(payableEndpoints(short, "mainnet", 0).length, 1);
  assert.equal(payableEndpoints(short, "mainnet", 1).length, 0);
});

test("only a refused review offers compatible alternatives at the same amount", () => {
  const sorted = payableEndpoints(options, "mainnet", 0);
  assert.deepEqual(reviewAlternatives(sorted, 0, "NO_ROUTE", 1000), sorted.slice(2));
  assert.deepEqual(reviewAlternatives(sorted, 0, "INSUFFICIENT_FUNDS", 999), []);
  assert.deepEqual(reviewAlternatives(sorted, 3, "INVOICE_EXPIRED", 1000), []);
  for (const code of ["RESULT_UNCERTAIN", "ALREADY_SUBMITTED", "PRIMARY_DOWN", "INVALID_RESPONSE"])
    assert.deepEqual(reviewAlternatives(sorted, 0, code, 1000), []);
});
