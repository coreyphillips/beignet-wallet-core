import assert from "node:assert/strict";
import { appStore, both, dollar, gold, lost, settle } from "./asset-fixture.js";
import { AssetModule, numbered, payingWallet } from "./asset-module.js";

// An invoice whose first try failed here, and that another device pays at another price.
// `first` is how that try stood when this app looked last.
async function paidElsewhere(options, { ends = "paid", unit = dollar, seen = false, back = 0, first = "failed" } = {}) {
  const module = new AssetModule();
  const store = appStore();
  const invoice = module.invoice({ expiry: 30 * 24 * 3600 });
  const [here, there] = [payingWallet({ ...options, module, store }), payingWallet({ ...options, module })];
  const by = seen ? there : here;
  module.ends = first;
  await by.client.send(await by.client.prepareSend({ request: invoice.bolt11 }));
  const row = async ({ client }) => {
    const { status, asset } = (await client.snapshot()).activity.find(({ paymentHash }) => paymentHash === invoice.paymentHash);
    return [status, asset.unit.assetId, asset.units];
  };
  assert.deepEqual(await row(here), [{ sending: "pending" }[first] ?? first, dollar.assetId, "6000"]);
  if (first !== "failed") module.settle(module.rows[0], "failed");
  module.clock.now += back ? -back : 90000;
  Object.assign(module, { price: { units: 2n, sats: 5n }, ends, unit });
  const review = await there.client.prepareSend({ request: invoice.bolt11 });
  await there.client.send(review);
  return { module, store, invoice, here, there, row, started: () => payingWallet({ ...options, module, store }), said: [ends === "paid" ? "completed" : "pending", unit.assetId, review.units] };
}
function manyMore(module) {
  for (let i = 0; i < 100; i++) {
    const at = (module.clock.now += 60000);
    const [paymentHash, id] = ["c0", "d0"].map((start) => numbered(module.rows.length, start));
    module.add({ id, quoteId: id, kind: "send", phase: "paid", at, updatedAt: at, units: "1000", feeUnits: "6", sats: 1700, paymentHash, assetId: dollar.assetId, unit: dollar, description: "" });
    module.payments.set(paymentHash, { paymentHash, direction: "OUTGOING", status: "COMPLETED", amountSats: 354, auxiliary: true, createdAt: at });
  }
}
const ORDERS = [{}, { unit: gold }, { ends: "sending" }, { seen: true }];

both("a failed try lends its units to no other one, however many rows came since", async (options) => {
  for (const order of ORDERS) for (const looks of [true, false]) {
    const { module, here, row, started, said } = await paidElsewhere(options, order);
    if (looks) assert.deepEqual(await row(here), said);
    module.unit = dollar;
    manyMore(module);
    for (const wallet of [here, here, started()]) assert.deepEqual(await row(wallet), said);
  }
});

both("a failed try lends its units to no other one while the history does not answer", async (options) => {
  for (const order of ORDERS) {
    const { store, here, row, started, said } = await paidElsewhere(options, order);
    const read = here.routes["/x/assets/history"];
    here.routes["/x/assets/history"] = lost();
    assert.deepEqual(await row(here), [said[0], undefined, null]);
    assert.equal(store.rows().some(({ asset }) => asset?.units === "6000"), false);
    here.routes["/x/assets/history"] = read;
    for (const wallet of [here, started()]) assert.deepEqual(await row(wallet), said);
  }
});

both("nor does one that was last seen under way, when it failed after that", async (options) => {
  for (const first of ["sending", "uncertain"]) for (const seen of [true, false]) for (const many of [false, true]) {
    const { module, store, here, row, started, said } = await paidElsewhere(options, { first, seen });
    module.faults = { history: ["unanswered"], look: ["unanswered"] };
    assert.deepEqual(await row(here), ["completed", undefined, null]);
    module.faults = {};
    if (many) manyMore(module);
    for (const wallet of [here, started()]) assert.deepEqual(await row(wallet), said);
    assert.deepEqual(store.rows().filter(({ asset }) => asset.units === "6000"), []);
  }
});

both("a try that was last seen under way gives way to a later one that failed, however many rows are between them", async (options) => {
  const { module, invoice, here, there: { client }, row, said } = await paidElsewhere(options, { ends: "sending" });
  const [second] = module.rows;
  manyMore(module);
  assert.deepEqual(await row(here), said);
  module.settle(second, "failed");
  Object.assign(module, { price: { units: 1n, sats: 2n }, ends: "failed" });
  const third = await client.prepareSend({ request: invoice.bolt11 });
  await client.send(third);
  const failed = ["failed", dollar.assetId, third.units];
  assert.deepEqual(await row(here), failed);
  manyMore(module);
  for (let i = 0; i < 2; i++) assert.deepEqual(await row(here), failed);
});

both("a payment that began between two reads of a refresh is followed behind the first page like any other", async (options) => {
  const module = new AssetModule();
  const { bolt11, paymentHash } = module.invoice();
  const [here, there] = [payingWallet({ ...options, module }), payingWallet({ ...options, module })];
  const shown = async () => {
    const { status, asset } = (await here.client.snapshot()).activity.find((row) => row.paymentHash === paymentHash);
    return [status, asset.units];
  };
  module.ends = "sending";
  await there.client.send(await there.client.prepareSend({ request: bolt11 }));
  // The engine's list was read after the module's.
  const [row] = module.rows.splice(0);
  assert.deepEqual(await shown(), ["pending", null]);
  module.rows.unshift(row);
  assert.deepEqual(await shown(), ["pending", "6000"]);
  manyMore(module);
  module.settle(row, "paid");
  assert.deepEqual(await shown(), ["completed", "6000"]);
});

both("a failed try does not stand for one that began between the two reads of a refresh", async (options) => {
  for (const unit of [dollar, gold]) for (const seen of [true, false]) {
    const { module, here, row, started, said } = await paidElsewhere(options, { ends: "sending", unit, seen });
    // The engine's list was read after the module's, which knows the first try alone.
    const [second] = module.rows.splice(0, 1);
    for (const wallet of [here, started()]) assert.deepEqual(await row(wallet), ["pending", undefined, null]);
    module.rows.unshift(second);
    for (const wallet of [here, started()]) assert.deepEqual(await row(wallet), said);
  }
});

both("a try that is still out is not shown as the failed one before it, whatever the clock said", async (options) => {
  const { module, here, row, started, said } = await paidElsewhere(options, { ends: "sending", back: 45000 });
  for (const wallet of [here, started()]) assert.deepEqual(await row(wallet), said);
  module.settle(module.rows[0], "paid");
  for (const wallet of [here, started()]) assert.deepEqual(await row(wallet), ["completed", ...said.slice(1)]);
});

both("a payment in bitcoin is never shown in the units of a try that this app last saw under way", async (options) => {
  for (const own of [true, false]) for (const since of ["no answer", "many more"]) {
    const module = new AssetModule();
    const store = appStore();
    const invoice = module.invoice({ expiry: 30 * 24 * 3600 });
    const [here, there] = [payingWallet({ ...options, module, store }), payingWallet({ ...options, module })];
    const row = async ({ client }) => {
      const { status, asset } = (await client.snapshot()).activity.find(({ paymentHash }) => paymentHash === invoice.paymentHash);
      return [status, asset?.units];
    };
    module.ends = "sending";
    const { client } = own ? here : there;
    await client.send(await client.prepareSend({ request: invoice.bolt11 }));
    assert.deepEqual(await row(here), ["pending", "6000"]);
    module.settle(module.rows[0], "failed");
    await row(there);
    module.unit = "bitcoin";
    await there.client.send(await there.client.prepareSend({ request: invoice.bolt11 }));
    for (const payment of module.payments.values()) if (payment.status === "PENDING") payment.status = "COMPLETED";
    if (since === "many more") manyMore(module);
    else module.faults = { history: ["unanswered"], look: ["unanswered"] };
    for (const wallet of [here, here, payingWallet({ ...options, module, store })]) {
      assert.deepEqual(await row(wallet), ["completed", undefined], `${own ? "an own try" : "another app's"}, ${since}`);
      module.faults = {};
    }
  }
});

both("a try that a payment in bitcoin has followed is not under way for good, when that failed too", async (options) => {
  const module = new AssetModule();
  const { bolt11, paymentHash } = module.invoice({ expiry: 30 * 24 * 3600 });
  const [here, there] = [payingWallet({ ...options, module }), payingWallet({ ...options, module })];
  const status = async ({ client }) => (await client.snapshot()).activity.find((row) => row.paymentHash === paymentHash).status;
  const pay = async () => there.client.send(await there.client.prepareSend({ request: bolt11 }));
  module.ends = "sending";
  await pay();
  assert.equal(await status(here), "pending");
  module.settle(module.rows[0], "failed");
  await status(there);
  Object.assign(module, { unit: "bitcoin", ends: "failed" });
  await pay();
  manyMore(module);
  assert.equal(await status(here), "failed");
});

both("a try from here that another one has followed has failed, though nobody said so", async (options) => {
  for (const ends of ["failed", "sending"]) for (const since of ["nothing", "many more"]) {
    const module = new AssetModule();
    const invoice = module.invoice({ expiry: 30 * 24 * 3600 });
    const [here, there] = [payingWallet({ ...options, module }), payingWallet({ ...options, module })];
    module.ends = "sending";
    const first = await here.client.prepareSend({ request: invoice.bolt11 });
    assert.equal((await here.client.send(first)).status, "pending");
    module.settle(module.rows[0], "failed");
    module.clock.now += 90000;
    Object.assign(module, { price: { units: 2n, sats: 5n }, ends });
    const second = await there.client.prepareSend({ request: invoice.bolt11 });
    await there.client.send(second);
    if (since === "many more") manyMore(module);
    const order = `the other one ${ends}, ${since} since`;
    assert.equal((await here.client.send(first)).status, "failed", order);
    const { status, asset } = (await here.client.snapshot()).activity.find(({ paymentHash }) => paymentHash === invoice.paymentHash);
    if (ends === "sending") assert.deepEqual([status, asset.units], ["pending", second.units], order);
    else assert.equal(status, "failed", order);
    const next = here.client.prepareSend({ request: invoice.bolt11 });
    if (ends === "sending") await assert.rejects(next, { code: "ALREADY_PAID" }, order);
    else assert.equal((await next).unit.assetId, dollar.assetId, order);
  }
});

both("a try that never came in lends its units to no other one, whichever answer is heard last", async (options) => {
  for (const ends of ["paid", "sending"]) for (const failed of [false, true]) for (const late of [0, 200000]) {
    const module = new AssetModule();
    const store = appStore();
    const { bolt11, paymentHash } = module.invoice({ sats: null, expiry: 30 * 24 * 3600 });
    const [here, there] = [payingWallet({ ...options, module, store }), payingWallet({ ...options, module })];
    const pay = async (amountUnits, as) => {
      module.ends = as;
      await there.client.send(await there.client.prepareSend({ request: bolt11, amountUnits }));
    };
    const shown = ({ activity }) => {
      const { status, asset } = activity.find((row) => row.paymentHash === paymentHash);
      return [status, asset.units];
    };
    if (failed) await pay("9000", "failed");
    const review = await here.client.prepareSend({ request: bolt11, amountUnits: "6000" });
    const again = async () => { const { status, asset } = await here.client.send(review); return [status, asset.units]; };
    module.faults = { start: ["unsent"] };
    assert.deepEqual(await again(), ["uncertain", "6000"]);
    module.clock.now += late;
    // A refresh asks for this payment before the other device pays, and for the engine's list after that.
    const held = [];
    const wait = () => new Promise((resolve) => held.push(resolve));
    const list = here.routes["/payments"];
    here.routes["/payments"] = async () => wait().then(list);
    module.faults = { look: [async (run) => { const answer = run(); await wait(); return answer; }] };
    const refresh = here.client.snapshot();
    await settle();
    here.routes["/payments"] = list;
    await pay("4000", ends);
    assert.deepEqual(await again(), [ends === "paid" ? "completed" : "pending", "4000"]);
    module.settle(module.rows[0], "paid");
    for (const go of held) go();
    const [status, units] = shown(await refresh);
    assert.deepEqual([status, units === "6000"], ["completed", false], `the other one ${ends}`);
    assert.equal(store.rows().some(({ asset }) => asset?.units === "6000"), false);
    assert.deepEqual(await again(), ends === "sending" && late ? ["failed", "6000"] : ["completed", "4000"]);
    assert.deepEqual(shown(await here.client.snapshot()), ["completed", "4000"]);
  }
});

/**
 * Holds back what a wallet is answered on a route. `tell` has the answer say how
 * it stands now, unless it was told before, and `release` lets it go.
 */
function hold({ routes }, path) {
  const route = routes[path];
  const held = [];
  routes[path] = (...given) => new Promise((resolve) => held.push({ given, resolve }));
  const tell = () => held.forEach((each) => { each.answer ??= route(...each.given); });
  return {
    tell,
    async release() {
      routes[path] = route;
      tell();
      for (const { resolve, answer } of held) resolve(answer);
      await settle();
    },
  };
}
// How a payment ends, and whether what the module says of it first, in its history and by the
// payment hash, is from before that (0) or from when the next try was on its way (1).
const ENDS = [["paid again", 0, 0], ["paid again", 0, 1], ["paid again", 1, 0], ["paid again", 1, 1], ["paid", 0, 0], ["paid in bitcoin", 0, 0]];
// What the module answers when it is asked once more.
const AGAIN = { "how it ended": [], nothing: ["unanswered"], "no figures": [(run) => ({ ...run(), feeUnits: null })] };

both("a payment that ends while a refresh reads shows what it took, and not what a try before it would have", async (options) => {
  for (const by of ["here", "there", "there, after one from here that was lost"]) for (const [ends, ...told] of ENDS)
    for (const last of [0, 1, 2]) for (const [again, faults] of Object.entries(AGAIN)) {
      const order = JSON.stringify({ by, ends, told, last, again });
      const module = new AssetModule();
      const store = appStore();
      const { bolt11, paymentHash } = module.invoice({ sats: null, expiry: 24 * 3600 });
      const [here, there] = [payingWallet({ ...options, module, store }), payingWallet({ ...options, module })];
      const pay = async ({ client }, amountUnits, phase) => {
        module.ends = phase;
        await client.send(await client.prepareSend({ request: bolt11, amountUnits }));
      };
      const shown = ({ activity }) => {
        const { status, asset } = activity.find((row) => row.paymentHash === paymentHash);
        return [status, asset?.units];
      };
      if (by.includes("lost")) {
        module.faults.start = ["unsent"];
        await pay(here, "9000", "sending");
        // It cannot begin any more.
        module.clock.now += 200000;
        await here.client.snapshot();
      }
      await pay(by === "here" ? here : there, "6000", "sending");
      const held = ["/x/assets/history", "/x/assets/send", "/payments"].map((path) => hold(here, path));
      const tell = (time) => told.forEach((when, i) => when === time && held[i].tell());
      const refresh = here.client.snapshot();
      await settle();
      tell(0);
      module.settle(module.rows[0], ends === "paid" ? "paid" : "failed");
      if (ends === "paid again") await pay(there, "4000", "sending");
      tell(1);
      if (ends === "paid again") module.settle(module.rows[0], "paid");
      if (ends === "paid in bitcoin")
        module.payments.set(paymentHash, { ...module.payments.get(paymentHash), status: "COMPLETED", auxiliary: undefined });
      module.faults.look = [...faults];
      held.push(...held.splice(last, 1));
      for (const { release } of held) await release();
      const took = { "paid again": "4000", paid: "6000" }[ends];
      const known = ["completed", took && again !== "how it ended" ? null : took];
      assert.deepEqual(shown(await refresh), known, order);
      assert.deepEqual(store.rows().map((row) => [row.status, row.asset?.units]), [known], order);
      assert.deepEqual(shown(await here.client.snapshot()), ["completed", took], order);
    }
});

both("an invoice that was paid in bitcoin stays so, whatever the module says of a try of it in units", async (options) => {
  for (const by of ["here", "there"]) for (const phase of ["uncertain", "sending", "paid"]) {
    const module = new AssetModule();
    const store = appStore();
    const { bolt11, paymentHash } = module.invoice();
    const [here, there] = [payingWallet({ ...options, module, store }), payingWallet({ ...options, module })];
    const { client } = { here, there }[by];
    module.ends = "uncertain";
    const review = await client.prepareSend({ request: bolt11 });
    await client.send(review);
    await here.client.snapshot();
    // The engine never had a record of that try, so nothing there kept the invoice from being paid in bitcoin.
    module.payments.set(paymentHash, { ...module.payments.get(paymentHash), status: "COMPLETED", auxiliary: undefined });
    module.rows[0].phase = phase;
    for (const time of ["at first", "and later"]) {
      const { status, asset } = (await here.client.snapshot()).activity.find((row) => row.paymentHash === paymentHash);
      if (by === "here" && phase === "uncertain") assert.equal((await client.send(review)).status, phase, time);
      assert.deepEqual([[status, asset], ...store.rows().map((row) => [row.status, row.asset])], [["completed", undefined], ["completed", undefined]], `${by}, ${phase}, ${time}`);
    }
  }
});

both("the newest try is the one that was paid, also while the module says that it is on its way", async (options) => {
  for (const history of [[], ["unanswered"]]) for (const again of [false, true]) {
    const module = new AssetModule();
    const { bolt11, paymentHash } = module.invoice({ sats: null });
    const [here, there] = [payingWallet({ ...options, module }), payingWallet({ ...options, module })];
    module.ends = "sending";
    await here.client.send(await here.client.prepareSend({ request: bolt11, amountUnits: "6000" }));
    if (again) {
      module.settle(module.rows[0], "failed");
      await there.client.send(await there.client.prepareSend({ request: bolt11, amountUnits: "4000" }));
    }
    module.payments.get(paymentHash).status = "COMPLETED";
    module.faults.history = history;
    const { release } = hold(here, "/x/assets/send");
    const refresh = here.client.snapshot();
    await settle();
    await release();
    const { status, asset } = (await refresh).activity.find((row) => row.paymentHash === paymentHash);
    assert.deepEqual([status, asset.units], ["completed", again ? "4000" : "6000"], JSON.stringify({ history, again }));
  }
});

both("a payment that is on its way takes nothing from a try that has failed, or that may have", async (options) => {
  for (const [first, answers, auxiliary, expected] of [
    // In bitcoin, and then in units again.
    ["failed", true, undefined, ["pending", undefined]],
    ["sending", false, undefined, ["pending", undefined]],
    ["failed", false, true, ["pending", null]],
    // This is that try itself: the engine's list is from before it failed.
    ["failed", true, true, ["failed", "6000"]],
  ]) {
    const module = new AssetModule();
    const { bolt11, paymentHash } = module.invoice();
    const [here, there] = [payingWallet({ ...options, module }), payingWallet({ ...options, module })];
    module.ends = first;
    await there.client.send(await there.client.prepareSend({ request: bolt11 }));
    await here.client.snapshot();
    Object.assign(module.payments.get(paymentHash), { status: "PENDING", auxiliary });
    module.faults.history = answers ? [] : ["unanswered"];
    const { status, asset } = (await here.client.snapshot()).activity.find((row) => row.paymentHash === paymentHash);
    assert.deepEqual([status, asset?.units], expected, JSON.stringify({ first, answers, auxiliary }));
  }
});

both("a refresh asks once more only for what the engine calls paid and the module does not", async (options) => {
  const module = new AssetModule();
  const [here, there] = [payingWallet({ ...options, module }), payingWallet({ ...options, module })];
  const pay = async ({ client }, ends) => {
    module.ends = ends;
    await client.send(await client.prepareSend({ request: module.invoice().bolt11 }));
    return module.rows[0];
  };
  const open = [await pay(there, "sending"), await pay(there, "uncertain")];
  for (const by of [here, there]) await pay(by, "paid");
  // A try that failed, of an invoice that was then paid in bitcoin.
  const { paymentHash } = await pay(there, "failed");
  Object.assign(module.payments.get(paymentHash), { status: "COMPLETED", auxiliary: undefined });
  // The engine calls a request paid before its units are counted.
  module.take((await there.client.receive(await there.client.quoteReceive({ amountUnits: "1250" }))).paymentHash);
  const asked = () => here.asked("/x/assets/send").length;
  const before = asked();
  await here.client.snapshot();
  assert.equal(asked(), before);
  const { release } = hold(here, "/payments");
  const refresh = here.client.snapshot();
  await settle();
  for (const row of open) module.settle(row, "paid");
  module.faults.look = ["unanswered", async (run) => {
    await settle();
    return run();
  }];
  await release();
  const units = ({ activity }) => activity.filter((row) => open.some((each) => each.paymentHash === row.paymentHash)).map(({ asset }) => asset.units);
  // That one is not answered keeps nothing from the other.
  assert.deepEqual(units(await refresh).sort(), ["6000", null]);
  assert.equal(asked(), before + 2);
  assert.deepEqual(units(await here.client.snapshot()), ["6000", "6000"]);
  assert.equal(asked(), before + 2);
});
