import test from "node:test";
import assert from "node:assert/strict";
import { setImmediate as flush } from "node:timers/promises";
import { createWalletApp, embedded, host } from "@beignet/sdk";
import { demo } from "@beignet/sdk/demo";

function preview(options = {}) {
  return createWalletApp({ network: "regtest", adapter: demo(), pollIntervalMs: 0, ...options });
}

function intercept(hook) {
  const adapter = demo();
  return { ...adapter, async connect(...args) {
    const connection = await adapter.connect(...args);
    const close = connection.close;
    hook(connection);
    if (connection.close !== close) {
      const injected = connection.close;
      connection.close = async () => { await injected(); await close(); };
    }
    return connection;
  } };
}

function memory() {
  const data = new Map();
  return { load: key => data.get(key) ?? null, save(key, value) { data.set(key, value); } };
}

test("demo selection is explicit, network specific, resumable and never replaced on missing data", async () => {
  const sessionStore = memory();
  const app = preview({ sessionStore });
  assert.deepEqual(await app.list(), []);
  assert.deepEqual(await app.resume(), { status: "needs-setup" });
  await assert.rejects(app.create({ mnemonic: "invalid" }), { code: "INVALID_PARAMS" });
  const opening = app.create({ name: "Coffee" });
  await assert.rejects(app.list(), { code: "WALLET_BUSY" });
  const wallet = await opening;
  assert.equal(wallet.getState().phase, "ready");
  assert.equal(wallet.capabilities.offlineReceive, false);
  await assert.rejects(wallet.recovery.reveal(async () => true, assert.fail), { code: "RECOVERY_UNAVAILABLE" });
  await assert.rejects(app.open({ id: wallet.id }), { code: "WALLET_OPEN" });
  assert.deepEqual(await app.switchNetwork("testnet"), { status: "needs-setup" });
  assert.equal(wallet.getState().snapshot, null);
  await assert.rejects(wallet.snapshot(), { code: "SESSION_CLOSED" });
  const other = await app.create({ name: "Test" });
  assert.notEqual(other.scope, wallet.scope);
  assert.equal((await app.switchNetwork("regtest")).wallet.getState().name, "Coffee");
  await app.close();
  await assert.rejects(app.create(), { code: "WALLET_EXISTS" });
  const empty = preview({ sessionStore });
  assert.deepEqual(await empty.resume(), { status: "missing", id: wallet.id });
  assert.deepEqual(await empty.list(), []);
  const corrupt = preview({ sessionStore: { load: () => "{}", save: assert.fail } });
  await assert.rejects(corrupt.resume(), { code: "INVALID_SELECTION" });
});

test("two apps sharing a demo adapter cannot both take ownership of the same wallet", async () => {
  const adapter = demo();
  const first = preview({ adapter });
  const second = preview({ adapter });
  const wallet = await first.create();
  await assert.rejects(second.open({ id: wallet.id }), { code: "WALLET_BUSY" });
  await wallet.close();
  assert.equal((await second.open({ id: wallet.id })).id, wallet.id);
  await second.close();
});

test("a failed lock bars reentry, retries persistence and closes the connection only once", async () => {
  const storage = memory();
  let closes = 0;
  let reject = true;
  const app = preview({
    adapter: intercept(c => { c.close = async () => { closes++; }; }),
    sessionStore: { ...storage, save(key, value) {
      if (reject && JSON.parse(value).locked) throw Error("No storage");
      storage.save(key, value);
    } },
  });
  const wallet = await app.create();
  await assert.rejects(wallet.lock(), /No storage/);
  assert.equal(wallet.getState().phase, "closed");
  await assert.rejects(app.resume(), { code: "WALLET_OPEN" });
  reject = false;
  await app.close();
  assert.equal(closes, 1);
  assert.deepEqual(await app.resume(), { status: "locked", id: wallet.id });
  const reopened = await app.open({ id: wallet.id });
  await wallet.close();
  assert.equal(app.current, reopened);
  await app.close();
});

test("a failed runtime shutdown must be retried before another writer can open", async () => {
  let closes = 0;
  const app = preview({ adapter: intercept(c => {
    c.close = async () => { if (!closes++) throw Error("Busy"); };
  }) });
  const wallet = await app.create();
  await assert.rejects(wallet.close(), /Busy/);
  await assert.rejects(app.open({ id: wallet.id }), { code: "WALLET_OPEN" });
  await app.close();
  assert.equal((await app.resume()).status, "opened");
  await app.close();
});

test("snapshots coalesce, ignore late reads, preserve the last balance and age from the start of the read", async t => {
  let read;
  const app = preview({ adapter: intercept(({ client }) => {
    const original = client.snapshot.bind(client);
    client.snapshot = () => read ? read(original) : original();
  }) });
  const wallet = await app.create();
  t.after(() => app.close());
  const initial = wallet.getState().snapshot;
  const review = await wallet.prepareSend({ request: "demo:coffee" });
  const states = [];
  wallet.subscribe(() => { throw Error("Broken UI"); });
  const unsubscribe = wallet.subscribe(s => states.push(s.phase));
  const delay = Promise.withResolvers();
  read = async original => { await delay.promise; return original(); };
  const slow = wallet.snapshot();
  assert.equal(wallet.snapshot(), slow);
  await flush();
  wallet.setBackgrounded(true);
  delay.resolve();
  await assert.rejects(slow, { code: "READ_CANCELLED" });
  assert.equal(wallet.getState().phase, "background");
  assert.equal(wallet.getState().snapshot, initial);
  assert.ok(Object.isFrozen(initial.balance));
  await assert.rejects(wallet.send(review), { code: "STALE_WALLET" });
  read = () => { throw Error("private transport details"); };
  wallet.setBackgrounded(false);
  await flush();
  assert.equal(wallet.getState().error, "READ_FAILED");
  assert.equal(wallet.getState().snapshot, initial);
  assert.deepEqual(states, ["background", "starting", "offline"]);
  unsubscribe();
  const now = Date.now();
  const clock = t.mock.method(Date, "now", () => now);
  read = original => {
    clock.mock.mockImplementation(() => now + 45_001);
    return original();
  };
  await wallet.snapshot();
  assert.equal(wallet.getState().phase, "stale");
  await assert.rejects(wallet.send(review), { code: "STALE_WALLET" });
  read = undefined;
  await wallet.refresh();
  assert.equal(wallet.getState().phase, "ready");
  assert.equal(states.length, 3);
});

test("backgrounding during activation prevents a foreground session or new payment", async () => {
  const saving = Promise.withResolvers();
  const started = Promise.withResolvers();
  const app = preview({ sessionStore: {
    load: () => null, save() { started.resolve(); return saving.promise; },
  } });
  const opening = app.create();
  await started.promise;
  app.setBackgrounded(true);
  saving.resolve();
  const wallet = await opening;
  assert.equal(wallet.getState().phase, "background");
  await assert.rejects(wallet.prepareSend({ request: "demo" }), { code: "STALE_WALLET" });
  app.setBackgrounded(false);
  await flush();
  assert.equal(wallet.getState().phase, "ready");
  await app.close();
  app.setBackgrounded(true);
  await assert.rejects(app.open({ id: wallet.id }), { code: "BACKGROUND" });
});

test("a completed send does not wait for the subsequent activity read", { timeout: 2000 }, async () => {
  const slow = Promise.withResolvers();
  let client;
  const app = preview({ adapter: intercept(connection => { client = connection.client; }) });
  const wallet = await app.create();
  const original = client.snapshot.bind(client);
  client.snapshot = async () => { await slow.promise; return original(); };
  const review = await wallet.prepareSend({ request: "demo" });
  assert.equal((await wallet.send(review)).status, "completed");
  slow.resolve();
  assert.ok((await wallet.snapshot()).activity.some(row => row.id === review.id));
  await app.close();
});

test("shutdown waits for a submitted payment without allowing stale publications", async () => {
  const result = Promise.withResolvers();
  let closed = false;
  const app = preview({ adapter: intercept(c => {
    c.close = async () => { closed = true; };
    c.client.send = () => result.promise;
  }) });
  const wallet = await app.create();
  const review = await wallet.prepareSend({ request: "demo" });
  const sending = wallet.send(review);
  await flush();
  const closing = wallet.close();
  await flush();
  assert.equal(closed, false);
  result.resolve({ id: review.id, status: "pending" });
  assert.equal((await sending).status, "pending");
  await closing;
  assert.equal(closed, true);
  assert.equal(wallet.getState().snapshot, null);
});

test("live setup refuses missing trust, a missing close method and unsupported network before creation", async () => {
  let opens = 0;
  const app = preview({ adapter: embedded({ openRuntime() { opens++; return {}; } }) });
  await assert.rejects(app.create({ primaryUri: "node" }), { code: "TRUST_REQUIRED" });
  assert.equal(opens, 0);
  await assert.rejects(app.create({ primaryUri: "node", trustPrimary: true }), { code: "ENGINE_REQUIRED" });
  let closed = false;
  const unavailable = preview({ adapter: embedded({ openRuntime: () => ({
    request: () => ({ lfbwAvailable: true, supportedNetworks: ["mainnet"] }),
    close() { closed = true; },
  }) }) });
  await assert.rejects(unavailable.create({ primaryUri: "node", trustPrimary: true }), { code: "UNSUPPORTED_WALLET" });
  assert.equal(closed, true);
});

test("host scopes existing wallets, rejects provisioning and keeps credentials out of selection and state", async () => {
  const token = "local-test-token";
  assert.throws(() => host({ url: "http://example.com", token }), { code: "INSECURE_URL" });
  const record = { id: "host-1", name: "Host", network: "regtest", lfbw: { enabled: true }, status: "running" };
  const calls = [];
  const adapter = host({ url: "https://example.com", token }, { fetch: async (url, init) => {
    calls.push({ url, init });
    const result = url.endsWith("/api/config") ? { lfbwAvailable: true, supportedNetworks: ["regtest"] } :
      url.endsWith("/api/wallets") ? [record, { ...record, id: "other", network: "testnet" }] : null;
    if (!result) throw Error(token);
    return Response.json({ ok: true, result });
  } });
  const saved = [];
  const app = preview({ adapter, sessionStore: { load: () => null, save: (...entry) => saved.push(entry) } });
  await assert.rejects(app.create(), { code: "HOST_MANAGED" });
  assert.equal(calls.length, 0);
  assert.deepEqual((await app.list()).map(w => w.id), ["host-1"]);
  const wallet = await app.open({ id: record.id });
  assert.equal(wallet.getState().phase, "offline");
  assert.equal(JSON.stringify([app, saved, wallet.getState()]).includes(token), false);
  assert.ok(calls.every(({ url, init }) => url.startsWith("https://example.com/") &&
    init.headers.Authorization === "Bearer " + token && init.redirect === "error" && init.method === "GET"));
  await app.close();
});
