import test from "node:test";
import assert from "node:assert/strict";
import { DemoWalletClient, LIGHTNING_FEE_HEADROOM_SATS, buildBip21, parsePayment } from "../src/index.js";
import { bech32Encode, convertBits } from "../src/payment-uri.js";
import { HASH, NOW, assetWallet, both, holdsBitcoin, without } from "./asset-fixture.js";

// An invoice can ask for a part of a sat. It is paid to the millisatoshi and
// shown in whole sats, rounded up, as the engine rounds what it lists as sent.
const ADDRESS = bech32Encode("bc", [0, ...convertBits(new Array(20).fill(7), 8, 5, true)]);
const up = (msat) => Number((msat + 999n) / 1000n);
const down = (msat) => Number(msat / 1000n);
/** An invoice for that many millisatoshis, or for any amount. */
const invoiceFor = (msat) => {
  const amount = msat === null ? "" : msat % 100n ? `${msat * 10n}p` : `${msat / 100n}n`;
  return bech32Encode(`lnbc${amount}`, new Array(111).fill(0));
};
const WITH_A_PART = [[10000500n, 10001], [10000001n, 10001], [10000999n, 10001], [1001n, 2], [999n, 1], [500n, 1], [1n, 1]];

/**
 * A bitcoin wallet whose engine counts in millisatoshis and answers in whole
 * sats as the real one does: what it reads off an invoice rounds down, what it
 * lists as sent rounds up with its fee in it, a limit is held against the
 * amount and the most its fee may be, and an amount that comes with an invoice
 * of a fixed amount is ignored. `msat` is what the invoice asks for.
 */
function wallet(options, msat, { feeMsat = 0n, limitSats = Infinity, ...routes } = {}) {
  const paid = [];
  const made = assetWallet({
    ...without(holdsBitcoin, "/x/assets/state"),
    "/invoice/decode": () => ({
      paymentHash: HASH, description: "Coffee", timestamp: NOW / 1000 - 60, expiry: 3600,
      ...(msat === null ? {} : { amountSats: down(msat) }),
    }),
    "/payment/estimate": { estimatedFeeSats: up(feeMsat) },
    "/invoice/pay-safe": ({ amountSats, maxFeeSats }) => {
      const amount = msat ?? BigInt(amountSats) * 1000n;
      const payment = { paymentHash: HASH, direction: "OUTGOING", createdAt: NOW };
      if (up(amount + BigInt(maxFeeSats) * 1000n) > limitSats)
        return { ...payment, status: "FAILED", amountSats: down(amount), failureDescription: "[SPENDING_LIMIT_EXCEEDED] Over the limit" };
      paid.push(amount);
      Object.assign(payment, { status: "COMPLETED", amountSats: up(amount + feeMsat), feeSats: up(feeMsat) });
      made.routes["/payments"] = [payment];
      return payment;
    },
    ...routes,
  }, { ...options, assets: undefined });
  return { ...made, paid };
}

test("an invoice that asks for a part of a sat is read, its whole sats rounded up", () => {
  for (const [msat, amountSats] of WITH_A_PART) {
    const invoice = invoiceFor(msat);
    const read = { kind: "bolt11", invoice, network: "mainnet", amountSats, amountMsat: String(msat), warnings: [] };
    for (const request of [invoice, `lightning:${invoice}`, `bitcoin:?lightning=${invoice}`])
      assert.deepEqual(parsePayment(request), read, request);
  }
  // The most there can be, and a millisatoshi more.
  const most = 2100000000000000n * 1000n;
  assert.equal(parsePayment(invoiceFor(most)).amountSats, 2100000000000000);
  assert.equal(parsePayment(invoiceFor(most + 1n)).code, "AMOUNT_OVER_MAX_MONEY");
});

test("an invoice of whole sats, or without an amount, reads as it did", () => {
  for (const [msat, amountSats] of [[10000000n, 10000], [1000n, 1], [0n, 0], [null, null]]) {
    const invoice = invoiceFor(msat);
    assert.deepEqual(parsePayment(invoice), { kind: "bolt11", invoice, network: "mainnet", amountSats, warnings: [] });
  }
});

test("beside an address such an invoice is left out, and the address is paid what the link asks for", () => {
  const link = (amountSats, msat) => parsePayment(buildBip21({ address: ADDRESS, amountSats, lightning: invoiceFor(msat) }));
  for (const amount of [9999, 10000, 10001, 10150]) {
    const { kind, amountSats, lightning, warnings } = link(amount, 10000500n);
    assert.deepEqual([kind, amountSats, lightning, warnings.map(({ code }) => code)], ["onchain", amount, null, ["LN_PAYLOAD_UNPARSEABLE"]]);
  }
  for (const amount of [9999, 10001]) assert.equal(link(amount, 10000000n).code, "AMOUNT_CONFLICT", amount);
});

both("a link with an address beside such an invoice pays the address what the link asks for", async (options) => {
  for (const amountSats of [9999, 10000, 10001, 10150]) {
    const { client, paid, asked } = wallet(options, 10000500n, {
      "/fees/estimates": { normal: 3 },
      "/channel/splice-quote": { feeSats: 400, maxAmountSats: 150000, minAmountSats: 330 },
      "/channel/splice-out": { ok: true, operationId: "op", status: "completed" },
    });
    const request = buildBip21({ address: ADDRESS, amountSats, lightning: invoiceFor(10000500n) });
    const review = await client.prepareSend({ request });
    assert.deepEqual([review.destination, review.route, review.amountSats], [ADDRESS, "bitcoin", amountSats]);
    await client.send(review);
    assert.equal(asked("/channel/splice-out")[0].body.amountSats, amountSats);
    assert.deepEqual(paid, []);
  }
});

both("an invoice is paid as it asks, to the millisatoshi, and reviewed rounded up", async (options) => {
  const invoice = invoiceFor(10000500n);
  for (const request of [invoice, invoice.toUpperCase(), `bitcoin:?lightning=${invoice}`]) {
    const { client, paid, asked } = wallet(options, 10000500n, { feeMsat: 1200n });
    // An app hands back the amount it read.
    const { amountSats } = parsePayment(request);
    const review = await client.prepareSend({ request, amountSats });
    assert.deepEqual([review.destination, review.route, review.amountSats, review.estimatedFeeSats, review.feeSats, review.totalSats],
      [invoice, "lightning", 10001, 2, 2 + LIGHTNING_FEE_HEADROOM_SATS, 10013], request);
    assert.deepEqual(asked("/payment/estimate")[0].body, { bolt11: invoice });
    const result = await client.send(review);
    // The engine takes the amount off the invoice, and no rounded one goes with it.
    assert.deepEqual(asked("/invoice/pay-safe")[0].body, { bolt11: invoice, maxFeeSats: 12 });
    assert.deepEqual(paid, [10000500n]);
    assert.deepEqual([result.status, result.amountSats, result.feeSats], ["completed", 10001, 2]);
  }
});

both("no total is smaller than what leaves the wallet, and Activity agrees with the review", async (options) => {
  let seed = 7;
  const below = (limit) => (seed = (seed * 48271) % 2147483647) % limit;
  for (let round = 0; round < 300; round++) {
    // Whole sats among them, and amounts under one.
    const msat = BigInt(round % 5 === 0 ? 1 + below(999) : round % 5 === 1 ? 1000 * (1 + below(50000)) : 1 + below(50000000));
    const feeMsat = BigInt(round % 3 === 0 ? 0 : below(20000));
    const { client, paid } = wallet(options, msat, { feeMsat });
    const review = await client.prepareSend({ request: invoiceFor(msat) });
    const result = await client.send(review);
    const { activity: [row] } = await client.snapshot();
    const left = msat + feeMsat;
    const told = `${msat} and ${feeMsat} msat`;
    assert.deepEqual(paid, [msat], told);
    assert.equal(review.amountSats, up(msat), told);
    assert.ok(BigInt(review.totalSats) * 1000n >= left, told);
    assert.equal(result.amountSats, review.amountSats, told);
    // The engine's row counts the fee in.
    assert.equal(row.amountSats, up(left), told);
    assert.ok(row.amountSats >= review.amountSats && row.amountSats <= review.totalSats, told);
    if (!feeMsat) assert.equal(row.amountSats, review.amountSats, told);
  }
});

both("less than one sat is shown as one, never as nothing", async (options) => {
  for (const msat of [1n, 500n, 999n]) {
    const { client, paid, asked } = wallet(options, msat);
    const review = await client.prepareSend({ request: invoiceFor(msat), amountSats: 1 });
    assert.deepEqual([review.amountSats, review.totalSats], [1, 1 + LIGHTNING_FEE_HEADROOM_SATS]);
    assert.equal((await client.send(review)).amountSats, 1);
    // The engine reads 0 sats off such an invoice, which is not an open amount.
    assert.equal("amountSats" in asked("/invoice/pay-safe")[0].body, false);
    assert.deepEqual(paid, [msat]);
    assert.equal((await client.snapshot()).activity[0].amountSats, 1);
  }
  const preview = new DemoWalletClient();
  const review = await preview.prepareSend({ request: invoiceFor(500n) });
  assert.equal(review.amountSats, 1);
  assert.equal((await preview.send(review)).amountSats, 1);
});

both("another amount than the invoice asks for is refused, typed or read by the engine", async (options) => {
  for (const [msat, typed] of [[10000500n, [10000, 10002, 1]], [500n, [2]]])
    for (const amountSats of typed) {
      const { client, asked } = wallet(options, msat);
      await assert.rejects(client.prepareSend({ request: invoiceFor(msat), amountSats }), { code: "AMOUNT_CONFLICT" });
      assert.equal(asked("/payment/estimate").length, 0);
    }
  await assert.rejects(wallet(options, 10000500n).client.quoteMax({ request: invoiceFor(10000500n) }), { code: "MAX_FIXED_AMOUNT" });
  for (const [msat, answers] of [
    [10000500n, [[9999, "AMOUNT_CONFLICT"], [10001, "AMOUNT_CONFLICT"], [0, "AMOUNT_CONFLICT"]]],
    [500n, [[1, "AMOUNT_CONFLICT"], [undefined, "INVALID_RESPONSE"]]],
    // The engine names an amount wherever the invoice does.
    [10000500n, [[undefined, "INVALID_RESPONSE"], [null, "INVALID_RESPONSE"], [10000.5, "INVALID_RESPONSE"]]],
    // As before for whole sats.
    [10000000n, [[9999, "AMOUNT_CONFLICT"], [10001, "AMOUNT_CONFLICT"]]],
  ])
    for (const [amountSats, code] of answers) {
      const { client, routes, asked } = wallet(options, msat);
      const decode = routes["/invoice/decode"];
      routes["/invoice/decode"] = () => ({ ...decode(), amountSats });
      await assert.rejects(client.prepareSend({ request: invoiceFor(msat) }), { name: "WalletError", code }, `${msat}: ${amountSats}`);
      assert.equal(asked("/payment/estimate").length, 0);
    }
});

both("what can be sent, and a limit on spending, count the total that was reviewed", async (options) => {
  for (const msat of [10000500n, 500n, 10000000n]) {
    const total = up(msat) + LIGHTNING_FEE_HEADROOM_SATS;
    const request = invoiceFor(msat);
    for (const [limitSats, status] of [[total, "completed"], [total - 1, "failed"]]) {
      const { client, paid } = wallet(options, msat, { limitSats });
      const review = await client.prepareSend({ request });
      assert.equal(review.totalSats, total);
      assert.equal((await client.send(review)).status, status, `${msat} msat with a limit of ${limitSats}`);
      assert.equal(paid.length, status === "completed" ? 1 : 0);
    }
    await wallet(options, msat, { "/liquidity": { maxSendableSats: total } }).client.prepareSend({ request });
    await assert.rejects(wallet(options, msat, { "/liquidity": { maxSendableSats: total - 1 } }).client.prepareSend({ request }),
      { code: "INSUFFICIENT_FUNDS" });
  }
});

both("a request this wallet makes is still for whole sats", async (options) => {
  for (const [msat, shown] of [[9999500n, false], [10000500n, false], [10000000n, true]]) {
    const made = invoiceFor(msat);
    const { client, calls } = wallet(options, msat, {
      "/address/new": { address: ADDRESS },
      "/invoice/create": { bolt11: made, paymentHash: HASH },
      "/invoice/decode": { paymentHash: HASH, amountSats: down(msat), timestamp: NOW / 1000, expiry: 600 },
      "/invoices": [{ bolt11: made, paymentHash: HASH, status: "PENDING", amountSats: down(msat), createdAt: NOW }],
      "/receive/requests": (body) => (body ? { request: { ...body.request, createdAt: NOW } } : { requests: [] }),
    });
    const quote = await client.quoteReceive({ amountSats: 10000 });
    const asked = client.receive(quote);
    if (shown) assert.equal((await asked).amountSats, 10000);
    else await assert.rejects(asked, { name: "WalletError" });
    const imported = client.importReceiveRequest(buildBip21({ address: ADDRESS, amountSats: 10000, lightning: made }));
    if (shown) assert.equal((await imported).amountSats, 10000);
    else await assert.rejects(imported, { code: "INVALID_REQUEST" });
    assert.equal(calls.some(({ method, path }) => method === "POST" && path === "/receive/requests"), shown);
  }
});
