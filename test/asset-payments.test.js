import assert from "node:assert/strict";
import { assetMessage, buildBip21 } from "../src/index.js";
import { NOW, SWITCH, appStore, asUnit, both, dollar, gold, lost, quoted, refusal, settle, state } from "./asset-fixture.js";
import { ADDRESS, FOREIGN, PREIMAGE, payingWallet, said } from "./asset-module.js";

// A wallet that holds an asset pays and is paid in its units. Paying is a money
// call: reviewed, made once, and found again by the payment hash of its invoice
// when the answer is lost.
const MAX = "18446744073709551615";
const RECORD = "/api/wallets/wallet-1";
const STATE = "/x/assets/state";
const PRICE = "/x/assets/send/quote";
const SEND = "/x/assets/send";
const OFFER = "/x/assets/receive/quote";
const RECEIVE = "/x/assets/receive";
const MINUTE = 60000;
const IN_ITS_UNITS = "This wallet holds an asset. Enter the amount in its units.";
const SUBMITTED = { code: "ALREADY_SUBMITTED", message: "This payment was already submitted. Check Activity before sending again." };
const REVIEW_AGAIN = { code: "INVALID_REVIEW", message: "Review this payment again before sending." };
/** Nothing of another node's words, and no proof of a payment, reaches an app. */
const silent = (value) => {
  for (const secret of [FOREIGN, PREIMAGE]) assert.equal(JSON.stringify(value).includes(secret), false);
};
const posts = ({ asked }, path) => asked(path).filter(({ method }) => method === "POST");
const only = async (client) => {
  const { activity } = await client.snapshot();
  assert.equal(activity.length, 1, JSON.stringify(activity));
  return activity[0];
};
/** A wallet with the review of one invoice. */
const reviewed = async (options, invoiced) => {
  const wallet = payingWallet(options);
  const invoice = wallet.module.invoice(invoiced);
  const review = await wallet.client.prepareSend({ request: invoice.bolt11 });
  return { ...wallet, invoice, review, id: `payment:${invoice.paymentHash}` };
};

// The review.

both("an invoice is reviewed in the units of the asset the wallet holds", async (options) => {
  const { client, module, calls } = payingWallet(options);
  const invoice = module.invoice();
  const review = await client.prepareSend({ request: ` lightning:${invoice.bolt11} ` });
  assert.deepEqual(review, {
    id: [...module.quotes.keys()][0], destination: invoice.bolt11, description: "Coffee",
    // What the invoice asks for in bitcoin. The wallet pays the units.
    amountSats: 10000, feeSats: 0, feeLabel: "Maximum fee", totalSats: 10000,
    unit: asUnit(dollar), units: "6000", feeUnits: "31", totalUnits: "6031", carrierSats: 354,
    route: "lightning", paymentHash: invoice.paymentHash, expiresAt: NOW + MINUTE, warnings: [],
  });
  assert.deepEqual(calls.map(({ method, path, body }) => [method, path, body]), [
    ["GET", RECORD, undefined],
    ["GET", STATE, undefined],
    ["POST", "/invoice/decode", { bolt11: invoice.bolt11 }],
    ["POST", PRICE, { request: invoice.bolt11 }],
    // The engine knows what was paid in bitcoin before.
    ["GET", "/payment", undefined],
  ]);
});

both("a request that carries an invoice is paid by that invoice, whichever unit the wallet holds", async (options) => {
  for (const unit of [dollar, "bitcoin"]) {
    const { client, module, asked, calls } = payingWallet(options);
    module.unit = unit;
    const { bolt11 } = module.invoice({ description: "" });
    const link = buildBip21({ address: ADDRESS, amountSats: 10000, message: "Lunch", lightning: bolt11 });
    for (const request of [link, `bitcoin:?lightning=${bolt11}&message=Lunch`, `lightning:${bolt11.toUpperCase()}`]) {
      const { destination, route, description, units } = await client.prepareSend({ request });
      assert.deepEqual([destination, route, units], [bolt11, "lightning", unit === dollar ? "6000" : undefined], request);
      if (request === link) assert.equal(description, "Lunch");
    }
    const priced = asked(unit === dollar ? PRICE : "/payment/estimate").map(({ body }) => body);
    assert.deepEqual(priced, new Array(3).fill(unit === dollar ? { request: bolt11 } : { bolt11 }));
    assert.equal(calls.some(({ path }) => /utxos|splice|address/.test(path)), false);
  }
});

both("an invoice in another wallet's units asks for a part of a sat, and is paid in units like any other", async (options) => {
  const wallet = payingWallet(options);
  const { client, module, asked } = wallet;
  const { bolt11, paymentHash } = module.invoice({ msat: 10000500n });
  let review;
  for (const request of [`lightning:${bolt11}`, `bitcoin:?lightning=${bolt11}`, bolt11]) {
    review = await client.prepareSend({ request });
    assert.deepEqual([review.amountSats, review.units, review.totalUnits, review.paymentHash], [10001, "6001", "6032", paymentHash]);
  }
  assert.deepEqual(asked(PRICE).map(({ body }) => body), new Array(3).fill({ request: bolt11 }));
  assert.deepEqual([(await client.send(review)).amountSats, (await only(client)).amountSats], [10001, 10001]);
});

both("an invoice without an amount takes units, and its review shows what the wallet answers", async (options) => {
  const wallet = payingWallet(options);
  const { client, module, asked, routes } = wallet;
  const open = module.invoice({ sats: null }).bolt11;
  const review = await client.prepareSend({ request: open, amountUnits: "2500" });
  assert.deepEqual([review.units, review.feeUnits, review.totalUnits, review.amountSats, review.totalSats], ["2500", "13", "2513", 4166, 4166]);
  assert.deepEqual(asked(PRICE)[0].body, { request: open, amountUnits: "2500" });
  // Turned into sats and back it can come out a little beside what was typed.
  const answer = routes[PRICE];
  routes[PRICE] = async (body) => ({ ...await answer(body), amountUnits: "2501", totalUnits: "2514" });
  assert.equal((await client.prepareSend({ request: open, amountUnits: "2500" })).units, "2501");
});

both("an amount in the wrong unit, or beside one the invoice names, is refused before a price is asked for", async (options) => {
  const { client, module, asked } = payingWallet(options);
  const fixed = module.invoice().bolt11;
  const open = module.invoice({ sats: null }).bolt11;
  for (const [input, code, message] of [
    [{ request: open }, "AMOUNT_REQUIRED", assetMessage("AMOUNT_REQUIRED")],
    [{ request: open, amountUnits: "" }, "AMOUNT_REQUIRED"],
    [{ request: open, max: true }, "AMOUNT_REQUIRED", "Enter an amount. This wallet cannot send everything while it holds an asset."],
    [{ request: open, amountSats: 5000 }, "INVALID_AMOUNT", IN_ITS_UNITS],
    [{ request: open, amountSats: 5000, amountUnits: "2500" }, "INVALID_AMOUNT", IN_ITS_UNITS],
    ...["0", "01", "1.5", "-1", "1e3", " 5", 2500, 2500n, MAX.replace("5", "6"), {}].map((amountUnits) =>
      [{ request: open, amountUnits }, "INVALID_AMOUNT"]),
    [{ request: fixed, amountUnits: "6000" }, "AMOUNT_CONFLICT", "This payment request fixes its amount. Send that amount instead."],
    [{ request: fixed, amountSats: 9999 }, "AMOUNT_CONFLICT"],
    [{ request: fixed, max: true }, "MAX_FIXED_AMOUNT"],
    // Only bitcoin can pay exactly what stands beside the invoice.
    [{ request: `bitcoin:${ADDRESS}?amount=0.0001&lightning=${open}`, amountUnits: "2500" }, "PAYMENT_UNSUPPORTED",
      "This request names its amount beside its invoice, and this wallet cannot pay that. Ask for an invoice with the amount in it."],
  ]) await assert.rejects(client.prepareSend(input), { name: "WalletError", code, ...(message ? { message } : {}) }, JSON.stringify(input, String));
  await assert.rejects(client.quoteMax({ request: open }), { code: "AMOUNT_REQUIRED" });
  assert.equal(asked(PRICE).length, 0);
  // The same amount named twice is no conflict.
  assert.equal((await client.prepareSend({ request: fixed, amountSats: "10000" })).units, "6000");
});

both("units are for a wallet that holds them", async (options) => {
  const holding = payingWallet(options);
  holding.module.unit = "bitcoin";
  const request = holding.module.invoice({ sats: null }).bolt11;
  const inSats = { code: "INVALID_AMOUNT", message: "This wallet holds bitcoin now. Enter the amount in sats." };
  await assert.rejects(holding.client.prepareSend({ request, amountUnits: "2500" }), inSats);
  await assert.rejects(holding.client.quoteReceive({ amountUnits: "2500" }), inSats);
  const without = payingWallet({ ...options, assets: undefined });
  const unavailable = { code: "ASSETS_UNAVAILABLE", message: assetMessage("ASSETS_UNAVAILABLE") };
  await assert.rejects(without.client.prepareSend({ request, amountUnits: "2500" }), unavailable);
  await assert.rejects(without.client.quoteReceive({ amountUnits: "2500" }), unavailable);
  assert.deepEqual(without.calls.map(({ path }) => path), [RECORD, RECORD]);
});

both("an invoice of the wallet's own is refused for what it is", async (options) => {
  const { client, module } = payingWallet(options);
  const { bolt11 } = await client.receive(await client.quoteReceive({ amountUnits: "1250" }));
  await assert.rejects(client.prepareSend({ request: bolt11 }), { code: "OWN_INVOICE", message: /made in this wallet/ });
  assert.deepEqual(module.paid, []);
});

both("a review ends with its price", async (options) => {
  const { client, module, routes, clock } = payingWallet(options);
  // The module's price ends with the invoice too.
  assert.equal((await client.prepareSend({ request: module.invoice({ expiry: 30 }).bolt11 })).expiresAt, NOW + 30000);
  for (const holds of [20000, 5 * MINUTE]) {
    module.holds = holds;
    assert.equal((await client.prepareSend({ request: module.invoice().bolt11 })).expiresAt, NOW + holds);
  }
  const answer = routes[PRICE];
  routes[PRICE] = async (body) => ({ ...await answer(body), expiresAt: clock.now });
  await assert.rejects(client.prepareSend({ request: module.invoice().bolt11 }), { code: "QUOTE_EXPIRED", message: assetMessage("QUOTE_EXPIRED") });
  routes[PRICE] = answer;
  const old = module.invoice({ expiry: 10 }).bolt11;
  clock.now += 10000;
  await assert.rejects(client.prepareSend({ request: old }), { code: "INVOICE_EXPIRED", message: assetMessage("INVOICE_EXPIRED") });
});

both("a price that leaves out a figure, does not add up or is for another invoice is no review", async (options) => {
  const { client, module, routes } = payingWallet(options);
  const answer = routes[PRICE];
  const { bolt11: request } = module.invoice();
  for (const over of [
    { quoteId: undefined }, { quoteId: "short" }, { quoteId: "a b c d e" }, { paymentHash: "cc".repeat(32) }, { paymentHash: undefined },
    { amountUnits: undefined }, { amountUnits: 6000 }, { amountUnits: "0", totalUnits: "31" }, { feeUnits: undefined }, { feeUnits: 31 },
    { totalUnits: undefined }, { totalUnits: "6030" }, { totalUnits: "6032" }, { carrierSats: undefined }, { carrierSats: "354" },
    { carrierSats: -1 }, { expiresAt: undefined }, { expiresAt: "soon" }, { sats: undefined }, { sats: 9999 }, { sats: 10001 },
    { assetId: gold.assetId }, { assetId: undefined },
  ]) {
    routes[PRICE] = async (body) => ({ ...await answer(body), ...over });
    await assert.rejects(client.prepareSend({ request }),
      { code: "INVALID_RESPONSE", message: assetMessage("INVALID_RESPONSE") }, JSON.stringify(over));
  }
  for (const none of [null, "x", []]) {
    routes[PRICE] = () => none;
    await assert.rejects(client.prepareSend({ request }), { code: "INVALID_RESPONSE" });
  }
  // Two sums that a number cannot tell apart.
  const exact = { amountUnits: "18446744073709551000", feeUnits: "600", totalUnits: "18446744073709551600" };
  routes[PRICE] = async (body) => ({ ...await answer(body), ...exact });
  const review = await client.prepareSend({ request });
  assert.deepEqual([review.units, review.feeUnits, review.totalUnits], Object.values(exact));
  routes[PRICE] = async (body) => ({ ...await answer(body), ...exact, totalUnits: "18446744073709551601" });
  await assert.rejects(client.prepareSend({ request }), { code: "INVALID_RESPONSE" });
});

both("a price is asked of the primary, so it has more time than other reads", async (options, t) => {
  if (options.transport === "embedded") return;
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { client, module, review } = await reviewed(options);
  const quote = await client.quoteReceive({ amountUnits: "600" });
  const signals = {};
  const { _fetch: fetch } = client;
  client._fetch = (url, init) => {
    const [, path] = url.match(/\/api(\/x\/assets[^?]*)/) ?? [];
    if (path && init.method === "POST") signals[path] = init.signal;
    return fetch(url, init);
  };
  const hang = () => new Promise(() => {});
  module.faults = { price: [hang], offer: [hang], ask: [hang], start: [hang] };
  for (const call of [
    client.prepareSend({ request: module.invoice().bolt11 }), client.quoteReceive({ amountUnits: "600" }), client.receive(quote), client.send(review),
  ]) call.catch(() => {});
  await settle();
  t.mock.timers.tick(24999);
  // A start is never given up: it may be paying.
  assert.deepEqual([PRICE, OFFER, RECEIVE, SEND].map((path) => signals[path]?.aborted), [false, false, false, undefined]);
  assert.equal(SEND in signals, true);
  t.mock.timers.tick(1);
  assert.deepEqual([PRICE, OFFER, RECEIVE].map((path) => signals[path].aborted), [true, true, true]);
});

// The payment.

both("a payment is started once, at the price that was reviewed and for no more units", async (options) => {
  const store = appStore();
  const wallet = await reviewed({ ...options, store });
  const { client, module, review, invoice, id } = wallet;
  const result = await client.send(review);
  assert.deepEqual(result, {
    id: review.id, status: "completed", amountSats: 10000, feeSats: 0, feeKnown: false, feeEstimated: false,
    paymentHash: invoice.paymentHash, asset: { unit: asUnit(dollar), units: "6000", feeUnits: "31" }, message: "Payment sent.",
  });
  const [start] = posts(wallet, SEND);
  assert.deepEqual(start.body, { quoteId: review.id, maxUnits: review.totalUnits });
  // Not every transport carries a header, so the quote in the body is the key too.
  if (options.transport === "host") assert.equal(start.headers["X-Idempotency-Key"], review.id);
  assert.equal(posts(wallet, SEND).length, 1);
  // It is in the wallet's history at once, and stays the one row it is.
  const row = {
    id, kind: "sent", title: "Payment sent", description: "Coffee", amountSats: 10000, feeSats: 0, feeKnown: false, feeEstimated: false,
    status: "completed", timestamp: NOW, reference: invoice.paymentHash, paymentHash: invoice.paymentHash,
    asset: { unit: asUnit(dollar), units: "6000", feeUnits: "31" },
  };
  assert.deepEqual(store.rows(), [row]);
  assert.deepEqual(await only(client), row);
  module.rows = [];
  module.payments.clear();
  assert.deepEqual(await only(client), row);
  silent([result, await client.snapshot(), store.rows()]);
});

both("a payment says how it stands", async (options) => {
  for (const [phase, status, message] of [
    ["paid", "completed", "Payment sent."],
    ["sending", "pending", "Payment submitted. Follow its progress in Activity."],
    ["failed", "failed", "The payment did not go through. Nothing was sent."],
    ["uncertain", "uncertain", "The payment result is unknown. Check Activity before sending again."],
    ["a new phase", "uncertain"],
  ]) {
    const { client, module, review } = await reviewed(options);
    module.ends = phase;
    const result = await client.send(review);
    assert.equal(result.status, status, phase);
    if (message) assert.equal(result.message, message);
    const row = await only(client);
    assert.deepEqual([row.status, row.asset.units, row.asset.feeUnits], [status, "6000", "31"], phase);
  }
});

both("a payment that is still on its way ends when the wallet says so, and never goes back", async (options) => {
  for (const [phase, status] of [["paid", "completed"], ["failed", "failed"], ["uncertain", "uncertain"]]) {
    const store = appStore();
    const { client, module, review, routes } = await reviewed({ ...options, store });
    module.ends = "sending";
    assert.equal((await client.send(review)).status, "pending");
    assert.equal((await only(client)).status, "pending");
    module.settle(module.rows[0], phase);
    assert.equal((await only(client)).status, status);
    if (phase === "uncertain") continue;
    // Reads of before, and none at all, change nothing of it.
    const [ended] = module.rows.splice(0);
    module.payments.clear();
    assert.equal((await only(client)).status, status);
    module.rows = [{ ...ended, phase: "sending" }];
    module.faults.look = ["unanswered"];
    assert.equal((await only(client)).status, status);
    routes["/x/assets/history"] = lost();
    assert.equal((await only(client)).status, status);
    assert.equal((await client.send(review)).status, status);
  }
});

both("a payment that would take more units is refused, and nothing leaves", async (options) => {
  const wallet = await reviewed(options);
  const { client, module, review, invoice } = wallet;
  module.price = { units: 31n, sats: 50n };
  await assert.rejects(client.send(review), { name: "WalletError", code: "QUOTE_CHANGED", message: assetMessage("QUOTE_CHANGED") });
  assert.deepEqual([module.units, module.paid], [120000n, []]);
  assert.deepEqual((await client.snapshot()).activity, []);
  await assert.rejects(client.send(review), REVIEW_AGAIN);
  assert.equal(posts(wallet, SEND).length, 1);
  const again = await client.prepareSend({ request: invoice.bolt11 });
  assert.equal(again.totalUnits, "6232");
  assert.equal((await client.send(again)).status, "completed");
  assert.equal(module.units, 120000n - 6232n);
});

both("a payment says what it took, which can be less than its review allowed", async (options) => {
  for (const [said, asset] of [
    [{ feeUnits: "10", totalUnits: "6010" }, { units: "6000", feeUnits: "10" }],
    [{ feeUnits: "0", totalUnits: "6000" }, { units: "6000", feeUnits: "0" }],
    // Where that does not read, the review says it.
    [{ feeUnits: undefined }, { units: "6000", feeUnits: "31" }],
    [{ amountUnits: 6000 }, { units: "6000", feeUnits: "31" }],
  ]) {
    const { client, routes, review } = await reviewed(options);
    const start = routes[SEND];
    routes[SEND] = async (body, query) => ({ ...await start(body, query), ...said });
    assert.deepEqual((await client.send(review)).asset, { unit: asUnit(dollar), ...asset }, JSON.stringify(said));
  }
});

both("the same review pays once: twice at once, again later, and after a restart", async (options) => {
  const wallet = await reviewed(options);
  const { client, module, review } = wallet;
  module.ends = "sending";
  const [first, second] = await Promise.all([client.send(review), client.send(review)]);
  assert.equal(first.status, "pending");
  assert.deepEqual(second, first);
  assert.deepEqual(await client.send(review), first);
  module.settle(module.rows[0], "paid");
  assert.equal((await client.send(review)).status, "completed");
  assert.equal(posts(wallet, SEND).length, 1);
  // Nobody holds the review any more, and the module still knows its payment.
  const relaunched = payingWallet({ ...options, module });
  const answered = await relaunched.client.send(review);
  assert.deepEqual([answered.status, answered.id, answered.asset], ["completed", review.id, { unit: asUnit(dollar), units: "6000", feeUnits: "31" }]);
  assert.equal(posts(relaunched, SEND).length, 0);
  assert.equal(module.paid.length, 1);
});

both("a review from before a restart that was never sent pays nothing", async (options) => {
  const { module, review } = await reviewed(options);
  const wallet = payingWallet({ ...options, module });
  await assert.rejects(wallet.client.send(review), REVIEW_AGAIN);
  module.faults.look = ["unanswered"];
  // Nobody says whether it was.
  const unknown = await wallet.client.send(review);
  assert.equal(unknown.status, "uncertain");
  // Another device paid the invoice meanwhile.
  const other = payingWallet({ ...options, module });
  await other.client.send(await other.client.prepareSend({ request: review.destination }));
  const third = payingWallet({ ...options, module });
  await assert.rejects(third.client.send(review), { code: "ALREADY_PAID", message: "This invoice is paid already. Nothing was sent now." });
  assert.equal(posts(wallet, SEND).length + posts(third, SEND).length, 0);
  assert.equal(module.paid.length, 1);
});

both("a review that was sent before a restart is no error while nobody can say how it stands", async (options) => {
  const { client, module, review } = await reviewed(options);
  module.ends = "sending";
  await client.send(review);
  const { client: restarted, routes, record } = payingWallet({ ...options, module });
  const daemon = (code, status) => refusal(code, { module: false, status });
  for (const [read, look] of [[lost()], [daemon("BUSY", 503)], [daemon("UNAUTHORIZED", 401)], [record, "unsent"], [lost(), "unsent"]]) {
    routes[RECORD] = read;
    module.faults.look = [look];
    const { status, message } = await restarted.send(review);
    assert.deepEqual([status, message], ["uncertain", "The payment result is unknown. Check Activity before sending again."]);
  }
  module.faults.look = [];
  routes[RECORD] = record;
  assert.equal((await restarted.send(review)).status, "pending");
  // A record that is read says whether there is anybody to ask.
  for (const [answer, code] of [
    [{ ...record, assets: false }, "ASSETS_UNAVAILABLE"], [{ ...record, lfbw: undefined }, "NOT_LFBW"], [daemon("NOT_FOUND", 404), "NOT_FOUND"],
  ]) {
    const other = payingWallet({ ...options, module });
    other.routes[RECORD] = answer;
    await assert.rejects(other.client.send(review), { code });
  }
  assert.equal(module.paid.length, 1);
});

both("a payment whose answer is lost is looked up by its invoice", async (options) => {
  const wallet = await reviewed(options);
  const { client, module, asked, review, invoice } = wallet;
  module.faults.start = ["unanswered"];
  assert.equal((await client.send(review)).status, "completed");
  assert.deepEqual(asked(SEND).map(({ method, query }) => [method, query]), [["POST", {}], ["GET", { paymentHash: invoice.paymentHash }]]);
  assert.equal(module.paid.length, 1);
});

both("a payment is uncertain until the wallet tells, and is found by the next refresh", async (options) => {
  for (const fault of ["unanswered", "late"]) {
    const wallet = await reviewed(options);
    const { client, module, routes, review, invoice } = wallet;
    module.faults = { start: [fault], look: ["unanswered"] };
    const result = await client.send(review);
    assert.equal(result.status, "uncertain", fault);
    assert.deepEqual(result.asset, { unit: asUnit(dollar), units: "6000", feeUnits: "31" });
    assert.match(result.message, /unknown/);
    const history = routes["/x/assets/history"];
    routes["/x/assets/history"] = lost();
    module.faults.look = ["unanswered"];
    const row = await only(client);
    // The engine's own list can tell before the module does, though not that it was this try.
    assert.deepEqual([row.status, row.description, row.asset.units, row.amountSats],
      [...(fault === "late" ? ["uncertain", "Coffee", "6000"] : ["completed", "Coffee", null]), 10000]);
    // While it is open the invoice is not paid another way.
    await assert.rejects(client.prepareSend({ request: invoice.bolt11 }), SUBMITTED);
    routes["/x/assets/history"] = history;
    module.arrive();
    const { status, asset } = await only(client);
    assert.deepEqual([status, asset.units], ["completed", "6000"]);
    assert.equal(module.paid.length, 1);
    assert.equal(posts(wallet, SEND).length, 1);
  }
});

both("a payment that never reached the wallet can begin until its price has run out, and has then not been made", async (options) => {
  const store = appStore();
  const wallet = await reviewed({ ...options, store });
  const { client, module, clock, review, invoice } = wallet;
  module.faults.start = ["unsent"];
  assert.equal((await client.send(review)).status, "uncertain");
  for (const ms of [0, MINUTE, MINUTE - 1]) {
    clock.now += ms;
    assert.equal((await only(client)).status, "uncertain");
    assert.equal((await client.send(review)).status, "uncertain");
    await assert.rejects(client.prepareSend({ request: invoice.bolt11 }), SUBMITTED);
  }
  clock.now += 1;
  // Only the module can say so.
  module.down = "ASSETS_STARTING";
  assert.equal((await only(client)).status, "uncertain");
  module.down = null;
  const row = await only(client);
  assert.deepEqual([row.status, row.asset.units], ["failed", "6000"]);
  const { status, message } = await client.send(review);
  assert.deepEqual([status, message], ["failed", "The payment did not go through. Nothing was sent."]);
  assert.deepEqual(store.rows(), []);
  // And the invoice can be paid after all.
  const again = await client.prepareSend({ request: invoice.bolt11 });
  assert.equal((await client.send(again)).status, "completed");
  assert.equal((await only(client)).status, "completed");
  assert.equal(module.paid.length, 1);
});

both("a payment is not called failed while its request can still arrive, however long its price holds", async (options) => {
  const wallet = payingWallet(options);
  const { client, module, clock } = wallet;
  module.holds = 10 * MINUTE;
  const review = await client.prepareSend({ request: module.invoice().bolt11 });
  module.faults.start = ["late"];
  assert.equal((await client.send(review)).status, "uncertain");
  clock.now += 10 * MINUTE - 1;
  assert.equal((await only(client)).status, "uncertain");
  module.arrive();
  assert.equal((await only(client)).status, "completed");
  assert.equal((await client.send(review)).status, "completed");
  assert.equal(module.paid.length, 1);
});

both("a payment the wallet has told of is never called failed because the wallet forgets it", async (options) => {
  const { client, module, clock, review } = await reviewed(options);
  module.ends = "sending";
  await client.send(review);
  module.rows = [];
  module.payments.clear();
  clock.now += 60 * MINUTE;
  assert.equal((await only(client)).status, "pending");
  assert.equal((await client.send(review)).status, "pending");
});

both("a refusal is thrown in plain words, and says that nothing was paid", async (options) => {
  for (const [code, status] of [
    ["INVALID_PARAMS", 400], ["NOT_FOUND", 404], ["QUOTE_EXPIRED", 410], ["QUOTE_CHANGED", 409], ["PEER_UNREACHABLE", 502],
    ["PEER_GAVE_NO_PRICE", 502], ["INSUFFICIENT_OUTBOUND", 409], ["CHANNEL_BITCOIN_SHORT", 409], ["CHANNEL_SETTLING", 409],
    ["CHANNEL_PAYMENTS_FULL", 409], ["SPENDING_LIMIT", 409], ["PAYMENT_NOT_ADMITTED", 409], ["OUTCOMES_UNDELIVERED", 409],
    ["PAYMENT_NOT_SENT", 502], ["NO_ROUTE", 409], ["OWN_INVOICE", 409], ["SWITCH_IN_PROGRESS", 409], ["SERVICE_DRAINING", 409], ["SOMETHING_NEW", 409],
  ]) {
    const wallet = await reviewed(options);
    const { client, module, review, invoice, routes } = wallet;
    const start = routes[SEND];
    routes[SEND] = (body, query) => (body ? said(code, status) : start(body, query));
    await assert.rejects(client.send(review), (error) => {
      assert.deepEqual([error.name, error.code, error.message], ["WalletError", code, assetMessage(code)]);
      return true;
    });
    assert.deepEqual((await client.snapshot()).activity, []);
    // Its answer lost, the same refusal says no more than that nothing is known yet.
    routes[SEND] = (body, query) => (body ? lost() : start(body, query));
    const second = await client.prepareSend({ request: invoice.bolt11 });
    assert.equal((await client.send(second)).status, "uncertain");
    assert.deepEqual(module.paid, []);
  }
});

both("a refusal does not outweigh a payment the same review has made", async (options) => {
  const { client, module, routes, review } = await reviewed(options);
  const start = routes[SEND];
  // The start arrived, and what answered was a repeat of it that came first to a wallet that was stopping.
  routes[SEND] = async (body, query) => {
    const answer = await start(body, query);
    return body ? said("ASSETS_STARTING", 503) : answer;
  };
  assert.equal((await client.send(review)).status, "completed");
  assert.equal(module.paid.length, 1);
});

both("a refusal stands by itself: nothing left, also when nobody can look", async (options) => {
  const { client, module, routes, review, invoice } = await reviewed(options);
  const start = routes[SEND];
  routes[SEND] = (body, query) => (body ? said("PAYMENT_NOT_ADMITTED") : start(body, query));
  module.faults.look = ["unanswered"];
  await assert.rejects(client.send(review), { code: "PAYMENT_NOT_ADMITTED", message: assetMessage("PAYMENT_NOT_ADMITTED") });
  assert.deepEqual((await client.snapshot()).activity, []);
  await client.prepareSend({ request: invoice.bolt11 });
});

both("a request that did not get past the daemon is refused without a word of the module", async (options) => {
  const wallet = await reviewed(options);
  const { client, asked, review, routes } = wallet;
  const { refused } = said("UNAUTHORIZED", 401);
  routes[SEND] = { refused: { ...refused, module: false } };
  await assert.rejects(client.send(review), { code: "UNAUTHORIZED" });
  assert.deepEqual(asked(SEND).map(({ method }) => method), ["POST", "GET"]);
  assert.deepEqual((await client.snapshot()).activity, []);
});

both("an invoice that is paid or on its way says which, and none of it invites a second payment", async (options) => {
  const { client, routes, review, invoice } = await reviewed(options);
  const words = new Set();
  for (const phase of ["paid", "sending", "uncertain", undefined]) {
    const refused = said("ALREADY_PAID", 409, phase && { phase });
    routes[PRICE] = refused;
    const message = await client.prepareSend({ request: invoice.bolt11 }).then(assert.fail, (error) => {
      assert.equal(error.code, "ALREADY_PAID");
      return error.message;
    });
    assert.match(message, /^[A-Z][^\u{2014}]*\.$/u);
    assert.doesNotMatch(message, /[Tt]ry again|[Rr]eview|[Aa]sk for/);
    words.add(message);
  }
  assert.equal(words.size, 4);
  assert.equal(words.has(assetMessage("ALREADY_PAID")), true);
  // The start says the same.
  routes[SEND] = (body) => (body ? said("ALREADY_PAID", 409, { phase: "paid" }) : said("NOT_FOUND", 404));
  await assert.rejects(client.send(review), { code: "ALREADY_PAID", message: [...words][0] });
});

both("a try that failed before says nothing of this one", async (options) => {
  const wallet = await reviewed(options);
  const { client, module, clock, invoice, review } = wallet;
  module.ends = "failed";
  assert.equal((await client.send(review)).status, "failed");
  assert.equal((await only(client)).status, "failed");
  clock.now += 1000;
  const second = await client.prepareSend({ request: invoice.bolt11 });
  module.ends = "paid";
  module.faults.start = ["late"];
  // The wallet still has the first try alone, under the same invoice.
  assert.equal((await client.send(second)).status, "uncertain");
  assert.equal((await only(client)).status, "uncertain");
  module.arrive();
  assert.equal((await only(client)).status, "completed");
  assert.equal(module.paid.length, 1);
  // One that never comes is over with its price.
  const third = await reviewed(options);
  third.module.ends = "failed";
  await third.client.send(third.review);
  const fourth = await third.client.prepareSend({ request: third.invoice.bolt11 });
  third.module.faults.start = ["unsent"];
  assert.equal((await third.client.send(fourth)).status, "uncertain");
  third.clock.now += 2 * MINUTE;
  assert.equal((await only(third.client)).status, "failed");
});

/** A fault that lets the act happen, and its answer come back only when it is let go. */
const held = () => {
  const hold = { fault: (run) => new Promise((resolve) => { const answer = structuredClone(run()); hold.go = () => resolve(answer); }) };
  return hold;
};
both("an answer from before a payment began says nothing of it", async (options) => {
  const { client, module, invoice, review } = await reviewed(options);
  module.ends = "failed";
  await client.send(review);
  const second = await client.prepareSend({ request: invoice.bolt11 });
  module.ends = "sending";
  let begin;
  const look = held();
  module.faults = { start: [(run) => new Promise((resolve) => { begin = () => resolve(run()); })], look: [look.fault] };
  const sending = client.send(second);
  await settle();
  // Both the history and the look have the first try alone.
  const refresh = client.snapshot();
  await settle();
  begin();
  assert.equal((await sending).status, "pending");
  look.go();
  assert.deepEqual((await refresh).activity.map(({ status }) => status), ["pending"]);
  assert.equal((await only(client)).status, "pending");
  module.settle(module.rows[0], "paid");
  assert.equal((await only(client)).status, "completed");
});

both("an answer that was long on its way back does not end a payment that has begun since", async (options) => {
  const { client, module, clock, review } = await reviewed(options);
  const look = held();
  module.faults = { start: ["late"], look: ["unanswered", look.fault] };
  assert.equal((await client.send(review)).status, "uncertain");
  // The wallet knows of no payment when it is asked, and the app sleeps before it hears so.
  const refresh = client.snapshot();
  await settle();
  module.arrive();
  clock.now += 10 * MINUTE;
  look.go();
  assert.deepEqual((await refresh).activity.map(({ status }) => status), ["uncertain"]);
  assert.equal((await only(client)).status, "completed");
  assert.equal(module.paid.length, 1);
});

both("two devices on one wallet pay an invoice once", async (options) => {
  const mine = await reviewed(options);
  const { module, invoice } = mine;
  const theirs = payingWallet({ ...options, module });
  const review = await theirs.client.prepareSend({ request: invoice.bolt11 });
  assert.notEqual(review.id, mine.review.id);
  module.ends = "sending";
  assert.equal((await mine.client.send(mine.review)).status, "pending");
  // Its refusal lost, the other one follows the payment there is.
  module.faults.start = ["unanswered"];
  assert.equal((await theirs.client.send(review)).status, "pending");
  assert.equal((await only(theirs.client)).status, "pending");
  module.settle(module.rows[0], "paid");
  for (const { client } of [mine, theirs]) {
    const row = await only(client);
    assert.deepEqual([row.status, row.asset.units, row.asset.feeUnits], ["completed", "6000", "31"]);
  }
  assert.equal((await theirs.client.send(review)).status, "completed");
  assert.equal(module.paid.length, 1);
  assert.equal(posts(theirs, SEND).length, 1);
  await assert.rejects(theirs.client.prepareSend({ request: invoice.bolt11 }), SUBMITTED);
});

both("an invoice another app has paid is shown with what that payment took", async (options) => {
  const { client, module } = payingWallet(options);
  const { bolt11 } = module.invoice({ sats: null });
  const review = await client.prepareSend({ request: bolt11, amountUnits: "2500" });
  module.faults.start = ["unsent"];
  assert.equal((await client.send(review)).status, "uncertain");
  // The wallet has moved on to another asset since.
  module.unit = gold;
  const other = payingWallet({ ...options, module }).client;
  const paid = await other.send(await other.prepareSend({ request: bolt11, amountUnits: "600" }));
  const result = await client.send(review);
  assert.deepEqual([result.status, result.amountSats, result.asset.units, result.asset.unit.assetId],
    ["completed", paid.amountSats, "600", gold.assetId]);
  for (const app of [client, other, client]) {
    const { status, amountSats, asset } = await only(app);
    assert.deepEqual([status, amountSats, asset], ["completed", paid.amountSats, { ...paid.asset, unit: asUnit(gold) }]);
  }
});

both("an invoice that another device has paid since a try here failed shows what that payment took", async (options) => {
  for (const looked of [false, true]) {
    const store = appStore();
    const { client, module, clock, invoice, review } = await reviewed({ ...options, store });
    module.ends = "sending";
    await client.send(review);
    if (looked) await client.snapshot();
    module.settle(module.rows[0], "failed");
    // The price has moved when it is paid.
    clock.now += 90000;
    Object.assign(module, { ends: "paid", price: { units: 2n, sats: 5n } });
    const other = payingWallet({ ...options, module }).client;
    const { asset } = await other.send(await other.prepareSend({ request: invoice.bolt11 }));
    assert.deepEqual([review.units, asset.units], ["6000", "4000"]);
    for (const app of [client, other, client]) {
      const { status, asset: shown } = await only(app);
      assert.deepEqual([status, shown], ["completed", asset]);
    }
    assert.deepEqual(store.rows().map((row) => row.asset), [asset]);
    assert.deepEqual((await client.send(review)).asset, asset);
  }
});

both("a payment that may still begin takes what its review says, once that of another device has failed", async (options) => {
  const { client, module, clock, invoice, review } = await reviewed(options);
  module.faults.start = ["late"];
  assert.equal((await client.send(review)).status, "uncertain");
  Object.assign(module, { ends: "sending", price: { units: 2n, sats: 5n } });
  const other = payingWallet({ ...options, module }).client;
  const { asset } = await other.send(await other.prepareSend({ request: invoice.bolt11 }));
  const shown = async () => {
    const row = await only(client);
    return [row.status, row.asset.units];
  };
  assert.deepEqual(await shown(), ["pending", asset.units]);
  module.settle(module.rows[0], "failed");
  assert.deepEqual(await shown(), ["uncertain", review.units]);
  assert.equal((await client.send(review)).asset.units, review.units);
  clock.now = review.expiresAt + MINUTE;
  assert.deepEqual(await shown(), ["failed", asset.units]);
});

both("a payment that is out or paid counts more than a try that failed before it, whatever the clock said", async (options) => {
  for (const [ends, status] of [["paid", "completed"], ["sending", "pending"], ["uncertain", "uncertain"]]) {
    const { client, module, clock, invoice, review } = await reviewed(options);
    module.ends = "failed";
    await client.send(review);
    clock.now -= 10 * MINUTE;
    Object.assign(module, { ends, price: { units: 2n, sats: 5n } });
    const other = payingWallet({ ...options, module }).client;
    const { asset } = await other.send(await other.prepareSend({ request: invoice.bolt11 }));
    assert.equal(asset.units, "4000");
    for (const app of [client, other, payingWallet({ ...options, module }).client]) {
      const row = await only(app);
      assert.deepEqual([row.status, row.asset], [status, asset]);
    }
  }
});

both("a review that failed does not take the place of a later payment of its invoice", async (options) => {
  const { client, module, invoice, review } = await reviewed(options);
  module.ends = "failed";
  await client.send(review);
  const second = await client.prepareSend({ request: invoice.bolt11 });
  Object.assign(module, { ends: "paid", faults: { start: ["late"] } });
  assert.equal((await client.send(second)).status, "uncertain");
  // The first one is still the newest the wallet knows.
  for (const call of [() => client.send(review), () => client.prepareSend({ request: invoice.bolt11 })]) await assert.rejects(call(), SUBMITTED);
  module.arrive();
  assert.equal((await client.send(second)).status, "completed");
  assert.equal(module.paid.length, 1);
});

both("only the review that was made is sent, and before it ends", async (options) => {
  const wallet = await reviewed(options);
  const { client, clock, review } = wallet;
  for (const changed of [{ ...review, totalUnits: "9999" }, { ...review, units: "1" }, { ...review, feeUnits: "0" }])
    await assert.rejects(client.send(changed), { code: "REVIEW_CHANGED" });
  for (const none of [undefined, null, {}, { id: "never-reviewed" }, { ...review, id: "never-reviewed", paymentHash: "x" }])
    await assert.rejects(client.send(none), { code: "INVALID_REVIEW" });
  clock.now = review.expiresAt;
  await assert.rejects(client.send(review), { code: "QUOTE_EXPIRED" });
  assert.equal(posts(wallet, SEND).length, 0);
});

both("a payment belongs to the wallet it was made in", async (options) => {
  const store = appStore();
  const wallet = await reviewed({ ...options, store });
  const { client, module, calls, review } = wallet;
  let answer;
  module.faults = { start: [(run) => new Promise((resolve) => { answer = () => resolve(run()); })] };
  const sending = client.send(review);
  await settle();
  client.selectWallet("wallet-2");
  answer();
  assert.equal((await sending).status, "completed");
  assert.equal(calls.some(({ wallet: id }) => id === "wallet-2"), false);
  assert.equal(store.rows("wallet-2").length, 0);
  assert.equal(store.rows("wallet-1").length, 1);
  await assert.rejects(client.send(review), { code: /INVALID_REVIEW|NOT_LFBW|NOT_FOUND/ });
});

both("what is asked of a wallet is not asked of another one that is chosen meanwhile, nor answered by it", async (options) => {
  for (const name of Object.keys(calls(payingWallet(options)))) {
    const before = payingWallet(options);
    await calls(before)[name]().catch(() => {});
    // The other one is chosen during each of its requests in turn.
    for (const path of new Set(before.calls.map((call) => call.path))) {
      const wallet = payingWallet(options);
      const { client, routes, record } = wallet;
      const act = calls(wallet)[name];
      const answer = routes[path] ?? record;
      let go;
      routes[path] = (...asked) => new Promise((resolve) => { go = () => resolve(typeof answer === "function" ? answer(...asked) : answer); });
      const refused = assert.rejects(act(), { code: "WALLET_CHANGED" }, `${name}, ${path}`);
      await settle();
      client.selectWallet("wallet-2");
      go();
      await refused;
      assert.deepEqual(wallet.calls.filter(({ wallet: id }) => id === "wallet-2"), [], `${name}, ${path}`);
    }
  }
});

// A request.

both("a request in units is quoted, made, waits and is paid in units", async (options) => {
  const store = appStore();
  const wallet = payingWallet({ ...options, store });
  const { client, module, asked, calls, clock } = wallet;
  const quote = await client.quoteReceive({ amountUnits: "1250", description: "Lunch\nwith Alex" });
  assert.deepEqual(quote, {
    id: [...module.quotes.keys()][0], amountSats: 2083, description: "Lunch with Alex", feeSats: 0, netSats: 2083,
    unit: asUnit(dollar), units: "1250", openingFeeUnits: "0", netUnits: "1250", expiresAt: NOW + MINUTE, warnings: [],
  });
  assert.deepEqual(asked(OFFER).map(({ method, body }) => [method, body]), [["POST", { assetId: dollar.assetId, amountUnits: "1250" }]]);
  const request = await client.receive(quote);
  // The invoice asks for the units at the primary's price, which is no whole number of sats.
  const { bolt11, paymentHash, msat } = module.invoiceOf(request.paymentHash);
  assert.equal(msat, 2083334n);
  assert.deepEqual(request, {
    id: quote.id, uri: bolt11, bolt11, paymentHash, amountSats: 2083, description: "Lunch with Alex", feeSats: 0,
    unit: asUnit(dollar), units: "1250", openingFeeUnits: "0", createdAt: NOW, expiresAt: NOW + 600000, warnings: [],
    bitcoinTracking: "lightning-only", demo: false,
  });
  const [{ body, headers }] = posts(wallet, RECEIVE);
  assert.deepEqual(body, { quoteId: quote.id, description: "Lunch with Alex" });
  if (options.transport === "host") assert.equal(headers["X-Idempotency-Key"], quote.id);
  // An address of this wallet would take a coin that its channel never gets.
  assert.deepEqual([...new Set(calls.map(({ path }) => path))], [RECORD, STATE, OFFER, RECEIVE, "/invoice/decode"]);
  const waiting = await only(client);
  const asset = { unit: asUnit(dollar), units: "1250", feeUnits: "0" };
  assert.deepEqual([waiting.id, waiting.kind, waiting.status, waiting.asset], [`payment:${paymentHash}`, "request", "pending", asset]);
  assert.equal((await client.getReceiveStatus(request)).phase, "waiting");
  module.pay(paymentHash);
  const paid = await only(client);
  assert.deepEqual([paid.kind, paid.status, paid.amountSats, paid.asset], ["received", "completed", 2083, asset]);
  assert.deepEqual(await client.getReceiveStatus(request), {
    phase: "completed", receivedSats: 2083, confirmedSats: 2083, pendingSats: 0, method: "lightning", paymentHash,
    activityId: `payment:${paymentHash}`, txids: [], asset: { unit: asUnit(dollar), units: "1250" },
  });
  clock.now += 3600000;
  assert.equal(store.rows()[0].asset.units, "1250");
  silent([quote, request, waiting, paid]);
});

both("the row of a request in units can be opened and followed again", async (options) => {
  const store = appStore();
  const { client, module } = payingWallet({ ...options, store });
  const { paymentHash } = await client.receive(await client.quoteReceive({ amountUnits: "1250" }));
  const relaunched = payingWallet({ ...options, module, store });
  const { receiveRequest } = await only(relaunched.client);
  assert.deepEqual([receiveRequest.units, receiveRequest.unit, receiveRequest.bitcoinTracking, receiveRequest.legacy, receiveRequest.address],
    ["1250", asUnit(dollar), "lightning-only", undefined, undefined]);
  assert.equal((await relaunched.client.getReceiveStatus(receiveRequest)).phase, "waiting");
  module.pay(paymentHash);
  const paid = await only(relaunched.client);
  assert.equal((await relaunched.client.getReceiveStatus(paid.receiveRequest)).phase, "completed");
  // And from what the app keeps.
  module.rows = [];
  module.invoices.clear();
  module.payments.clear();
  const last = await only(payingWallet({ ...options, module, store }).client);
  assert.deepEqual([last.receiveRequest.units, last.receiveRequest.bitcoinTracking], ["1250", "lightning-only"]);
});

both("a request says when it is paid, taken back or over, in units", async (options) => {
  const { client, module, clock, routes } = payingWallet(options);
  const request = await client.receive(await client.quoteReceive({ amountUnits: "1250" }));
  const { paymentHash } = request;
  const standing = async () => {
    const { phase, asset, receivedSats } = await client.getReceiveStatus(request);
    return [phase, asset, receivedSats];
  };
  assert.deepEqual(await standing(), ["waiting", undefined, 0]);
  clock.now = request.expiresAt;
  assert.deepEqual(await standing(), ["waiting", undefined, 0]);
  assert.equal((await only(client)).status, "expired");
  // It came in just before that, and a part of it was taken back.
  module.pay(paymentHash, "1249");
  assert.deepEqual(await standing(), ["completed", { unit: asUnit(dollar), units: "1249" }, 2083]);
  assert.equal((await only(client)).asset.units, "1249");
  module.takeBack(paymentHash);
  assert.deepEqual(await standing(), ["failed", { unit: asUnit(dollar), units: "1250", lost: true }, 0]);
  const row = await only(client);
  assert.deepEqual([row.status, row.asset], ["failed", { unit: asUnit(dollar), units: "1249", feeUnits: "0", lost: true }]);
  // The module forgets the oldest of its rows, and this app does not.
  module.rows = [];
  assert.deepEqual(await standing(), ["failed", { unit: asUnit(dollar), units: "1249", lost: true }, 0]);
  await assert.rejects(client.getReceiveStatus({ ...request, paymentHash: "cc".repeat(32) }),
    { code: "NOT_FOUND", message: "This wallet knows no such request." });
  for (const unread of [lost(), said("ASSETS_STARTING", 503), {}, { phase: "a new one" }]) {
    routes[RECEIVE] = unread;
    await assert.rejects(client.getReceiveStatus(request), (error) => {
      silent(error.message);
      return error.name === "WalletError";
    });
  }
});

both("a request is paid once its units are counted, whatever the engine calls it before", async (options) => {
  for (const [ends, phase, asset] of [
    [(module, hash) => module.pay(hash, "1249"), "completed", { unit: asUnit(dollar), units: "1249" }],
    [(module, hash) => module.takeBack(hash), "failed", { unit: asUnit(dollar), units: "1250", lost: true }],
  ]) {
    const store = appStore();
    const { client, module, clock, routes } = payingWallet({ ...options, store });
    const request = await client.receive(await client.quoteReceive({ amountUnits: "1250" }));
    // An app that hears of it from the engine alone at first.
    const late = payingWallet({ ...options, module });
    module.take(request.paymentHash);
    module.faults.history = ["unanswered"];
    const { kind, status, asset: heard } = await only(late.client);
    assert.deepEqual([kind, status, heard], ["received", "completed", { unit: "unknown", units: null }]);
    const shown = async () => {
      const [row, other, said] = [await only(client), await only(late.client), await client.getReceiveStatus(request)];
      assert.deepEqual([other.kind, other.status, other.asset], [row.kind, row.status, row.asset]);
      return [row.kind, row.status, row.asset, said.phase, said.asset];
    };
    // One that was linked with an address by hand is saved with the wallet.
    const linked = { ...request, uri: `bitcoin:${ADDRESS}?lightning=${request.bolt11}`, address: ADDRESS, bitcoinTracking: "ambiguous" };
    for (const requests of [[], [linked]]) {
      routes["/receive/requests"] = { requests };
      clock.now = request.expiresAt + MINUTE;
      assert.deepEqual(await shown(), ["request", "pending", { unit: asUnit(dollar), units: "1250", feeUnits: "0" }, "waiting", undefined]);
    }
    assert.deepEqual(store.rows(), []);
    ends(module, request.paymentHash);
    assert.deepEqual(await shown(), ["received", phase, { feeUnits: "0", ...asset }, phase, asset]);
  }
});

both("a receipt stands while the module waits for the rest of it, and shows what was left in the end", async (options) => {
  for (const [ends, end] of [
    [(module, hash) => module.pay(hash, "600"), ["completed", "600", undefined]],
    [(module, hash) => module.takeBack(hash), ["failed", "1250", true]],
  ]) {
    const { client, module } = payingWallet(options);
    const request = await client.receive(await client.quoteReceive({ amountUnits: "1250" }));
    const shown = async () => {
      const { status, asset } = await only(client);
      return [status, asset.units, asset.lost];
    };
    module.pay(request.paymentHash);
    assert.deepEqual(await shown(), ["completed", "1250", undefined]);
    // A part of it was taken back on chain, and another can still come.
    module.asked(request.paymentHash).phase = "waiting";
    assert.deepEqual(await shown(), ["completed", "1250", undefined]);
    assert.equal((await client.getReceiveStatus(request)).phase, "waiting");
    ends(module, request.paymentHash);
    assert.deepEqual(await shown(), end);
  }
});

both("a request whose answer was lost is asked for again, and is the same invoice", async (options) => {
  const wallet = payingWallet(options);
  const { client, module } = wallet;
  const quote = await client.quoteReceive({ amountUnits: "1250" });
  module.faults.ask = ["unanswered", "unsent"];
  await assert.rejects(client.receive(quote), { name: "WalletError" });
  await assert.rejects(client.receive(quote), { name: "WalletError" });
  const [request, busy] = await Promise.allSettled([client.receive(quote), client.receive(quote)]);
  assert.equal(busy.reason.code, "RECEIVE_BUSY");
  assert.equal(module.invoices.size, 1);
  assert.equal(request.value.paymentHash, module.rows[0].paymentHash);
  await assert.rejects(client.receive(quote), { code: "INVALID_REVIEW" });
});

both("an invoice that is not what was quoted is not shown", async (options) => {
  const wallet = payingWallet(options);
  const { client, module, routes } = wallet;
  const ask = routes[RECEIVE];
  const decode = routes["/invoice/decode"];
  const quote = await client.quoteReceive({ amountUnits: "1250" });
  for (const [over, code] of [
    [{ bolt11: undefined }, "INVALID_RESPONSE"],
    [{ bolt11: "lnbc1nonsense" }, "INVALID_RESPONSE"],
    [{ bolt11: ADDRESS }, "INVALID_RESPONSE"],
    ...[{ sats: 2082 }, { sats: 2084 }, { msat: 2084334n }, { msat: 2082999n }, { sats: null }].map((invoiced) =>
      [{ bolt11: module.invoice(invoiced).bolt11 }, "AMOUNT_CONFLICT"]),
    [{ amountUnits: "1249" }, "AMOUNT_CONFLICT"], [{ assetId: gold.assetId }, "AMOUNT_CONFLICT"],
    // The right amount, and somebody else's invoice.
    [{ bolt11: module.invoice({ msat: 2083334n }).bolt11 }, "INVALID_RESPONSE"], [{ quoteId: "4e".repeat(32) }, "INVALID_RESPONSE"],
    [{ paymentHash: "cc".repeat(32) }, "INVALID_RESPONSE"],
    [{ paymentHash: undefined }, "INVALID_RESPONSE"],
  ]) {
    routes[RECEIVE] = async (body, query) => ({ ...await ask(body, query), ...over });
    await assert.rejects(client.receive(quote), { code }, JSON.stringify(over));
  }
  routes[RECEIVE] = ask;
  routes["/invoice/decode"] = (body) => ({ ...decode(body), expiry: 0 });
  await assert.rejects(client.receive(quote), { code: "INVOICE_EXPIRED" });
  routes["/invoice/decode"] = decode;
  assert.equal((await client.receive(quote)).units, "1250");
});

both("a request that cannot be priced, or not exactly, is refused", async (options) => {
  const { client, routes, clock, asked } = payingWallet(options);
  for (const [input, code, message] of [
    [{}, "AMOUNT_REQUIRED", "Enter an amount for this payment request."],
    [{ amountUnits: "" }, "AMOUNT_REQUIRED"],
    [{ amountSats: 2000 }, "INVALID_AMOUNT", IN_ITS_UNITS],
    [{ amountSats: 2000, amountUnits: "1250" }, "INVALID_AMOUNT", IN_ITS_UNITS],
    ...["0", "1.5", 1250, "-1"].map((amountUnits) => [{ amountUnits }, "INVALID_AMOUNT"]),
    [{ amountUnits: "1250", mode: "offline" }, "RECEIVE_UNAVAILABLE"],
  ]) await assert.rejects(client.quoteReceive(input), { name: "WalletError", code, ...(message ? { message } : {}) }, JSON.stringify(input));
  assert.equal(asked(OFFER).length, 0);
  await assert.rejects(client.quoteReceive({ amountUnits: "376243" }),
    { code: "INSUFFICIENT_INBOUND", message: assetMessage("INSUFFICIENT_INBOUND") });
  const offer = routes[OFFER];
  for (const over of [
    { quoteId: undefined }, { amountUnits: "1249" }, { amountUnits: "1251", netUnits: "1251" }, { netUnits: "1249" }, { netUnits: undefined },
    { openingFeeUnits: undefined }, { openingFeeUnits: "1" }, { openingFeeUnits: 0 }, { invoiceSats: undefined }, { invoiceSats: "2083" }, { invoiceSats: -1 },
    { expiresAt: undefined }, { assetId: gold.assetId },
  ]) {
    routes[OFFER] = async (body) => ({ ...await offer(body), ...over });
    await assert.rejects(client.quoteReceive({ amountUnits: "1250" }), { code: "INVALID_RESPONSE" }, JSON.stringify(over));
  }
  routes[OFFER] = async (body) => ({ ...await offer(body), expiresAt: clock.now });
  await assert.rejects(client.quoteReceive({ amountUnits: "1250" }), { code: "QUOTE_EXPIRED" });
  // What opening a channel costs is said apart from what comes in.
  routes[OFFER] = async (body) => ({ ...await offer(body), openingFeeUnits: "50", netUnits: "1200", opensChannel: true });
  const { units, openingFeeUnits, netUnits } = await client.quoteReceive({ amountUnits: "1250" });
  assert.deepEqual([units, openingFeeUnits, netUnits], ["1250", "50", "1200"]);
});

// A switch.

const calls = ({ client, module }) => {
  const request = module.invoice().bolt11;
  const open = module.invoice({ sats: null }).bolt11;
  return {
    review: () => client.prepareSend({ request }),
    max: () => client.quoteMax({ request: open }),
    units: () => client.prepareSend({ request: open, amountUnits: "2500" }),
    request: () => client.quoteReceive({ amountSats: 5000 }),
    "request in units": () => client.quoteReceive({ amountUnits: "1250" }),
    drain: () => client.prepareDrain({ address: ADDRESS }),
  };
};
const running = (over) => ({ id: SWITCH, phase: "agreeing", to: dollar.assetId, txid: null, ...over });
const inProgress = { code: "SWITCH_IN_PROGRESS", message: assetMessage("SWITCH_IN_PROGRESS") };

both("while a switch runs nothing is offered in either unit, and the error says why", async (options) => {
  for (const unit of [dollar, "bitcoin"]) {
    const wallet = payingWallet(options);
    const { client, module, asked } = wallet;
    module.unit = unit;
    const [payment, quote] = unit === dollar
      ? [await client.prepareSend({ request: module.invoice().bolt11 }), await client.quoteReceive({ amountUnits: "1250" })]
      : [await client.prepareSend({ request: module.invoice().bolt11 }), await client.quoteReceive({ amountSats: 5000 })];
    module.switching = running();
    for (const [name, call] of Object.entries(calls(wallet))) await assert.rejects(call(), inProgress, `${name} in ${unit.name ?? unit}`);
    await assert.rejects(client.send(payment), inProgress);
    await assert.rejects(client.receive(quote), inProgress);
    assert.deepEqual([asked("/invoice/pay-safe"), asked("/invoice/create"), module.paid, module.rows], [[], [], [], []]);
  }
});

both("a switch this app has started counts before the wallet's state names it", async (options) => {
  const wallet = payingWallet(options);
  const { client, module, routes } = wallet;
  module.unit = "bitcoin";
  routes["/x/assets/switch/quote"] = quoted();
  routes["/x/assets/switch/start"] = lost();
  routes["/x/assets/switch/status"] = said("NOT_FOUND", 404);
  const payment = await client.prepareSend({ request: module.invoice().bolt11 });
  assert.equal((await client.convert(await client.quoteConversion({ to: dollar.assetId }))).phase, "uncertain");
  for (const [name, call] of Object.entries(calls(wallet))) await assert.rejects(call(), inProgress, name);
  await assert.rejects(client.send(payment), inProgress);
  // While its start is on its way, too.
  const second = payingWallet({ ...options });
  second.module.unit = "bitcoin";
  second.routes["/x/assets/switch/quote"] = quoted();
  second.routes["/x/assets/switch/start"] = () => new Promise(() => {});
  void second.client.convert(await second.client.quoteConversion({ to: dollar.assetId }));
  await settle();
  for (const [name, call] of Object.entries(calls(second))) await assert.rejects(call(), inProgress, name);
  // It never began, and once that is known the wallet pays again.
  wallet.clock.now = NOW + 3 * MINUTE;
  assert.equal((await client.prepareSend({ request: module.invoice().bolt11 })).route, "lightning");
});

both("a payment in units is not started while a switch this app knows of may run", async (options) => {
  const wallet = await reviewed(options);
  const { client, module, routes, review } = wallet;
  routes["/x/assets/switch/quote"] = quoted({ gives: { assetId: dollar.assetId, units: "120000" }, getsAbout: { sats: 200000 } });
  routes["/x/assets/switch/start"] = lost();
  routes["/x/assets/switch/status"] = said("NOT_FOUND", 404);
  await client.convert(await client.quoteConversion({ to: null }));
  await assert.rejects(client.send(review), inProgress);
  assert.equal(posts(wallet, SEND).length, 0);
  assert.deepEqual(module.paid, []);
});

both("a wallet that cannot say what it holds offers neither unit, and says why", async (options, t) => {
  const wallet = payingWallet(options);
  const { client, module, routes } = wallet;
  const transport = options.transport === "host" ? "NETWORK_ERROR" : "ENGINE_UNAVAILABLE";
  for (const [answer, code] of [
    [lost(), transport], [said("ASSETS_STARTING", 503), "ASSETS_STARTING"], [{}, "INVALID_RESPONSE"], [() => null, "INVALID_RESPONSE"],
    [state({ conversion: "yes" }), "INVALID_RESPONSE"], [state({ unit: null, send: { maxUnits: null, reason: "CHANNEL_CLOSING" } }), "CHANNEL_CLOSING"],
  ]) {
    routes[STATE] = answer;
    for (const [name, call] of Object.entries(calls(wallet))) await assert.rejects(call(), { code, message: assetMessage(code) }, `${name}: ${code}`);
  }
  t.mock.timers.enable({ apis: ["setTimeout"] });
  routes[STATE] = () => new Promise(() => {});
  const late = calls(wallet).review();
  const told = assert.rejects(late, { code: "ASSETS_TIMEOUT", message: assetMessage("ASSETS_TIMEOUT") });
  await settle();
  t.mock.timers.tick(5000);
  await told;
  assert.deepEqual(module.paid, []);
});

both("what was reviewed in bitcoin is not paid out of an asset, nor the other way round", async (options) => {
  const wallet = payingWallet(options);
  const { client, module, asked } = wallet;
  module.unit = "bitcoin";
  const payment = await client.prepareSend({ request: module.invoice().bolt11 });
  const quote = await client.quoteReceive({ amountSats: 5000 });
  module.unit = dollar;
  await assert.rejects(client.send(payment), { code: "INVALID_REVIEW", message: "The wallet holds another unit now. Review this payment again." });
  await assert.rejects(client.receive(quote), { code: "INVALID_REVIEW" });
  assert.equal(asked("/invoice/pay-safe").length + asked("/invoice/create").length, 0);
  // In sats again, it is paid as any bitcoin wallet pays.
  module.unit = "bitcoin";
  assert.equal((await client.send(payment)).status, "completed");
  assert.deepEqual(asked("/invoice/pay-safe").length, 1);
});

both("a review in units is started only while the wallet holds that asset, and says so", async (options) => {
  const wallet = await reviewed(options);
  const { client, module, review } = wallet;
  for (const unit of ["bitcoin", gold]) {
    module.unit = unit;
    await assert.rejects(client.send(review), { code: "INVALID_REVIEW", message: "The wallet holds another unit now. Review this payment again." });
  }
  module.unit = dollar;
  // Another device has begun a switch.
  module.switching = running();
  await assert.rejects(client.send(review), inProgress);
  module.switching = null;
  for (const [fault, code] of [["unsent", /NETWORK_ERROR|ENGINE_UNAVAILABLE/], [() => said("ASSETS_STARTING", 503), "ASSETS_STARTING"]]) {
    module.faults.state = [fault];
    await assert.rejects(client.send(review), { name: "WalletError", code });
  }
  assert.equal(posts(wallet, SEND).length, 0);
  // None of it has spent the review.
  assert.equal((await client.send(review)).status, "completed");
  assert.equal(module.paid.length, 1);
});

both("an invoice paid in units is not paid again in bitcoin", async (options) => {
  const { client, module, review, invoice } = await reviewed(options);
  module.faults.start = ["unsent"];
  await client.send(review);
  module.unit = "bitcoin";
  await assert.rejects(client.prepareSend({ request: invoice.bolt11 }), SUBMITTED);
  const other = await reviewed(options);
  other.module.unit = "bitcoin";
  const inBitcoin = await other.client.prepareSend({ request: other.invoice.bolt11 });
  other.module.unit = dollar;
  other.module.faults.start = ["unsent"];
  await other.client.send(other.review);
  other.module.unit = "bitcoin";
  await assert.rejects(other.client.send(inBitcoin), SUBMITTED);
});

both("an app that has just started does not pay an invoice again in the other unit", async (options) => {
  const { client, module, invoice, review } = await reviewed(options, { expiry: 200000 });
  const early = payingWallet({ ...options, module });
  module.unit = "bitcoin";
  const inBitcoin = await early.client.prepareSend({ request: invoice.bolt11 });
  module.unit = dollar;
  await client.send(review);
  // The wallet switches after it has paid.
  module.unit = "bitcoin";
  const late = payingWallet({ ...options, module });
  await assert.rejects(late.client.prepareSend({ request: invoice.bolt11 }), SUBMITTED);
  await assert.rejects(early.client.send(inBitcoin), SUBMITTED);
  assert.equal(early.asked("/invoice/pay-safe").length + late.asked("/invoice/pay-safe").length, 0);
  // And the other way round. The module says so for a day, the engine for good.
  const other = module.invoice({ expiry: 200000 }).bolt11;
  await late.client.send(await late.client.prepareSend({ request: other }));
  module.unit = dollar;
  const next = payingWallet({ ...options, module });
  await assert.rejects(next.client.prepareSend({ request: other }),
    { code: "ALREADY_PAID", message: "This invoice is paid already. Nothing was sent now." });
  module.clock.now += 1441 * MINUTE;
  await assert.rejects(next.client.prepareSend({ request: other }), SUBMITTED);
  assert.equal(module.paid.length, 2);
});

both("an invoice on its way in bitcoin is not started in units, and is once that has failed", async (options) => {
  const wallet = await reviewed(options);
  const { client, module, routes, invoice: { paymentHash }, review } = wallet;
  const inBitcoin = { paymentHash, direction: "OUTGOING", status: "PENDING", amountSats: 10002, createdAt: NOW };
  module.payments.set(paymentHash, inBitcoin);
  await assert.rejects(client.send(review), SUBMITTED);
  const { "/payment": read } = routes;
  routes["/payment"] = lost();
  await assert.rejects(client.send(review), { name: "WalletError", code: /NETWORK_ERROR|ENGINE_UNAVAILABLE/ });
  assert.equal(posts(wallet, SEND).length, 0);
  routes["/payment"] = read;
  inBitcoin.status = "FAILED";
  assert.equal((await client.send(review)).status, "completed");
  assert.equal(module.paid.length, 1);
});

both("an invoice that was not paid in units and has been in bitcoin since is a bitcoin payment", async (options) => {
  for (const [ends, start, status] of [["failed", [], "failed"], ["paid", ["unsent"], "uncertain"]]) {
    const { client, module, invoice, review } = await reviewed(options);
    Object.assign(module, { ends, faults: { start } });
    assert.equal((await client.send(review)).status, status);
    // Another app pays it once the wallet holds bitcoin.
    Object.assign(module, { unit: "bitcoin", ends: "paid" });
    const other = payingWallet({ ...options, module }).client;
    assert.equal((await other.send(await other.prepareSend({ request: invoice.bolt11 }))).status, "completed");
    for (const app of [client, other, client]) {
      const { status: shown, amountSats, feeSats, asset } = await only(app);
      assert.deepEqual([shown, amountSats, feeSats, asset], ["completed", 10002, 2, undefined]);
    }
  }
});

both("a payment keeps the asset it was made in", async (options) => {
  const { client, module, review } = await reviewed(options);
  await client.send(review);
  module.unit = gold;
  assert.deepEqual((await only(client)).asset.unit, asUnit(dollar));
});
