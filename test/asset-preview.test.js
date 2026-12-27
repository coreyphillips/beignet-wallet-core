import assert from "node:assert/strict";
import test from "node:test";
import { DEMO_ASSETS, DemoWalletClient, assetMessage } from "../src/index.js";
import { NOW } from "./asset-fixture.js";
import { ADDRESS, payingWallet } from "./asset-module.js";

// The preview pays and is paid in the units it holds, moves its balance, and
// says no in the words of a real wallet.
const [dollar, points] = DEMO_ASSETS;
const PREVIEW = "Preview only. No real money will move.";
const REVIEW_AGAIN = { code: "INVALID_REVIEW", message: "Review this payment again before sending." };
function preview(options) {
  const clock = { now: NOW };
  const client = new DemoWalletClient({ unit: dollar.assetId, now: () => clock.now, ...options });
  return { client, clock };
}
const balanceOf = async (client) => {
  const { assetBalance: { totalUnits, availableUnits, receivableUnits } } = await client.snapshot();
  assert.equal(availableUnits, totalUnits);
  return [totalUnits, receivableUnits].map(BigInt);
};
/** The module of a real wallet, for its invoices alone. */
const invoices = () => payingWallet().module;

test("the preview pays with its asset, and its balance and activity say so", async () => {
  for (const [unit, units, feeUnits, totalUnits] of [[dollar, "2520", "13", "2533"], [points, "26", "1", "27"]]) {
    const { client } = preview({ unit: unit.assetId });
    const [total, room] = await balanceOf(client);
    const review = await client.prepareSend({ request: "demo" });
    assert.deepEqual(review, {
      id: review.id, destination: "Preview recipient", description: "Coffee with a friend", amountSats: 4200, feeSats: 0,
      feeLabel: "Maximum fee", totalSats: 4200, unit, units, feeUnits, totalUnits, carrierSats: 354, route: "lightning",
      paymentHash: `demo:${review.id}`, expiresAt: NOW + 60000, warnings: [PREVIEW],
    });
    const result = await client.send(review);
    const paid = {
      id: review.id, status: "completed", amountSats: 4200, feeSats: 0, feeKnown: false, feeEstimated: false,
      paymentHash: review.paymentHash, asset: { unit, units, feeUnits }, message: "Payment sent.",
    };
    assert.deepEqual(result, paid);
    // Sent again it is the same payment.
    assert.deepEqual(await client.send(review), paid);
    assert.deepEqual(await balanceOf(client), [total - BigInt(totalUnits), room + BigInt(totalUnits)]);
    const [row, other] = (await client.snapshot()).activity;
    assert.deepEqual([row.kind, row.status, row.title, row.description, row.amountSats, row.asset], [
      "sent", "completed", "Payment sent", "Coffee with a friend", 4200, { unit, units, feeUnits },
    ]);
    assert.notEqual(other.paymentHash, review.paymentHash);
  }
});

test("the preview pays an invoice for its amount, or for the units that were typed", async () => {
  const { client } = preview();
  const module = invoices();
  const fixed = await client.prepareSend({ request: module.invoice({ sats: 10000 }).bolt11 });
  assert.deepEqual([fixed.amountSats, fixed.units, fixed.feeUnits, fixed.totalUnits], [10000, "6000", "30", "6030"]);
  const { bolt11 } = module.invoice({ sats: null });
  for (const request of [bolt11, "demo"]) {
    const typed = await client.prepareSend({ request, amountUnits: "1500" });
    assert.deepEqual([typed.amountSats, typed.units, typed.feeUnits, typed.totalUnits], [2500, "1500", "8", "1508"]);
  }
  await assert.rejects(client.prepareSend({ request: bolt11, amountUnits: "99999999" }),
    { code: "INSUFFICIENT_OUTBOUND", message: assetMessage("INSUFFICIENT_OUTBOUND") });
});

test("a payment of the preview ends as it is told to", async () => {
  for (const [sendEnds, status, gone, message] of [
    ["paid", "completed", true, "Payment sent."],
    ["failed", "failed", false, "The payment did not go through. Nothing was sent."],
    ["uncertain", "uncertain", true, "The payment result is unknown. Check Activity before sending again."],
  ]) {
    const { client } = preview({ sendEnds });
    const [total] = await balanceOf(client);
    const review = await client.prepareSend({ request: "demo" });
    const result = await client.send(review);
    assert.deepEqual([result.status, result.message], [status, message]);
    assert.deepEqual(await client.send(review), result);
    assert.equal((await client.snapshot()).activity[0].status, status);
    assert.equal((await balanceOf(client))[0], gone ? total - 2533n : total);
  }
  const { client } = preview({ sendEnds: "refused" });
  const before = await client.snapshot();
  const review = await client.prepareSend({ request: "demo" });
  await assert.rejects(client.send(review), { code: "QUOTE_CHANGED", message: assetMessage("QUOTE_CHANGED") });
  await assert.rejects(client.send(review), REVIEW_AGAIN);
  const after = await client.snapshot();
  assert.deepEqual([after.assetBalance, after.activity], [before.assetBalance, before.activity]);
  for (const options of [{ sendEnds: "lost" }, { receiveEnds: "returned" }])
    assert.throws(() => preview(options), { code: "INVALID_PARAMS", message: "Choose a way for the preview's payments to end." });
});

test("the preview sends a review once, unchanged and in time", async () => {
  const { client, clock } = preview();
  const review = await client.prepareSend({ request: "demo" });
  await assert.rejects(client.send({ ...review, totalUnits: "1" }), { code: "REVIEW_CHANGED" });
  clock.now += 60000;
  await assert.rejects(client.send(review), { code: "QUOTE_EXPIRED" });
  await assert.rejects(client.send({ ...review, id: "another", paymentHash: "demo:another" }), REVIEW_AGAIN);
  // Two reviews that together are more than it holds.
  const many = { request: "demo", amountUnits: "90000" };
  const [one, two] = [await client.prepareSend(many), await client.prepareSend(many)];
  await client.send(one);
  await assert.rejects(client.send(two), { code: "INSUFFICIENT_OUTBOUND" });
});

test("a request of the preview waits, and is paid in units", async () => {
  const { client, clock } = preview();
  const [total, room] = await balanceOf(client);
  const quote = await client.quoteReceive({ amountUnits: "1500", description: "Lunch" });
  const warnings = ["Preview only. This request cannot receive real funds."];
  assert.deepEqual(quote, {
    id: quote.id, amountSats: 2500, description: "Lunch", feeSats: 0, netSats: 2500, unit: dollar, units: "1500", openingFeeUnits: "0",
    netUnits: "1500", expiresAt: NOW + 60000, warnings,
  });
  const request = await client.receive(quote);
  const paymentHash = `demo:${quote.id}`;
  assert.deepEqual(request, {
    id: quote.id, uri: `beignet-demo:request/${quote.id}?amount=2500`, bitcoinTracking: "lightning-only", unit: dollar, units: "1500",
    openingFeeUnits: "0", createdAt: NOW, bolt11: "", paymentHash, amountSats: 2500, description: "Lunch", feeSats: 0,
    expiresAt: NOW + 600000, warnings, demo: true,
  });
  const nothing = { receivedSats: 0, confirmedSats: 0, pendingSats: 0, method: "lightning", paymentHash, txids: [] };
  assert.deepEqual(await client.getReceiveStatus(request), { phase: "waiting", ...nothing });
  let [row] = (await client.snapshot()).activity;
  assert.deepEqual([row.kind, row.status, row.asset, row.receiveRequest],
    ["request", "pending", { unit: dollar, units: "1500", feeUnits: "0" }, request]);
  clock.now += 5000;
  assert.deepEqual(await client.getReceiveStatus(request), {
    ...nothing, phase: "completed", receivedSats: 2500, confirmedSats: 2500, activityId: row.id, asset: { unit: dollar, units: "1500" },
  });
  [row] = (await client.snapshot()).activity;
  assert.deepEqual([row.kind, row.status, row.title], ["received", "completed", "Payment received"]);
  assert.deepEqual(await balanceOf(client), [total + 1500n, room - 1500n]);
  await assert.rejects(client.getReceiveStatus({ ...request, paymentHash: "demo:other" }),
    { code: "NOT_FOUND", message: "This wallet knows no such request." });
});

test("a request of the preview can go unpaid, or be paid and taken back", async () => {
  for (const [receiveEnds, steps] of [
    ["expired", [[5000, "waiting", "pending", 0n], [600000, "waiting", "expired", 0n]]],
    ["lost", [[5000, "completed", "completed", 1500n], [15000, "failed", "failed", 0n], [600000, "failed", "failed", 0n]]],
  ]) {
    const { client, clock } = preview({ receiveEnds });
    const [total] = await balanceOf(client);
    const request = await client.receive(await client.quoteReceive({ amountUnits: "1500" }));
    for (const [later, phase, status, came] of steps) {
      clock.now += later;
      const standing = await client.getReceiveStatus(request);
      assert.equal(standing.phase, phase);
      assert.equal(standing.asset?.lost, phase === "failed" ? true : undefined);
      const [row] = (await client.snapshot()).activity;
      assert.deepEqual([row.status, row.asset?.lost], [status, phase === "failed" ? true : undefined]);
      assert.equal((await balanceOf(client))[0], total + came, `${receiveEnds} after ${later}`);
    }
  }
});

test("a request that the preview has no room left for is not paid, and runs out", async () => {
  const { client, clock } = preview();
  const [total, room] = await balanceOf(client);
  const requests = [];
  for (const amountUnits of [String(room), "1500"]) requests.push(await client.receive(await client.quoteReceive({ amountUnits })));
  const standing = async () => {
    const { activity } = await client.snapshot();
    return requests.map(({ paymentHash }) => activity.find((row) => row.paymentHash === paymentHash).status);
  };
  clock.now += 5000;
  assert.deepEqual(await standing(), ["completed", "pending"]);
  clock.now += 595000;
  assert.deepEqual(await standing(), ["completed", "expired"]);
  assert.equal((await client.getReceiveStatus(requests[1])).phase, "waiting");
  // Room that comes later pays none that is over.
  await client.send(await client.prepareSend({ request: "demo" }));
  assert.deepEqual(await standing(), ["completed", "expired"]);
  assert.deepEqual(await balanceOf(client), [total + room - 2533n, 2533n]);
});

test("a preview that holds bitcoin asks for bitcoin by an invoice alone", async () => {
  const { client } = preview({ unit: null });
  const request = await client.receive(await client.quoteReceive({ amountSats: 5000 }));
  assert.deepEqual(["address" in request, "unit" in request, request.bitcoinTracking, request.amountSats], [false, false, "lightning-only", 5000]);
  const review = await client.prepareSend({ request: "demo" });
  assert.deepEqual([review.unit, review.totalUnits, (await client.send(review)).status], [undefined, undefined, "completed"]);
  // One that knows no assets does as it always did.
  const plain = new DemoWalletClient();
  assert.equal((await plain.receive(await plain.quoteReceive({ amountSats: 5000 }))).address, "Preview only, no Bitcoin address");
  assert.equal((await plain.prepareSend({ request: ADDRESS, amountSats: 5000 })).route, "bitcoin");
});

test("the preview says no where a real wallet does, in the same words", async () => {
  const wallet = payingWallet();
  const { module } = wallet;
  const [fixed, open, much, part] = [{}, { sats: null }, { sats: 900000 }, { msat: 10000500n }].map((invoiced) => module.invoice(invoiced).bolt11);
  const link = (amount, lightning) => `bitcoin:${ADDRESS}?amount=${amount}&lightning=${lightning}`;
  const outcome = async (call) => {
    try {
      const { unit } = await call();
      return unit ? "in units" : "in bitcoin";
    } catch ({ name, code, message }) {
      return `${name} ${code}: ${message}`;
    }
  };
  let client;
  const seen = new Set();
  const same = async (run, name) => {
    const [real, shown] = [await outcome(() => run(wallet.client)), await outcome(() => run(client))];
    assert.equal(shown, real, `${name} while it holds ${module.unit.name ?? "bitcoin"}`);
    seen.add(real);
  };
  for (const unit of [module.unit, "bitcoin"]) {
    module.unit = unit;
    ({ client } = preview({ unit: unit === "bitcoin" ? null : dollar.assetId }));
    for (const input of [
      { request: fixed }, { request: open }, { request: open, amountUnits: "2500" }, { request: open, amountSats: 5000 },
      { request: open, amountSats: 5000, amountUnits: "2500" }, { request: fixed, amountUnits: "6000" }, { request: fixed, amountSats: 9999 },
      { request: fixed, amountSats: 10000 }, { request: fixed, max: true }, { request: link("0.0001", fixed) },
      { request: part }, { request: link("0.0001", part) },
      ...["0", "1.5", 2500, "-1", "18446744073709551616"].map((amountUnits) => ({ request: open, amountUnits })),
      { request: open, amountSats: "many" }, { request: ADDRESS }, { request: ADDRESS, amountSats: 5000 }, { request: "alex@example.com" },
      { request: `lno1${"q".repeat(80)}`, amountUnits: "2500" },
      ...(unit === "bitcoin" ? [] : [{ request: link("0.0001", open), amountUnits: "2500" }, { request: open, max: true }, { request: much }]),
    ]) await same((one) => one.prepareSend(input), JSON.stringify(input));
    for (const input of [
      ...(unit === "bitcoin" ? [] : [{}]), { amountSats: 5000 }, { amountUnits: "1250" }, { amountSats: 5000, amountUnits: "1250" },
      { amountUnits: "0" }, { amountUnits: "1.5" }, { amountUnits: "18446744073709551615" }, { amountUnits: "1250", mode: "offline" },
      { amountSats: 5000, mode: "offline" }, { amountSats: 5000, mode: "later" }, { amountSats: 5000000 },
    ]) await same((one) => one.quoteReceive(input), JSON.stringify(input));
    await same((one) => one.prepareDrain({ address: ADDRESS }), "a drain");
  }
  assert.equal(seen.size > 15, true, [...seen].join("\n"));
});

test("a review, a request and what comes of them have the same fields in the preview", async () => {
  const wallet = payingWallet();
  const { client, clock } = preview();
  const { bolt11 } = wallet.module.invoice();
  const fields = async (one, passes) => {
    const review = await one.prepareSend({ request: bolt11 });
    const sent = await one.send(review);
    const quote = await one.quoteReceive({ amountUnits: "1250" });
    const request = await one.receive(quote);
    const waiting = await one.getReceiveStatus(request);
    passes(request);
    const paid = await one.getReceiveStatus(request);
    const rows = (await one.snapshot()).activity.filter(({ paymentHash }) => [request.paymentHash, review.paymentHash].includes(paymentHash));
    assert.equal(rows.length, 2);
    return [review, sent, quote, request, waiting, paid, ...rows.map(({ asset }) => asset)].map((value) => Object.keys(value).sort());
  };
  const shown = await fields(client, () => { clock.now += 5000; });
  assert.deepEqual(shown, await fields(wallet.client, ({ paymentHash }) => wallet.module.pay(paymentHash)));
});

test("while the preview switches, nothing is paid or asked for, and its requests wait", async () => {
  const { client, clock } = preview();
  const review = await client.prepareSend({ request: "demo" });
  const quote = await client.quoteReceive({ amountUnits: "1500" });
  const request = await client.receive(await client.quoteReceive({ amountUnits: "600" }));
  await client.convert(await client.quoteConversion({ to: null }));
  const running = { code: "SWITCH_IN_PROGRESS", message: assetMessage("SWITCH_IN_PROGRESS") };
  for (const call of [
    () => client.prepareSend({ request: "demo" }), () => client.quoteReceive({ amountUnits: "1500" }),
    () => client.prepareDrain({ address: ADDRESS }),
  ]) await assert.rejects(call(), running);
  await assert.rejects(client.send(review), REVIEW_AGAIN);
  await assert.rejects(client.receive(quote), { code: "INVALID_REVIEW" });
  clock.now += 20000;
  assert.equal((await client.snapshot()).unit, null);
  assert.equal((await client.getReceiveStatus(request)).phase, "waiting");
  clock.now += 600000;
  const { activity, unit } = await client.snapshot();
  assert.equal(unit, null);
  assert.equal(activity.find(({ paymentHash }) => paymentHash === request.paymentHash).status, "expired");
});
