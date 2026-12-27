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
