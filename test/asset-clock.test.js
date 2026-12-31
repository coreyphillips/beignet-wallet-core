import assert from "node:assert/strict";
import test from "node:test";
import * as core from "../src/index.js";
import { DOLLAR, NOW, appStore, assetWallet, both, lost, quoted, refusal, state, status } from "./asset-fixture.js";
import { AssetModule } from "./asset-module.js";

// The clock of a phone can be hours off, and can be set while an app is open.
// The wallet says its own time beside every time ahead, so an app sees what is
// left of a price whatever its clock says. A price may count as over early,
// and never as good too long.
const [SECOND, MINUTE, HOUR, DAY] = [1000, 60000, 3600000, 86400000];
const SEND = "/x/assets/send";
const RECEIVE = "/x/assets/receive";
const CHECK = "/x/assets/switch";
const PRICE = "/x/assets/switch/quote";
const START = "/x/assets/switch/start";
const STATUS = "/x/assets/switch/status";
const EXPIRED = { name: "WalletError", code: "QUOTE_EXPIRED" };
const CLOCKS = [-HOUR, HOUR, 26 * HOUR, 5 * MINUTE, 0];

/**
 * The phone of a test: how far its clock is ahead of the wallet's, and how long
 * it has slept, in which its steady clock stands still.
 */
function phoneOf(t) {
  const phone = { ahead: 0, slept: 0, clock: { now: NOW } };
  t.mock.method(Date, "now", () => phone.clock.now + phone.ahead);
  t.mock.method(performance, "now", () => phone.clock.now - NOW - phone.slept);
  return phone;
}
/** The module's part in a switch to bitcoin: it gives a price again as long as that is good. */
function switchRoutes(module) {
  const { clock } = module;
  const begun = new Map();
  let price;
  return {
    [PRICE]: () => {
      if (!price || clock.now >= price.expiresAt) price = { quoteId: module.newId("e5"), expiresAt: clock.now + 2 * MINUTE };
      return module.timed(quoted({ ...price, gives: { assetId: DOLLAR, units: "6000" }, getsAbout: { sats: 9580 } }));
    },
    [START]: ({ quoteId }) => {
      if (quoteId !== price?.quoteId || clock.now >= price.expiresAt) return refusal("QUOTE_EXPIRED", { status: 410 });
      begun.set(quoteId, status({ id: quoteId, gives: { assetId: DOLLAR, units: "6000" }, gets: { sats: 9580 }, at: clock.now }));
      return { ...begun.get(quoteId), now: clock.now };
    },
    [STATUS]: (body, { id }) => begun.get(id) ?? refusal("NOT_FOUND", { status: 404 }),
  };
}
/** An app on the phone, and a wallet that says what time it has. */
function appOn(phone, { module = new AssetModule(phone.clock), ...options }) {
  module.tellsTime = true;
  const wallet = assetWallet({ ...module.routes, ...switchRoutes(module) }, { ...options, clock: null });
  const review = () => wallet.client.prepareSend({ request: module.invoice().bolt11 });
  const ask = () => wallet.client.quoteReceive({ amountUnits: "600" });
  const price = () => wallet.client.quoteConversion({ to: null });
  const posts = () => wallet.calls.filter(({ method, path }) => method === "POST" && [SEND, RECEIVE, START].includes(path)).length;
  return { ...wallet, module, review, ask, price, posts };
}
/** An answer that takes this long to be made, and this long to come back. */
const slow = (phone, there, back) => async (run) => {
  phone.clock.now += there;
  const answer = run();
  phone.clock.now += back;
  return answer;
};
/** How the one payment of an app stands in its Activity. */
const shown = async (client, { paymentHash }) =>
  (await client.snapshot()).activity.find((row) => row.paymentHash === paymentHash)?.status;

// What is left of a price.

both("a phone whose clock is off pays, asks and switches, and sees the time that is left", async (options, t) => {
  const phone = phoneOf(t);
  for (const ahead of CLOCKS) {
    phone.ahead = ahead;
    const { client, review, ask, price } = appOn(phone, options);
    const payment = await review();
    assert.equal(payment.expiresAt, Date.now() + MINUTE);
    phone.clock.now += MINUTE - 1;
    assert.equal((await client.send(payment)).status, "completed");
    const quote = await ask();
    assert.equal(quote.expiresAt, Date.now() + MINUTE);
    phone.clock.now += MINUTE - 1;
    // An invoice says itself when it ends, by the clock of whoever made it.
    if (ahead < 9 * MINUTE) assert.equal((await client.receive(quote)).units, "600");
    const trade = await price();
    assert.equal(trade.expiresAt, Date.now() + 2 * MINUTE);
    phone.clock.now += 2 * MINUTE - 1;
    assert.equal((await client.convert(trade)).phase, "starting");
  }
});

both("a price that has run out starts nothing, whatever the phone's clock says", async (options, t) => {
  const phone = phoneOf(t);
  for (const ahead of CLOCKS) {
    phone.ahead = ahead;
    const { client, module, review, ask, price, posts } = appOn(phone, options);
    // The module's own end is the nearer one here.
    module.faults.offer = [(run) => ({ ...run(), expiresAt: phone.clock.now + 20 * SECOND })];
    const [payment, quote, trade] = [await review(), await ask(), await price()];
    assert.equal(quote.expiresAt, Date.now() + 20 * SECOND);
    phone.clock.now += 20 * SECOND;
    await assert.rejects(client.receive(quote), EXPIRED);
    phone.clock.now += 40 * SECOND;
    await assert.rejects(client.send(payment), EXPIRED);
    phone.clock.now += MINUTE;
    await assert.rejects(client.convert(trade), EXPIRED);
    assert.equal(posts(), 0);
  }
});

both("a slow answer ends a price early and never late", async (options, t) => {
  const phone = phoneOf(t);
  phone.ahead = -HOUR;
  const { client, module, routes, review, ask, price, posts } = appOn(phone, options);
  const sent = Date.now();
  module.faults.price = [slow(phone, 4 * SECOND, 3 * SECOND)];
  const payment = await review();
  assert.equal(payment.expiresAt, sent + MINUTE);
  phone.clock.now = NOW + MINUTE;
  // The module would still take it for four seconds.
  await assert.rejects(client.send(payment), EXPIRED);
  assert.equal(posts(), 0);
  // One that was over before it came is none.
  module.faults.price = [slow(phone, 0, MINUTE)];
  await assert.rejects(review(), EXPIRED);
  module.faults.offer = [slow(phone, 0, 10 * MINUTE)];
  await assert.rejects(ask(), EXPIRED);
  const answer = routes[PRICE];
  routes[PRICE] = () => slow(phone, 0, 2 * MINUTE)(answer);
  await assert.rejects(price(), EXPIRED);
});

both("the price of a switch that is asked for twice is taken by either answer", async (options, t) => {
  const phone = phoneOf(t);
  for (const [one, other] of [[5, 0], [0, 5]]) {
    const { client, routes, price } = appOn(phone, options);
    const answer = routes[PRICE];
    const after = (seconds) => {
      routes[PRICE] = () => slow(phone, seconds * SECOND, 0)(answer);
      return price();
    };
    const first = await after(one);
    phone.clock.now += 10 * SECOND;
    const second = await after(other);
    // It is the same price. Only the way here was not.
    assert.deepEqual({ ...second, expiresAt: 0 }, { ...first, expiresAt: 0 });
    assert.equal(second.expiresAt - first.expiresAt, (one - other) * SECOND);
    for (const change of [{ expiresAt: first.expiresAt + 1 }, { expiresAt: undefined }, { feeSats: 1 }])
      await assert.rejects(client.convert({ ...first, ...change }), { code: "REVIEW_CHANGED" });
    assert.equal((await client.convert(first)).id, first.id);
  }
});

both("a module that does not say its time is taken to have the phone's", async (options, t) => {
  const phone = phoneOf(t);
  for (const now of [undefined, null, String(NOW), -1, NOW + 0.5, {}]) {
    phone.ahead = 0;
    const { module, client, routes, review } = appOn(phone, options);
    const untold = () => { module.faults.price = [(run) => ({ ...run(), now })]; };
    untold();
    assert.equal((await review()).expiresAt, phone.clock.now + MINUTE);
    phone.ahead = -HOUR;
    untold();
    assert.equal((await review()).expiresAt, phone.clock.now + MINUTE);
    phone.ahead = HOUR;
    untold();
    await assert.rejects(review(), EXPIRED);
    const retryAt = phone.clock.now + 5 * HOUR;
    routes[CHECK] = { can: false, reason: "PRIMARY_DAILY_LIMIT", retryAt, now, warnings: [] };
    const check = await client.canConvert(null);
    assert.equal(check.retryAt, retryAt);
    assert.match(check.message, /Try again in 4 hours\.$/);
  }
});

// When to come back.

both("when to come back is said by the phone's clock, and the wait as the wallet has it", async (options, t) => {
  const phone = phoneOf(t);
  for (const ahead of CLOCKS) {
    phone.ahead = ahead;
    const { client, routes, review, ask, price } = appOn(phone, options);
    const trade = await price();
    const { now } = phone.clock;
    const wait = 5 * HOUR - MINUTE;
    const answer = refusal("PRIMARY_DAILY_LIMIT", { details: { retryAt: now + wait, now } });
    for (const path of ["send/quote", "receive/quote", "switch/quote", "switch/start"]) routes[`/x/assets/${path}`] = answer;
    routes[CHECK] = { can: false, reason: "PRIMARY_DAILY_LIMIT", needs: null, retryAt: now + wait, now, warnings: [] };
    const message = "That is over your primary node's limit for the day. Try again in 5 hours.";
    const expected = { code: "PRIMARY_DAILY_LIMIT", message, retryAt: Date.now() + wait };
    for (const call of [review, ask, price, () => client.convert(trade)]) await assert.rejects(call, expected);
    const { code: reason, ...said } = expected;
    assert.deepEqual(await client.canConvert(null), { can: false, reason, ...said, warnings: [] });
    routes[CHECK] = { can: true, reason: null, needs: null, retryAt: null, now: null, warnings: [] };
    assert.deepEqual(await client.canConvert(null), { can: true, warnings: [] });
  }
});

both("since when a switch waits is said by the phone's clock", async (options, t) => {
  const phone = phoneOf(t);
  for (const ahead of CLOCKS) {
    phone.ahead = ahead;
    const { client, routes, price } = appOn(phone, options);
    const trade = await price();
    const { now } = phone.clock;
    const waits = { phase: "confirming", reason: "CHAIN_NO_ANSWER", since: now - 3 * HOUR };
    const begin = routes[START];
    routes[START] = (body) => ({ ...begin(body), ...waits });
    // The answer to a start can be a repeated one, with the time of the first.
    const started = await client.convert(trade);
    assert.deepEqual([started.reason, "since" in started], [waits.reason, false]);
    routes[STATUS] = status({ id: trade.id, ...waits, now });
    assert.equal((await client.getConversion(trade.id)).since, Date.now() - 3 * HOUR);
    // The state of the wallet says it too, and is all there is while the switch itself does not read.
    routes[STATUS] = lost();
    routes["/x/assets/state"] = state({ conversion: { ...status({ id: trade.id, ...waits }), now } });
    const { conversion } = await client.snapshot();
    assert.deepEqual([conversion.reason, conversion.since], [waits.reason, Date.now() - 3 * HOUR]);
  }
});

test("an app can have a refusal said with what it has of it", async (t) => {
  const phone = phoneOf(t);
  phone.ahead = 3 * HOUR;
  const { client, routes, price } = appOn(phone, { transport: "host" });
  const { refusalMessage, assetMessage } = core;
  const DAILY = "PRIMARY_DAILY_LIMIT";
  const { now } = phone.clock;
  const details = { retryAt: now + 5 * HOUR, now };
  const hours = (count) => `That is over your primary node's limit for the day. Try again in ${count} hours.`;
  // What the module said, as it came: by its own time.
  assert.equal(refusalMessage(DAILY, details), hours(5));
  assert.equal(refusalMessage(DAILY, details, now + 2 * HOUR), hours(5));
  // An error, or a check: by the phone's, also some time later.
  routes[PRICE] = refusal(DAILY, { details });
  routes[CHECK] = { can: false, reason: DAILY, ...details, warnings: [] };
  const [error, check] = [await price().catch((problem) => problem), await client.canConvert(null)];
  assert.deepEqual([refusalMessage(error.code, error), refusalMessage(check.reason, check)], [error.message, check.message]);
  phone.clock.now += 2 * HOUR;
  assert.deepEqual([refusalMessage(error.code, error), refusalMessage(check.reason, check)], [hours(3), hours(3)]);
  // By a time that the app names.
  assert.equal(refusalMessage(DAILY, { retryAt: 7 * HOUR }, HOUR), hours(6));
  assert.equal(refusalMessage(DAILY, { retryAt: 7 * HOUR, now: null }, HOUR), hours(6));
  // What says no time says what the code does.
  for (const none of [undefined, null, {}, { retryAt: null, now: null }, { retryAt: "soon" }])
    assert.equal(refusalMessage(DAILY, none), assetMessage(DAILY));
  assert.match(refusalMessage("ALREADY_PAID", { phase: "paid" }), /paid already/);
  assert.match(refusalMessage("SWITCH_BELOW_RESERVE", { needs: { side: "primary", sats: 1 } }), /primary node's side/);
});

// A start without an answer.

both("a start without an answer is over once it can no longer begin, whatever the phone's clock says", async (options, t) => {
  const phone = phoneOf(t);
  for (const ahead of CLOCKS) {
    phone.ahead = ahead;
    const { client, module, routes, review, price } = appOn(phone, options);
    const [payment, trade] = [await review(), await price()];
    module.faults.start = ["unsent"];
    routes[START] = lost();
    assert.equal((await client.send(payment)).status, "uncertain");
    assert.equal((await client.convert(trade)).phase, "uncertain");
    phone.clock.now += 2 * MINUTE - 1;
    assert.equal(await shown(client, payment), "uncertain");
    phone.clock.now += 1;
    assert.equal(await shown(client, payment), "failed");
    phone.clock.now += MINUTE - 1;
    assert.equal((await client.getConversion(trade.id)).phase, "uncertain");
    phone.clock.now += 1;
    assert.equal((await client.getConversion(trade.id)).phase, "returned");
  }
});

// The clock is set while the app is open.

both("a price is good for no longer when the phone's clock is set back", async (options, t) => {
  const phone = phoneOf(t);
  const { client, review, ask, price, posts } = appOn(phone, options);
  const [first, second, quote, trade] = [await review(), await review(), await ask(), await price()];
  phone.ahead = -HOUR;
  phone.clock.now += MINUTE - 1;
  assert.equal((await client.send(first)).status, "completed");
  phone.clock.now += 1;
  await assert.rejects(client.send(second), EXPIRED);
  await assert.rejects(client.receive(quote), EXPIRED);
  phone.clock.now += MINUTE;
  await assert.rejects(client.convert(trade), EXPIRED);
  assert.equal(posts(), 1);
  // The next one is right again.
  const next = await review();
  assert.equal(next.expiresAt, Date.now() + MINUTE);
  assert.equal((await client.send(next)).status, "completed");
});

both("a price is good for no longer when the phone's clock was set back while it was on its way", async (options, t) => {
  const phone = phoneOf(t);
  const { client, module, routes, review, ask, price, posts } = appOn(phone, options);
  const answer = routes[PRICE];
  /** The answer takes this long to come back, and the clock is set meanwhile. */
  const setBack = (took) => (run) => {
    phone.ahead -= HOUR;
    return slow(phone, 0, took)(run);
  };
  // One that is over when it comes is none.
  module.faults = { price: [setBack(MINUTE)], offer: [setBack(10 * MINUTE)] };
  routes[PRICE] = () => setBack(2 * MINUTE)(answer);
  for (const late of [review, ask, price]) await assert.rejects(late(), EXPIRED);
  const { now } = phone.clock;
  module.faults = { price: [setBack(0)], offer: [async (run) => ({ ...await setBack(0)(run), expiresAt: now + 20 * SECOND })] };
  routes[PRICE] = () => setBack(0)(answer);
  const [payment, quote, trade] = [await review(), await ask(), await price()];
  phone.clock.now += 20 * SECOND;
  await assert.rejects(client.receive(quote), EXPIRED);
  phone.clock.now += 40 * SECOND;
  await assert.rejects(client.send(payment), EXPIRED);
  phone.clock.now += MINUTE;
  await assert.rejects(client.convert(trade), EXPIRED);
  assert.equal(posts(), 0);
});

both("a price is over when the phone's clock is set ahead or the phone has slept, and the next one is right", async (options, t) => {
  const phone = phoneOf(t);
  const passes = [
    () => { phone.ahead += HOUR; },
    () => { phone.clock.now += HOUR; phone.slept += HOUR; },
  ];
  for (const pass of passes) {
    const { client, review, ask, price, posts } = appOn(phone, options);
    const [payment, quote, trade] = [await review(), await ask(), await price()];
    pass();
    await assert.rejects(client.send(payment), EXPIRED);
    await assert.rejects(client.receive(quote), EXPIRED);
    await assert.rejects(client.convert(trade), EXPIRED);
    assert.equal(posts(), 0);
    const next = await review();
    assert.equal(next.expiresAt, Date.now() + MINUTE);
    assert.equal((await client.send(next)).status, "completed");
  }
});

both("a start without an answer keeps its own time when the phone's clock is set", async (options, t) => {
  const phone = phoneOf(t);
  for (const set of [HOUR, -HOUR]) {
    phone.ahead = 0;
    const { client, module, routes, review, price } = appOn(phone, options);
    const [late, never, trade] = [await review(), await review(), await price()];
    module.faults.start = ["late", "unsent"];
    routes[START] = lost();
    for (const payment of [late, never]) assert.equal((await client.send(payment)).status, "uncertain");
    assert.equal((await client.convert(trade)).phase, "uncertain");
    phone.ahead = set;
    // It may still begin, so nothing here may be paid or switched another way.
    for (const payment of [late, never]) assert.equal(await shown(client, payment), "uncertain");
    assert.equal((await client.getConversion(trade.id)).phase, "uncertain");
    module.arrive();
    assert.equal((await client.send(late)).status, "completed");
    phone.clock.now += 2 * MINUTE;
    assert.equal(await shown(client, never), "failed");
    phone.clock.now += MINUTE;
    assert.equal((await client.getConversion(trade.id)).phase, "returned");
  }
});

both("a phone that sleeps calls no start over before it has been awake for as long as one can take", async (options, t) => {
  const phone = phoneOf(t);
  const { client, module, routes, review, price } = appOn(phone, options);
  const [payment, trade] = [await review(), await price()];
  module.faults.start = ["unsent"];
  routes[START] = lost();
  await client.send(payment);
  await client.convert(trade);
  phone.clock.now += HOUR;
  phone.slept += HOUR;
  assert.equal(await shown(client, payment), "uncertain");
  assert.equal((await client.getConversion(trade.id)).phase, "uncertain");
  phone.clock.now += 3 * MINUTE;
  assert.equal(await shown(client, payment), "failed");
  assert.equal((await client.getConversion(trade.id)).phase, "returned");
});

test("a clock that counts parts of a millisecond makes whole ones", async () => {
  const module = new AssetModule({ now: NOW });
  module.tellsTime = true;
  const { client } = assetWallet(module.routes, { clock: { now: NOW - HOUR + 0.75 } });
  const review = await client.prepareSend({ request: module.invoice().bolt11 });
  assert.equal(review.expiresAt, NOW - HOUR + MINUTE);
});

test("where there is no steady clock the device's own has to do", async (t) => {
  const phone = phoneOf(t);
  const steady = Object.getOwnPropertyDescriptor(globalThis, "performance");
  const { client, review, ask } = appOn(phone, { transport: "host" });
  try {
    delete globalThis.performance;
    const [payment, quote] = [await review(), await ask()];
    phone.clock.now += MINUTE - 1;
    assert.equal((await client.send(payment)).status, "completed");
    phone.clock.now += 1;
    await assert.rejects(client.receive(quote), EXPIRED);
  } finally {
    Object.defineProperty(globalThis, "performance", steady);
  }
});

// Between two starts of the app.

both("after a restart the wallet's word counts, whatever the phone's clock was set to", async (options, t) => {
  const phone = phoneOf(t);
  for (const set of [HOUR, -HOUR]) {
    phone.ahead = 0;
    const store = appStore();
    const { client, module, review, ask, price } = appOn(phone, { ...options, store });
    const [made, late, unsent] = [await review(), await review(), await review()];
    const [quote, trade] = [await ask(), await price()];
    module.faults.start = ["unanswered", "late"];
    module.faults.look = ["unsent"];
    assert.equal((await client.send(made)).status, "uncertain");
    assert.equal((await client.send(late)).status, "uncertain");
    phone.ahead = set;
    const next = appOn(phone, { ...options, store, module });
    // What an app has kept of before starts nothing, and is answered with what became of it.
    assert.equal((await next.client.send(made)).status, "completed");
    for (const review of [late, unsent]) await assert.rejects(next.client.send(review), { code: "INVALID_REVIEW" });
    await assert.rejects(next.client.receive(quote), { code: "INVALID_REVIEW" });
    await assert.rejects(next.client.convert(trade), { code: "INVALID_REVIEW" });
    assert.equal(next.posts(), 0);
    module.arrive();
    assert.equal(await shown(next.client, late), "completed");
    assert.equal((await next.client.send(late)).status, "completed");
  }
});

// The daemon repeats what it has answered to a key, for a day.

/** A route behind the daemon, which keeps the first answer to a key. The first one gets lost on the way, where `loses` says so. */
function repeating(route, { loses = true } = {}) {
  const kept = new Map();
  return async (body, query) => {
    if (!body) return route(body, query);
    const known = kept.has(body.quoteId);
    if (!known) kept.set(body.quoteId, await route(body));
    return loses && !known ? lost() : structuredClone(kept.get(body.quoteId));
  };
}

both("no price is good for longer by an answer that is repeated", async (options, t) => {
  const phone = phoneOf(t);
  for (const ahead of [0, -HOUR]) {
    phone.ahead = ahead;
    const { client, routes, ask, posts } = appOn(phone, options);
    routes[RECEIVE] = repeating(routes[RECEIVE]);
    const { now } = phone.clock;
    const [quote, other] = [await ask(), await ask()];
    for (const one of [quote, other]) await assert.rejects(client.receive(one), { name: "WalletError" });
    phone.clock.now += MINUTE - 1;
    // Ten minutes were left when the answer was made. That was a minute ago.
    assert.equal((await client.receive(quote)).expiresAt, now + 10 * MINUTE);
    phone.clock.now += 1;
    await assert.rejects(client.receive(other), EXPIRED);
    assert.equal(posts(), 3);
  }
});

both("a request that is over is not good by an answer of long ago", async (options, t) => {
  const phone = phoneOf(t);
  const { client, module, routes, ask } = appOn(phone, options);
  const answer = routes[RECEIVE];
  // Somebody has used the key before, and nobody here knows when.
  routes[RECEIVE] = async (body) => {
    phone.clock.now -= DAY;
    const old = await answer(body);
    phone.clock.now += DAY;
    module.invoiceOf(old.paymentHash).expiry = 600;
    return { ...old, expiresAt: old.now + 10 * MINUTE };
  };
  await assert.rejects(client.receive(await ask()), { name: "WalletError", code: "INVOICE_EXPIRED" });
});

both("an answer that is repeated does not say what time the wallet has now", async (options, t) => {
  const phone = phoneOf(t);
  for (const ahead of CLOCKS.filter((each) => each < 9 * MINUTE)) {
    phone.ahead = ahead;
    const { client, routes, ask, price } = appOn(phone, options);
    routes[RECEIVE] = repeating(routes[RECEIVE]);
    routes[START] = repeating(routes[START], { loses: false });
    const [quote, trade] = [await ask(), await price()];
    // The same switch, begun from another device a while ago.
    await routes[START]({ quoteId: trade.id });
    await assert.rejects(client.receive(quote), { name: "WalletError" });
    phone.clock.now += 50 * SECOND;
    for (const old of [() => client.receive(quote), () => client.convert(trade)]) {
      await old();
      assert.equal((await price()).expiresAt, trade.expiresAt);
      const { now } = phone.clock;
      routes[CHECK] = { can: false, reason: "PRIMARY_DAILY_LIMIT", retryAt: now + HOUR, now, warnings: [] };
      assert.equal((await client.canConvert(null)).retryAt, Date.now() + HOUR);
    }
  }
});
