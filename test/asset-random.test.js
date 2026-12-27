import assert from "node:assert/strict";
import test from "node:test";
import { appStore, dollar, gold } from "./asset-fixture.js";
import { AssetModule, numbered, payingWallet } from "./asset-module.js";

// Payments and requests at random, by two apps on one wallet, while requests
// get lost, come late or go unanswered, either side restarts, the price moves,
// and the wallet holds now one unit and now another. An app may not know how a
// payment stands. What it says must be true, then and later, also where the
// clock of its phone is off and is set to another time at any moment.
const ROUNDS = Number(process.env.ROUNDS ?? 40);
const FIRST = Number(process.env.SEED ?? 1);
const STEPS = 80;
const STATUS = {
  sending: "pending", uncertain: "uncertain", paid: "completed", failed: "failed", waiting: "pending", expired: "expired", lost: "failed",
};
const PHASE = { PENDING: "sending", COMPLETED: "paid", FAILED: "failed" };
const MINUTE = 60000;
const isOut = (row) => !!row && row.phase !== "failed";

/** One that pays every start that comes in time, also of a quote or an invoice it has paid. */
class CarelessModule extends AssetModule {
  before() {}
  start(body) {
    const row = this.rows.find(({ quoteId }) => quoteId === body.quoteId);
    if (row) row.quoteId = "seen";
    return super.start(body);
  }
}

class World {
  constructor(seed, { careless = false, clocks = false } = {}) {
    this.seed = seed;
    this.state = seed * 7919 + 1;
    this.careless = careless;
    /** Whether the phones have clocks of their own. */
    this.clocks = clocks;
    const module = new (careless ? CarelessModule : AssetModule)({ now: 1788600000000 });
    // Prices and holdings of all sizes, up to more units than a number can count.
    const [units, sats, holds] = this.pick([
      [3n, 5n, 10n ** 9n], [1n, 997n, 10n ** 7n + 1n], [1000003n, 7n, 10n ** 16n + 1n], [9999991n, 1n, 2n ** 62n],
    ]);
    module.price = { units, sats };
    module.holds = this.pick([20000, MINUTE, MINUTE, 10 * MINUTE]);
    module.units = module.room = this.held = holds;
    module.page = this.pick([100, 12, 5]);
    module.tellsTime = clocks;
    /** The clock is set right once in a while. */
    this.setBack = this.below(80);
    this.wasSet = 0;
    this.module = module;
    this.strangers = 0;
    this.invoices = [];
    /** The quotes an app has called over. None of them may pay after that. */
    this.over = new Set();
    /** How often a payment ended each way, for the test to know that all of them came up. */
    this.ends = {};
    this.apps = (careless ? [0] : [0, 1]).map(() => ({ store: appStore(), reviews: [], quotes: [], requests: [] }));
    for (const app of this.apps) this.open(app);
  }
  below(limit) {
    this.state = (this.state * 48271) % 2147483647;
    return this.state % limit;
  }
  pick(list) {
    return list[this.below(list.length)];
  }
  /** One of the last few, which an app is most likely to turn to. */
  recent(list) {
    return this.pick(this.below(4) ? list.slice(-2) : list);
  }
  chance(percent) {
    return this.below(100) < percent;
  }
  /** What an amount in sats is worth, about. */
  someUnits() {
    const { units, sats } = this.module.price;
    return String(BigInt(1 + this.below(99983)) * (units / sats + 1n));
  }
  /** Starts an app anew. It knows what it has stored, and the reviews on its screen. */
  open(app) {
    const { module } = this;
    const { client, calls } = payingWallet({ module, store: app.store, transport: this.pick(["host", "embedded"]) });
    if (this.clocks) {
      client._now = () => module.clock.now + (app.ahead ?? 0);
      client._steady = () => module.clock.now + this.wasSet;
    }
    Object.assign(app, { client, calls, own: new Set(), sent: new Map() });
  }
  fault(percent, ...routes) {
    const kinds = ["unanswered", "unsent", ...(routes.includes("start") ? ["late"] : [])];
    const next = () => (this.chance(percent) ? [this.pick(kinds), ...(this.chance(30) ? ["unsent"] : [])] : []);
    this.module.faults = Object.fromEntries(routes.map((route) => [route, next()]));
  }
  calm() {
    this.module.faults = {};
  }
  get told() {
    return Object.values(this.module.faults).every(({ length }) => !length);
  }
  /** How an invoice stands: its payment in bitcoin where there is one, or the newest in units. */
  phase(paymentHash) {
    const { status, auxiliary } = this.module.payments.get(paymentHash) ?? {};
    return status && !auxiliary ? PHASE[status] : this.module.sent(paymentHash)?.phase;
  }
  /** Whether an app has asked for a payment by this quote. */
  posted(app, quoteId) {
    return app.calls.some(({ method, path, body }) => method === "POST" && path === "/x/assets/send" && body.quoteId === quoteId);
  }
  /**
   * What an app says of an invoice, against what is so. While the wallet does
   * not answer it can be behind, but not wrong about what it sent itself.
   */
  check(app, paymentHash, status, name, told) {
    const phase = this.phase(paymentHash);
    const context = `${name} says ${status} of one that is ${phase}, seed ${this.seed}`;
    if (status === "completed") assert.equal(phase, "paid", context);
    // One that is open behind the first page is asked after again once the engine says that it has ended.
    const behind = this.module.rows.findIndex((row) => row.paymentHash === paymentHash) >= this.module.page;
    if (told && status === "pending") assert.equal(phase === "sending" || (behind && phase === "uncertain"), true, context);
    if (status !== "failed") return;
    if (told) assert.equal([undefined, "failed"].includes(phase), true, context);
    for (const [quoteId, hash] of app.sent) if (hash === paymentHash) this.over.add(quoteId);
  }
  /** An invoice is paid once, and never by a quote that was called over. */
  settled() {
    const { module } = this;
    const out = module.rows.filter((row) => row.kind === "send" && isOut(row));
    assert.equal(new Set(module.paid).size, module.paid.length, `an invoice was paid twice, seed ${this.seed}`);
    for (const { id } of out) assert.equal(this.over.has(id), false, `paid after it was called over, seed ${this.seed}`);
    let units = this.held;
    for (const row of module.rows) {
      if (row.kind === "send" && isOut(row)) units -= BigInt(row.units) + BigInt(row.feeUnits);
      if (row.kind === "receive" && row.phase === "paid") units += BigInt(row.units);
    }
    assert.equal(module.units, units, `seed ${this.seed}`);
  }

  async review(app) {
    const { module, invoices } = this;
    // What failed on one device is tried again, there or on the other one.
    const failed = invoices.filter(({ paymentHash }) => this.phase(paymentHash) === "failed");
    const again = failed.length && this.chance(60) ? this.recent(failed) : null;
    if (!again && (!invoices.length || this.chance(60))) {
      const msat = this.chance(25) ? null : BigInt(1 + this.below(99983)) * 10n ** BigInt(this.below(4));
      invoices.push(module.invoice({ msat, expiry: this.pick([30, 3600, 3600]), description: `Invoice ${invoices.length}` }));
    }
    const { bolt11, msat } = again ?? this.recent(invoices);
    const typed = module.unit === "bitcoin" ? { amountSats: 1 + this.below(99983) } : { amountUnits: this.someUnits() };
    this.fault(10, "state", "price", "known");
    try {
      const review = await app.client.prepareSend({ request: bolt11, ...(msat === null ? typed : {}) });
      assert.equal(!review.unit, module.unit === "bitcoin");
      if (review.unit) assert.equal(BigInt(review.units) + BigInt(review.feeUnits), BigInt(review.totalUnits));
      app.reviews.push(review);
      app.own.add(review.id);
    } catch (error) {
      assert.equal(error.name, "WalletError", error.stack);
    }
    this.calm();
    if (!again || !app.own.size) return;
    if (this.chance(60)) module.ends = "paid";
    await this.send(app, app.reviews[app.reviews.length - 1]);
  }
  async send(app, review = this.recent(app.reviews)) {
    if (!review) return;
    const { client } = app;
    const { id } = review;
    const { paymentHash } = this.module.invoices.get(review.destination);
    const first = app.own.delete(id) && !!review.unit;
    this.fault(40, "start", "look", "known");
    const { told } = this;
    const taps = await Promise.allSettled(this.chance(25) ? [client.send(review), client.send(review)] : [client.send(review)]);
    this.calm();
    for (const { status, value, reason } of taps) {
      if (status === "rejected") {
        assert.equal(reason.name, "WalletError", reason.stack);
        const row = this.module.rows.find(({ quoteId }) => quoteId === id);
        assert.equal(isOut(row), false, `${reason.code} for a payment that was made, seed ${this.seed}`);
        if (this.posted(app, id)) this.over.add(id);
        continue;
      }
      app.sent.set(id, paymentHash);
      assert.equal(value.paymentHash, paymentHash);
      // A review that failed stays so while another app pays its invoice.
      this.check(app, paymentHash, value.status, "send", told && value.status !== "failed");
      const { units, feeUnits, unit } = this.module.sent(paymentHash) ?? {};
      if (review.unit && value.status === "completed")
        assert.deepEqual([value.asset.units, value.asset.feeUnits, value.asset.unit.assetId], [units, feeUnits, unit.assetId]);
      this.ends[value.status] = (this.ends[value.status] ?? 0) + 1;
    }
    // Two taps on a review that was not sent before are one payment.
    if (taps.length === 2 && first) assert.deepEqual(taps[0].value, taps[1].value);
  }
  async refresh(app, faulty = true) {
    this.calm();
    if (faulty) this.fault(this.pick([25, 25, 25, 100]), "state", "history", "look");
    const { told } = this;
    const { activity } = await app.client.snapshot();
    this.calm();
    assert.equal(new Set(activity.map(({ id }) => id)).size, activity.length);
    for (const { kind, paymentHash, status, asset } of activity) {
      if (kind === "sent") this.check(app, paymentHash, status, "activity", told);
      // Units that were paid or came are those the module has counted, or none are shown.
      if (status !== "completed" || asset?.units == null) continue;
      const row = kind === "sent" ? this.module.sent(paymentHash) : this.module.asked(paymentHash);
      assert.deepEqual([["paid", "lost"].includes(row.phase), asset.units], [true, row.units], `seed ${this.seed}`);
    }
    return activity;
  }
  async ask(app) {
    const { module } = this;
    this.fault(20, "state", "offer");
    try {
      app.quotes.push(await app.client.quoteReceive({ amountUnits: this.someUnits() }));
    } catch (error) {
      assert.equal(error.name, "WalletError", error.stack);
    }
    const quote = this.recent(app.quotes);
    if (!quote) return;
    this.fault(30, "ask");
    try {
      const request = await app.client.receive(quote);
      const row = module.asked(quote.id);
      assert.deepEqual([request.paymentHash, request.units, request.amountSats], [row.paymentHash, quote.units, row.sats]);
      app.requests.push(request);
    } catch (error) {
      assert.equal(error.name, "WalletError", error.stack);
    }
    this.calm();
  }
  async follow(app) {
    const request = this.recent(app.requests);
    if (!request) return;
    const { phase, asset } = await app.client.getReceiveStatus(request);
    const row = this.module.asked(request.paymentHash);
    assert.equal(phase, { waiting: "waiting", expired: "waiting", paid: "completed", lost: "failed" }[row.phase]);
    if (phase === "completed") assert.equal(asset.units, row.units);
  }
  /** What happens without an app. */
  happen() {
    const { module } = this;
    module.clock.now += this.pick([0, 0, 0, 200, 500, 500, 3000, 3000, 3000, 20000, 90000, this.pick([1, 1, 1, 60]) * MINUTE]);
    const open = module.rows.filter((row) => row.kind === "send" && ["sending", "uncertain"].includes(row.phase));
    if (open.length && this.chance(40)) module.settle(this.pick(open), this.pick(["paid", "failed", "uncertain", "sending"]));
    // A request can be on its way for as long as its price holds, and longer.
    if (module.late.length && this.chance(40)) module.clock.now += this.pick([1, 2, 5]) * MINUTE;
    if (this.chance(25)) module.arrive();
    if (this.chance(5)) module.restart();
    if (this.chance(10)) module.price = { units: module.price.units + BigInt(this.below(3)), sats: module.price.sats };
    module.ends = this.pick(["paid", "sending", "uncertain", "failed"]);
    const [waiting, paid] = ["waiting", "paid"].map((phase) => module.rows.filter((row) => row.kind === "receive" && row.phase === phase));
    for (const row of waiting) module.expire(row);
    const payable = waiting.filter(({ phase }) => phase === "waiting");
    const taken = payable.filter(({ paymentHash }) => module.payments.has(paymentHash));
    if (payable.length && this.chance(40)) module[this.pick(["pay", "pay", "take"])](this.pick(payable).paymentHash);
    else if (paid.length + taken.length && this.chance(10)) module.takeBack(this.pick([...paid, ...taken]).paymentHash);
    // The engine's own payments end too.
    for (const payment of module.payments.values()) {
      if (payment.auxiliary || payment.status !== "PENDING" || !this.chance(30)) continue;
      payment.status = this.pick(["COMPLETED", "FAILED"]);
      if (payment.status === "FAILED") module.paid.splice(module.paid.indexOf(payment.paymentHash), 1);
    }
    // It holds another unit from now on.
    if (this.chance(4)) module.unit = this.pick([dollar, gold, "bitcoin"]);
    if (this.chance(3)) this.others(1);
    // Less than an app waits after a price has run out.
    if (this.setBack-- === 0) {
      module.clock.now -= 45000;
      this.wasSet += 45000;
    }
  }
  /** A phone's clock is set, and its app looks before anything else happens. */
  async setClock(app) {
    app.ahead = this.pick([0, 90, -90, 3600, -3600, 100000]) * 1000;
    await this.refresh(app);
    if (this.chance(50)) this.module.arrive();
  }
  async step() {
    const app = this.pick(this.apps);
    const act = this.pick([
      ...new Array(4).fill(() => this.review(app)), ...new Array(5).fill(() => this.send(app)), () => this.refresh(app), () => this.refresh(app),
      () => this.ask(app), () => this.follow(app), () => (this.careless ? this.send(app) : this.open(app)),
    ]);
    this.happen();
    await act();
    // Most often while a request is on its way, which is when it matters.
    if (this.clocks && this.chance(this.module.late.length ? 50 : 10)) await this.setClock(app);
    this.settled();
  }
  /** Pages full of payments that no app here made, so that the rows before them are off the first one. */
  others(pages) {
    const { module } = this;
    for (let i = pages * module.page; i > 0; i--) {
      const number = ++this.strangers;
      const [paymentHash, id] = ["c0", "d0"].map((start) => numbered(number, start));
      module.add({ id, quoteId: id, kind: "send", phase: "paid", units: "1", sats: 1, paymentHash, unit: dollar, assetId: dollar.assetId, description: "" });
      module.payments.set(paymentHash, { paymentHash, direction: "OUTGOING", status: "COMPLETED", amountSats: 354, auxiliary: true, createdAt: module.clock.now });
      this.held += 1n;
    }
  }
  /** Everything comes to its end, and every app says the same as the wallet. */
  async end() {
    const { module } = this;
    module.arrive();
    this.settled();
    // An invoice ends by its own text, so a phone that is behind shows an old request as open for that much longer.
    for (const app of this.apps) app.ahead = 0;
    this.ends.again = module.rows.filter((row) => row.phase === "failed" && this.phase(row.paymentHash) === "paid").length;
    for (const row of module.rows) if (["sending", "uncertain"].includes(row.phase)) module.settle(row, this.pick(["paid", "failed"]));
    for (const payment of module.payments.values()) if (payment.status === "PENDING") payment.status = "COMPLETED";
    module.clock.now += 60 * MINUTE;
    this.others(this.below(3));
    const fresh = { store: appStore() };
    this.open(fresh);
    for (const app of [...this.apps, fresh]) {
      await this.refresh(app, false);
      const rows = new Map((await this.refresh(app, false)).map((row) => [row.paymentHash, row]));
      const newest = new Map([...module.rows].reverse().map((row) => [row.paymentHash, row]));
      const inBitcoin = [...module.payments.values()].filter(({ auxiliary }) => !auxiliary);
      for (const { paymentHash, status: ended, amountSats } of inBitcoin) {
        const { status, asset, amountSats: shown } = rows.get(paymentHash);
        if (ended === "FAILED" && asset) continue;
        assert.deepEqual([status, asset, shown], [STATUS[PHASE[ended]], undefined, amountSats], `seed ${this.seed}`);
        newest.delete(paymentHash);
      }
      for (const row of newest.values()) {
        const { paymentHash, phase, units, feeUnits, sats, unit } = row;
        const { status, asset, amountSats } = rows.get(paymentHash);
        // One that was taken back behind the first page can still be shown as it was read before.
        if (phase === "lost" && module.rows.indexOf(row) >= module.page && status === "completed") continue;
        // Of two tries that failed either is shown, once the clock was set back.
        if (phase === "failed" && module.rows.some((other) => other !== row && other.paymentHash === paymentHash && other.units === asset.units)) continue;
        assert.deepEqual([status, asset.units, asset.feeUnits, asset.unit.assetId, amountSats],
          [STATUS[phase], units, feeUnits, unit.assetId, sats], `seed ${this.seed}`);
      }
      // What never began is over too.
      for (const [paymentHash, { status }] of rows)
        if (!module.payments.has(paymentHash) && !module.asked(paymentHash)) assert.equal(status, "failed", `seed ${this.seed}`);
    }
  }
}

async function run(options) {
  const ends = {};
  for (let seed = FIRST; seed < FIRST + ROUNDS; seed++) {
    const world = new World(seed, options);
    for (let i = 0; i < STEPS; i++) await world.step();
    await world.end();
    for (const [status, count] of Object.entries(world.ends)) ends[status] = (ends[status] ?? 0) + count;
  }
  // The runs are worth something only if payments end every way there is.
  for (const status of ["completed", "pending", "uncertain", "failed", "again"]) assert.equal(ends[status] > ROUNDS / 20, true, JSON.stringify(ends));
}
test("whatever gets lost and whoever restarts, an invoice is paid once and nothing untrue is said of it", () => run());
test("an app pays an invoice once by itself, whatever the wallet would let it do", () => run({ careless: true }));
test("nor is anything paid twice or said untruly where the clocks of the phones are off and get set", async () => {
  await run({ clocks: true });
  await run({ clocks: true, careless: true });
});
