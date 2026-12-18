import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate as flush } from "node:timers/promises";
import { DemoWalletClient, WalletError } from "../dist/core/index.js";
import { createPaymentHistory, createPayments, isShareable } from "../dist/payments.js";

const address = "bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4";
// Public BOLT 11 example used by Chicory's held-request tests.
const invoice = "lnbc2500u1pvjluezsp5zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zygspp5qqqsyqcyq5rqwzqfqqqsyqcyq5rqwzqfqqqsyqcyq5rqwzqfqypqdq5xysxxatsyp3k7enxv4jsxqzpu9qrsgquk0rl77nj30yxdy8j9vdx85fkpmdla2087ne0xh8nhedh8w27kyke0lp53ut353s06fv3qfegext0eh0ymjpf39tuven09sam30g4vgpfna3rh";
const paymentHash = "0001020304050607080900010203040506070809000102030405060708090102";
const unified = "bitcoin:" + address + "?amount=0.0025&LIGHTNING=" + invoice.toUpperCase();

function fixture(overrides = {}) {
  const ctx = {
    client: new DemoWalletClient(), history: createPaymentHistory(), offlineScope: "wallet",
    now: Date.now, activity: () => [], isActive: () => true, directFunding: false,
    assertFresh() {},
    async run(work, { fresh } = {}) {
      if (fresh) this.assertFresh();
      return work();
    },
    ...overrides,
  };
  return { ctx, payments: createPayments(ctx) };
}

test("only this session's unchanged review can dispatch once", async () => {
  const { ctx, payments } = fixture();
  const review = await payments.prepareSend({ request: "demo", max: true });
  assert.throws(() => { review.totalSats = 1; }, TypeError);
  assert.throws(() => review.warnings.pop(), TypeError);
  await assert.rejects(payments.send({ ...review }), { code: "INVALID_REVIEW" });
  await assert.rejects(createPayments(ctx).send(review), { code: "INVALID_REVIEW" });
  const result = payments.send(review);
  await assert.rejects(payments.send(review), { code: "INVALID_REVIEW" });
  assert.equal((await result).payAll.debitMsat, review.debitMsat);
});

test("an expired payment or receive quote cannot dispatch, even while the session is fresh", async () => {
  const { ctx, payments } = fixture();
  const review = await payments.prepareSend({ request: "demo" });
  const quote = await payments.quoteReceive();
  ctx.now = () => Math.max(review.expiresAt, quote.expiresAt);
  await assert.rejects(payments.send(review), { code: "QUOTE_EXPIRED" });
  await assert.rejects(payments.receive(quote), { code: "QUOTE_EXPIRED" });
});

test("direct funding checks adapter support at review and again at dispatch", async () => {
  const { ctx, payments } = fixture();
  ctx.client.prepareSend = async () => ({ method: "direct-funding", expiresAt: Date.now() + 60000 });
  const input = { request: address, amountSats: 1000 };
  await assert.rejects(payments.prepareSend(input), { code: "DIRECT_FUNDING_UNAVAILABLE" });
  ctx.directFunding = true;
  const review = await payments.prepareSend(input);
  ctx.directFunding = false;
  await assert.rejects(payments.send(review), { code: "DIRECT_FUNDING_UNAVAILABLE" });
});

test("the same invoice inside a URI is held across wallets during and after a lost reply", async () => {
  const { ctx, payments } = fixture();
  const other = fixture({ history: ctx.history, offlineScope: "another" }).payments;
  const reply = Promise.withResolvers();
  let attempts = 0;
  ctx.client.send = async () => { attempts++; return reply.promise; };
  const review = await payments.prepareSend({ request: invoice });
  const concurrent = await payments.prepareSend({ request: unified });
  const attempt = payments.send(review);
  await assert.rejects(payments.send(concurrent), { code: "ALREADY_SUBMITTED" });
  await assert.rejects(other.prepareSend({ request: unified }), { code: "ALREADY_SUBMITTED" });
  reply.reject(new Error("No reply"));
  assert.equal((await attempt).status, "uncertain");
  ctx.activity = () => [{ kind: "sent", paymentHash, status: "failed", timestamp: 0 }];
  await assert.rejects(payments.prepareSend({ request: unified }), { code: "ALREADY_SUBMITTED" });
  await assert.rejects(other.prepareSend({ request: "lightning:" + invoice }), { code: "ALREADY_SUBMITTED" });
  assert.equal(attempts, 1);
  ctx.activity = () => [{ kind: "sent", paymentHash, status: "failed", timestamp: Date.now() }];
  await payments.prepareSend({ request: invoice });
});

test("a duplicate refusal holds the same invoice against the other wallet", async () => {
  const { ctx, payments } = fixture();
  const other = fixture({ history: ctx.history, offlineScope: "other" }).payments;
  ctx.client.send = async () => { throw new WalletError("Already funded.", "DUPLICATE_PAYMENT"); };
  await assert.rejects(payments.send(await payments.prepareSend({ request: unified })), { code: "DUPLICATE_PAYMENT" });
  await assert.rejects(other.prepareSend({ request: invoice }), { code: "ALREADY_SUBMITTED" });
});

test("a paid invoice stays blocked even if a subsequent read omits it", async () => {
  const { ctx, payments } = fixture();
  ctx.activity = () => [{ kind: "sent", status: "completed", paymentHash }];
  await assert.rejects(payments.prepareSend({ request: unified }), { code: "ALREADY_SUBMITTED" });
  ctx.activity = () => [];
  await assert.rejects(payments.prepareSend({ request: invoice }), { code: "ALREADY_SUBMITTED" });
});

test("a failed composite releases the address, a completed fixed request stays paid", async () => {
  const { ctx, payments } = fixture();
  const request = "bitcoin:" + address + "?amount=0.00001";
  ctx.client.send = async ({ id }) => ({ id, status: "pending", channelSend: { id: "record" } });
  await payments.send(await payments.prepareSend({ request }));
  const equivalent = { request: "bitcoin:" + address + "?label=A&amount=0.00001000" };
  await assert.rejects(payments.prepareSend(equivalent), { code: "ALREADY_SUBMITTED" });
  ctx.activity = () => [{ kind: "sent", status: "failed", channelSend: { id: "record" } }];
  ctx.client.send = async ({ id }) => ({ id, status: "completed" });
  await payments.send(await payments.prepareSend(equivalent));
  await assert.rejects(payments.prepareSend({ request }), { code: "ALREADY_SUBMITTED" });
  const plain = { request: address, amountSats: 1000 };
  await payments.send(await payments.prepareSend(plain));
  await payments.prepareSend(plain);
});

test("drain reviews are also bound to a session and cancellation is authoritative", async () => {
  const { ctx, payments } = fixture();
  const review = await payments.prepareDrain({ address });
  await assert.rejects(createPayments(ctx).send(review), { code: "INVALID_REVIEW" });
  assert.equal((await payments.cancelDrain(review.id)).phase, "cancelled");
  assert.equal((await payments.getDrain(review.id)).phase, "cancelled");
  await assert.rejects(payments.send(review), { code: "INVALID_REVIEW" });
});

test("a force-close request cannot silently turn into a cooperative drain", async () => {
  const input = { address, forceCloseChannelId: "08".repeat(32) };
  await assert.rejects(fixture().payments.prepareDrain(input), { code: "DRAIN_UNAVAILABLE" });
  const { payments } = fixture({
    client: { demo: false, async prepareDrain(target) {
      assert.deepEqual(target, input);
      return { method: "drain", expiresAt: Date.now() + 60000 };
    } },
  });
  await payments.prepareDrain(input);
});

const peer = "02" + "11".repeat(32);
const draft = { mode: "offline", id: "offline-request-01", amountSats: 500, description: "Coffee", peer };
function offlineFixture() {
  const entries = new Map();
  const offlineStore = {
    async load(scope) { return entries.get(scope) ?? null; },
    async save(scope, entry) { entries.set(scope, entry); },
    async clear(scope) { entries.delete(scope); },
  };
  const { ctx, payments } = fixture({ offlineStore });
  const calls = [];
  ctx.client.listPrimaries = async () => ({ primaries: [{ pubkey: peer }] });
  ctx.client.quoteReceive = async input => {
    calls.push(input);
    return { ...draft, expiresAt: Date.now() + 60000 };
  };
  return { ctx, payments, calls, entries };
}

test("offline issuance saves first, resumes the same reservation after restart and clears only on success", async () => {
  const { ctx, payments, calls, entries } = offlineFixture();
  ctx.client.receive = async () => {
    assert.deepEqual(entries.get("wallet"), draft);
    throw new WalletError("No reply", "RESULT_UNCERTAIN");
  };
  const quote = await payments.quoteReceive({ mode: "offline", amountSats: 500, description: "Coffee" });
  await assert.rejects(payments.receive(quote), { code: "RESULT_UNCERTAIN" });
  await assert.rejects(payments.receive(quote), { code: "INVALID_REVIEW" });
  const resumed = createPayments(ctx);
  await assert.rejects(resumed.quoteReceive({ mode: "offline", amountSats: 999 }), { code: "OFFLINE_REQUEST_PENDING" });
  const retry = await resumed.quoteReceive({ mode: "offline" });
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[1], { mode: "offline", amountSats: 500, description: "Coffee", peer, requestId: draft.id });
  ctx.client.receive = async () => ({ ...draft, offlineReceive: true });
  await resumed.receive(retry);
  assert.equal(entries.size, 0);
});

test("an already issued, expired offline request no longer blocks new drafts", async () => {
  const { ctx, payments, entries } = offlineFixture();
  entries.set("wallet", draft);
  ctx.client.receive = async () => { throw new WalletError("Expired", "INVOICE_EXPIRED"); };
  const retry = await payments.quoteReceive({ mode: "offline" });
  await assert.rejects(payments.receive(retry), { code: "INVOICE_EXPIRED" });
  assert.equal(entries.size, 0);
});

test("unavailable storage, removed peers, failed writes and late stale state stop offline issuance", async () => {
  const input = { mode: "offline", amountSats: 500 };
  await assert.rejects(fixture().payments.quoteReceive(input), { code: "RECEIVE_UNAVAILABLE" });
  const { ctx, payments, calls, entries } = offlineFixture();
  entries.set("wallet", { ...draft, id: "" });
  await assert.rejects(payments.quoteReceive(input), { code: "INVALID_OFFLINE_DRAFT" });
  entries.set("wallet", draft);
  ctx.client.listPrimaries = async () => ({ primaries: [] });
  await assert.rejects(payments.quoteReceive(input), { code: "OFFLINE_PEER_REMOVED" });
  assert.equal(calls.length, 0);
  entries.clear();
  let attempts = 0;
  ctx.client.receive = async () => { attempts++; };
  ctx.offlineStore.save = async () => { throw new Error("Failed write"); };
  await assert.rejects(payments.receive(await payments.quoteReceive(input)), /Failed write/);
  ctx.offlineStore.save = async () => { ctx.assertFresh = () => { throw new Error("Stale"); }; };
  await assert.rejects(payments.receive(await payments.quoteReceive(input)), /Stale/);
  assert.equal(attempts, 0);
});

test("a receive watcher pauses, does not overlap, stops at settlement and drops late replies", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { ctx, payments } = fixture();
  const quote = await payments.quoteReceive({ amountSats: 500 });
  await assert.rejects(createPayments(ctx).receive(quote), { code: "INVALID_REVIEW" });
  const request = await payments.receive(quote);
  assert.equal(isShareable(request), true);
  assert.equal(isShareable({ ...request, bitcoinTracking: "ambiguous" }), false);
  assert.equal(isShareable(request, { phase: "partial" }), false);
  assert.equal(isShareable({ ...request, expiresAt: 0 }), false);
  let active = false;
  ctx.isActive = () => active;
  let reads = 0;
  const pending = Promise.withResolvers();
  ctx.client.getReceiveStatus = async () => ++reads === 1 ? pending.promise : { phase: "completed" };
  const phases = [];
  const observe = () => payments.watchReceive(request, status => phases.push(status.phase));
  observe();
  assert.equal(reads, 0);
  active = true;
  t.mock.timers.tick(2000);
  t.mock.timers.tick(10000);
  assert.equal(reads, 1);
  pending.resolve({ phase: "waiting" });
  await flush();
  t.mock.timers.tick(2000);
  await flush();
  t.mock.timers.tick(2000);
  assert.equal(reads, 2);
  const stop = observe();
  stop();
  observe();
  payments.dispose();
  await flush();
  assert.deepEqual(phases, ["waiting", "completed"]);
});
