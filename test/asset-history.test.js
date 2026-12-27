import assert from "node:assert/strict";
import { NOW, appStore, asUnit, both, dollar, lost, settle } from "./asset-fixture.js";
import { AssetModule, numbered, payingWallet, said } from "./asset-module.js";

// The engine lists every payment, and the asset module's history says what each
// moved, a hundred rows at a time. The rest of it is read while a payment is
// listed that nobody has named yet.
const HISTORY = "/x/assets/history";
const NOT_KNOWN = { unit: "unknown", units: null };
/** A module with that many payments behind it, the last one a minute ago. Every third was received. */
function withPayments(count, module = new AssetModule()) {
  const before = module.rows.length;
  for (let i = 1; i <= count; i++) {
    const at = NOW - (count - i + 1) * 60000;
    const [paymentHash, id] = ["c0", "d0"].map((start) => numbered(before + i, start));
    const [kind, direction] = i % 3 ? ["send", "OUTGOING"] : ["receive", "INCOMING"];
    module.add({ id, kind, phase: "paid", at, updatedAt: at, units: String(1000 + i), sats: 1700 + i, paymentHash, description: `Payment ${i}`,
      ...(kind === "send" ? { quoteId: id, feeUnits: "6" } : {}) });
    module.payments.set(paymentHash, { paymentHash, direction, status: "COMPLETED", amountSats: 354, auxiliary: true, createdAt: at });
  }
  return module;
}
/** A payment the engine still lists and the module does not. */
function forget(module) {
  const paymentHash = "c1".repeat(32);
  const amounts = { amountSats: 354, auxiliary: true };
  module.payments.set(paymentHash, { paymentHash, direction: "OUTGOING", status: "COMPLETED", createdAt: NOW, ...amounts });
  return paymentHash;
}
const unnamed = ({ activity }) => activity.filter(({ asset }) => asset?.units == null).length;
/** The pages that were asked for since the last look. */
const pages = ({ calls }) => {
  const asked = calls.filter(({ path }) => path === HISTORY).map(({ query }) => query.before ?? "first");
  calls.length = 0;
  return asked;
};

both("payments older than the first page of the history show their units", async (options) => {
  const wallet = payingWallet({ ...options, module: withPayments(250) });
  const { client, module, calls } = wallet;
  const { activity } = await client.snapshot();
  assert.equal(activity.length, 250);
  assert.deepEqual(activity.map(({ asset, amountSats, description }) => [asset, amountSats, description]), module.rows.map((row) =>
    [{ unit: asUnit(dollar), units: row.units, feeUnits: row.feeUnits }, row.sats, row.description]));
  assert.deepEqual(calls.filter(({ path }) => path === HISTORY).map(({ query }) => query), [
    {}, { before: `after ${module.rows[99].id}`, limit: "100" }, { before: `after ${module.rows[199].id}`, limit: "100" },
  ]);
  // What is known is not read again.
  pages(wallet);
  assert.equal(unnamed(await client.snapshot()), 0);
  assert.deepEqual(pages(wallet), ["first"]);
});

both("the history is read on only for a payment nobody has named, and no further than to it", async (options) => {
  const store = appStore();
  const wallet = payingWallet({ ...options, store, module: withPayments(350) });
  const { client, module } = wallet;
  // The engine keeps fewer payments than the module.
  const listed = [...module.payments.values()].slice(-150);
  wallet.routes["/payments"] = () => listed;
  assert.equal(unnamed(await client.snapshot()), 0);
  assert.equal(pages(wallet).length, 2);
  // What the app has kept is known after a restart.
  const restarted = payingWallet({ ...options, store, module });
  restarted.routes["/payments"] = () => listed;
  assert.equal(unnamed(await restarted.client.snapshot()), 0);
  assert.deepEqual(pages(restarted), ["first"]);
});

both("a payment the history does not have is searched for once", async (options) => {
  const wallet = payingWallet({ ...options, module: withPayments(250) });
  const { client, module } = wallet;
  const forgotten = forget(module);
  const { activity } = await client.snapshot();
  const [{ paymentHash, asset }, ...others] = activity.filter((row) => row.asset.units === null);
  assert.deepEqual([paymentHash, asset, others], [forgotten, NOT_KNOWN, []]);
  assert.equal(pages(wallet).length, 3);
  await client.snapshot();
  assert.deepEqual(pages(wallet), ["first"]);
  // Nor is one the first page names, however it stands there.
  Object.assign(module.rows[0], { phase: "sending" });
  await client.snapshot();
  assert.deepEqual(pages(wallet), ["first"]);
});

both("no payment is lost or doubled when rows arrive between two pages", async (options) => {
  for (const cursor of ["by row", "by place"]) {
    const wallet = payingWallet({ ...options, module: withPayments(250) });
    const { client, module, routes } = wallet;
    const read = routes[HISTORY];
    routes[HISTORY] = async (body, query) => {
      let answer;
      if (cursor === "by row") answer = await read(body, query);
      else {
        const from = Number(query.before ?? 0);
        answer = { rows: structuredClone(module.rows.slice(from, from + 100)), next: from + 100 < module.rows.length ? String(from + 100) : null };
      }
      withPayments(7, module);
      return answer;
    };
    const { activity } = await client.snapshot();
    assert.equal(new Set(activity.map(({ id }) => id)).size, activity.length);
    assert.equal(unnamed({ activity }), 0, cursor);
    routes[HISTORY] = read;
    assert.equal(unnamed(await client.snapshot()), 0);
  }
});

both("a page that fails loses nothing that was read, and the next refresh reads on", async (options) => {
  for (const failure of [lost(), said("ASSETS_STARTING", 503)]) {
    const wallet = payingWallet({ ...options, module: withPayments(450) });
    const { client, routes } = wallet;
    const read = routes[HISTORY];
    let count = 0;
    routes[HISTORY] = (body, query) => (++count === 3 ? failure : read(body, query));
    const { activity, assetError } = await client.snapshot();
    assert.equal(activity.length, 450);
    assert.equal(unnamed({ activity }), 250);
    assert.equal(assetError, undefined);
    assert.equal(unnamed(await client.snapshot()), 0);
  }
});

both("a history of thousands is read to its end, and one without an end is not", async (options) => {
  const wallet = payingWallet({ ...options, module: withPayments(2000) });
  assert.equal(unnamed(await wallet.client.snapshot()), 0);
  assert.equal(pages(wallet).length, 20);
  let place = 0;
  for (const next of [() => `after ${++place}`, () => "the same", () => 5, () => ({}), () => undefined]) {
    const { client, module, routes, calls } = payingWallet({ ...options, module: withPayments(3) });
    forget(module);
    routes[HISTORY] = () => ({ rows: structuredClone(module.rows), next: next() });
    assert.equal(unnamed(await client.snapshot()), 1);
    const read = pages({ calls }).length;
    assert.equal(read <= 21, true, `${read} pages`);
  }
});

both("pages that do not come hold a refresh up no longer than the rest of the asset part", async (options, t) => {
  const { client, routes, clock } = payingWallet({ ...options, module: withPayments(250) });
  const read = routes[HISTORY];
  let go;
  routes[HISTORY] = (body, query) => (query.before ? new Promise((resolve) => { go = () => resolve(read(body, query)); }) : read(body, query));
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const refresh = client.snapshot();
  await settle();
  t.mock.timers.tick(5000);
  const { activity } = await refresh;
  assert.deepEqual([activity.length, unnamed({ activity })], [250, 150]);
  t.mock.timers.reset();
  // They count once they are here.
  assert.equal(typeof go, "function");
  go();
  await settle();
  go();
  await settle();
  clock.now += 1000;
  assert.equal(unnamed(await client.snapshot()), 0);
});

both("a request in units is no bitcoin request while the history does not answer", async (options) => {
  const { client, module, routes } = payingWallet(options);
  const own = await client.receive(await client.quoteReceive({ amountUnits: "1250" }));
  // Another app of the same wallet asks for units too.
  const other = payingWallet({ ...options, module });
  const theirs = await other.client.receive(await other.client.quoteReceive({ amountUnits: "600" }));
  const read = routes[HISTORY];
  routes[HISTORY] = lost();
  const requests = async () => new Map((await client.snapshot()).activity.map((row) => [row.paymentHash, [row.kind, row.asset]]));
  let rows = await requests();
  assert.deepEqual(rows.get(own.paymentHash), ["request", { unit: asUnit(dollar), units: "1250", feeUnits: "0" }]);
  assert.deepEqual(rows.get(theirs.paymentHash), ["request", NOT_KNOWN]);
  routes[HISTORY] = read;
  rows = await requests();
  assert.deepEqual(rows.get(theirs.paymentHash), ["request", { unit: asUnit(dollar), units: "600", feeUnits: "0" }]);
  // It has been named once, so it keeps its units.
  routes[HISTORY] = lost();
  assert.deepEqual((await requests()).get(theirs.paymentHash), ["request", { unit: asUnit(dollar), units: "600", feeUnits: "0" }]);
  // A wallet that holds bitcoin asks for bitcoin.
  module.unit = "bitcoin";
  const { paymentHash } = module.invoice({ sats: 700, own: true });
  assert.deepEqual((await requests()).get(paymentHash), ["request", undefined]);
});

both("a payment that has ended behind the first page shows what it took in the end", async (options) => {
  const wallet = payingWallet({ ...options, module: withPayments(1) });
  const { client, module } = wallet;
  const [row] = module.rows;
  const payment = module.payments.get(row.paymentHash);
  row.phase = "sending";
  payment.status = "PENDING";
  assert.equal((await client.snapshot()).activity[0].status, "pending");
  // Its way took a smaller fee than its price allowed.
  Object.assign(row, { phase: "paid", feeUnits: "2", updatedAt: NOW });
  payment.status = "COMPLETED";
  withPayments(150, module);
  pages(wallet);
  const { activity } = await client.snapshot();
  const { status, asset } = activity.find(({ paymentHash }) => paymentHash === row.paymentHash);
  assert.deepEqual([status, asset.units, asset.feeUnits], ["completed", row.units, "2"]);
  assert.equal(pages(wallet).length, 2);
});

both("a payment that the history knows as a failed try alone shows no units, and is searched for once", async (options) => {
  const wallet = payingWallet(options);
  const { client, module } = wallet;
  const { bolt11, paymentHash } = module.invoice();
  module.ends = "failed";
  await client.send(await client.prepareSend({ request: bolt11 }));
  const shown = async () => {
    const { status, asset } = (await client.snapshot()).activity.find((row) => row.paymentHash === paymentHash);
    return [status, asset];
  };
  // It was made past the module.
  module.payments.get(paymentHash).status = "COMPLETED";
  assert.deepEqual(await shown(), ["completed", NOT_KNOWN]);
  withPayments(250, module);
  pages(wallet);
  for (const read of [3, 1]) {
    assert.deepEqual(await shown(), ["completed", NOT_KNOWN]);
    assert.equal(pages(wallet).length, read);
  }
});

both("a payment that has ended is not under way again behind the first page, whatever the clock said", async (options) => {
  const wallet = payingWallet({ ...options, module: withPayments(1) });
  const { client, module } = wallet;
  const [row] = module.rows;
  const payment = module.payments.get(row.paymentHash);
  row.phase = "sending";
  payment.status = "PENDING";
  assert.equal((await client.snapshot()).activity[0].status, "pending");
  // The clock of the wallet's machine is set back before it fails.
  Object.assign(row, { phase: "failed", updatedAt: row.updatedAt - 600000 });
  payment.status = "FAILED";
  withPayments(150, module);
  for (const read of [2, 1]) {
    pages(wallet);
    const { activity } = await client.snapshot();
    assert.equal(activity.find(({ paymentHash }) => paymentHash === row.paymentHash).status, "failed");
    assert.equal(pages(wallet).length, read);
  }
});

both("a request behind the first page runs out, and shows what came when it was paid after all", async (options) => {
  const wallet = payingWallet(options);
  const { client, module, clock } = wallet;
  const { paymentHash } = await client.receive(await client.quoteReceive({ amountUnits: "1250" }));
  withPayments(150, module);
  const shown = async () => {
    const { status, asset } = (await client.snapshot()).activity.find((row) => row.paymentHash === paymentHash);
    return [status, asset.units];
  };
  assert.deepEqual(await shown(), ["pending", "1250"]);
  clock.now += 11 * 60000;
  assert.deepEqual(await shown(), ["expired", "1250"]);
  // Nothing more is asked of one that is over.
  pages(wallet);
  assert.deepEqual(await shown(), ["expired", "1250"]);
  assert.deepEqual(pages(wallet), ["first"]);
  module.pay(paymentHash, "1240");
  assert.deepEqual(await shown(), ["completed", "1240"]);
});

/** An app that has just started on a wallet with old requests: two in units, one in bitcoin, and that many payments since. */
async function withOldRequests(count, options) {
  const module = new AssetModule();
  const { client, clock } = payingWallet({ ...options, module });
  clock.now = NOW - 1000 * 60000;
  const hashes = [];
  for (const amountUnits of ["1250", "600"]) hashes.push((await client.receive(await client.quoteReceive({ amountUnits }))).paymentHash);
  hashes.push(module.invoice({ sats: 700, own: true, expiry: 600 }).paymentHash);
  clock.now = NOW;
  const wallet = payingWallet({ ...options, module: withPayments(count, module) });
  // The engine keeps its invoices longer than its payments.
  wallet.routes["/payments"] = [];
  const units = async () => {
    const rows = new Map((await wallet.client.snapshot()).activity.map((row) => [row.paymentHash, row]));
    return hashes.map((hash) => rows.get(hash)).map(({ kind, status, asset }) => [kind, status, asset?.units]);
  };
  return { ...wallet, units };
}
const [EXPIRED, IN_UNITS] = [["request", "expired"], ["1250", "600", undefined]];

both("an old request is shown in the unit it was made in, however far back the history names it", async (options) => {
  for (const count of [50, 98, 99, 250]) {
    const wallet = await withOldRequests(count, options);
    assert.deepEqual(await wallet.units(), IN_UNITS.map((units) => [...EXPIRED, units]), `${count} payments since`);
    assert.equal(pages(wallet).length, Math.ceil((count + 2) / 100));
    // What no page names is bitcoin, and is not searched for again.
    assert.deepEqual(await wallet.units(), IN_UNITS.map((units) => [...EXPIRED, units]));
    assert.deepEqual(pages(wallet), ["first"]);
  }
});

both("nobody says that an old request is in bitcoin before the history was read to its end", async (options) => {
  for (const unit of [dollar, "bitcoin"]) {
    const wallet = await withOldRequests(250, options);
    wallet.module.unit = unit;
    const read = wallet.routes[HISTORY];
    wallet.routes[HISTORY] = (body, query) => (query.before === `after ${wallet.module.rows[199].id}` ? lost() : read(body, query));
    assert.deepEqual(await wallet.units(), [null, null, null].map((units) => [...EXPIRED, units]));
    wallet.routes[HISTORY] = read;
    assert.deepEqual(await wallet.units(), IN_UNITS.map((units) => [...EXPIRED, units]));
  }
});

both("an old request that is saved with the wallet is in bitcoin, and needs no search", async (options) => {
  const { client, module, clock } = payingWallet(options);
  module.unit = "bitcoin";
  clock.now = NOW - 1000 * 60000;
  const request = await client.receive(await client.quoteReceive({ amountSats: 700 }));
  clock.now = NOW;
  const wallet = payingWallet({ ...options, module: withPayments(250, module) });
  Object.assign(wallet.routes, { "/payments": [], "/receive/requests": { requests: [request] } });
  const { activity } = await wallet.client.snapshot();
  assert.deepEqual(activity.filter((row) => row.kind === "request").map((row) => [row.amountSats, row.asset]), [[700, undefined]]);
  assert.deepEqual(pages(wallet), ["first"]);
});

both("a request that is newer than the first page's last row needs no search", async (options) => {
  const wallet = payingWallet({ ...options, module: withPayments(250) });
  wallet.routes["/payments"] = [];
  wallet.module.unit = "bitcoin";
  const { paymentHash } = wallet.module.invoice({ sats: 700, own: true });
  const { activity } = await wallet.client.snapshot();
  assert.deepEqual(activity.filter((row) => row.kind === "request").map((row) => [row.paymentHash, row.asset]), [[paymentHash, undefined]]);
  assert.deepEqual(pages(wallet), ["first"]);
});

both("a request that is made while a refresh reads is not called one in bitcoin", async (options) => {
  for (const count of [0, 3]) {
    const module = withPayments(count);
    const [here, there] = [payingWallet({ ...options, module }), payingWallet({ ...options, module })];
    if (count) await there.client.receive(await there.client.quoteReceive({ amountUnits: "1250" }));
    module.clock.now += 900;
    const list = here.routes["/invoices"];
    let theirs;
    // Another device asks for units once the history was read, and before the list of invoices is.
    here.routes["/invoices"] = async () => {
      while (!here.asked(HISTORY).length) await settle();
      theirs ??= await there.client.receive(await there.client.quoteReceive({ amountUnits: "600" }));
      return list();
    };
    const asset = async () => (await here.client.snapshot()).activity.find(({ paymentHash }) => paymentHash === theirs.paymentHash).asset;
    assert.deepEqual(await asset(), NOT_KNOWN);
    assert.equal((await asset()).units, "600");
  }
});
