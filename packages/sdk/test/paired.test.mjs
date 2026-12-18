import assert from "node:assert/strict";
import test from "node:test";
import { createWalletApp } from "@beignet/sdk";
import { controllerStatus, paired, parseControllerInvitation } from "@beignet/sdk/paired";

const host = "a".repeat(64);
const profile = { host, network: "mainnet", walletId: "pocket" };
const invite = "x".repeat(43);
const direct = "chicory://pair?v=1&host=" + host + "&wallet=pocket&network=mainnet&invite=" + invite + "&expires=2000";
const qr = direct + "&relay=https%3A%2F%2Frelay.example.org%2F";
const address = "bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4";
const payment = { request: address, amountSats: 500 };

test("accepts pinned invitations with relay or direct addresses and rejects ambiguous enrollment", () => {
  const addresses = "&addr=127.0.0.1%3A5000&addr=%5B%3A%3A1%5D%3A1024";
  assert.deepEqual(parseControllerInvitation(qr + addresses, 1000), {
    ...profile, invite, expires: 2000, addresses: ["127.0.0.1:5000", "[::1]:1024"], relay: "https://relay.example.org/",
  });
  assert.equal(parseControllerInvitation(direct + addresses, 1000).relay, "");
  assert.throws(() => parseControllerInvitation(qr, 2000), { code: "INVITATION_EXPIRED" });
  for (const value of [
    direct, "bitcoin:" + address, "lnbc1", qr + "#fragment", qr + "&host=" + host, qr + "&extra=1",
    qr + "&%77allet=pocket", qr.replace("pair?", "pair/a/../?"), qr.replace("2000", "2e3"),
    qr.replace("https", "http"), qr.replace("relay.example", "name@relay.example"),
    qr.replace("relay.example", "relay%0A.example"), qr.replace("mainnet", "unknown"),
    qr + "&addr=127.0.0.1:65536", qr + "&addr=999.1.1.1:80", qr + addresses.repeat(5),
    qr.replace("pair", "user@pair"), qr.replace("v=1", "v=2"), qr + " ".repeat(4096),
  ]) assert.throws(() => parseControllerInvitation(value, 1000), { code: "INVALID_INVITATION" });
});

function fixture(spend = true) {
  const calls = [];
  const wallet = { id: "pocket", name: "Pocket", network: "mainnet", status: "running", lfbw: { enabled: true } };
  const grant = { state: "approved", name: wallet.name, walletId: wallet.id, network: wallet.network, permissions: { spend } };
  const expiresAt = Date.now() + 60000;
  const issued = {
    id: "issued", uri: "bitcoin:" + address, description: "", amountSats: 500, feeSats: 0, expiresAt,
    paymentHash: "1".repeat(64), bolt11: "test", warnings: [], demo: false,
  };
  const handlers = {
    status: () => grant,
    snapshot: () => ({
      wallet, balance: { totalSats: 800, availableSats: 800, pendingSats: 0, receivableSats: 600 },
      activity: [], primary: { uri: "", connected: true, setup: "ready" }, notes: [], demo: false, updatedAt: Date.now(),
    }),
    prepareSend: () => ({
      id: "held", destination: address, amountSats: 500, feeSats: 4, totalSats: 504, route: "bitcoin",
      expiresAt, warnings: [], description: "", feeLabel: "Fee",
    }),
    send: () => ({ id: "sent", amountSats: 500, feeSats: 4, status: "completed", message: "Sent" }),
    quoteReceive: () => ({ id: "quote", description: "", amountSats: 500, netSats: 500, feeSats: 0, expiresAt, warnings: [] }),
    receive: () => issued,
    importReceiveRequest: () => issued,
    getReceiveStatus: () => ({ phase: "waiting", receivedSats: 0, pendingSats: 0, confirmedSats: 0, txids: [] }),
  };
  const transport = { async request(command) {
    calls.push(command);
    return handlers[command.action ?? command.op]();
  } };
  const adapter = paired({ ...profile, transport });
  const app = createWalletApp({ adapter, network: profile.network, pollIntervalMs: 0 });
  return { app, adapter, transport, handlers, grant, calls, wallet };
}

test("only pending or confirmed status metadata is exposed and only approved wallets open", async () => {
  const { app, transport, grant, calls } = fixture();
  Object.assign(grant, { state: "pending", code: "087634", unrelated: invite });
  assert.deepEqual(await controllerStatus(profile, transport), {
    name: "Pocket", network: "mainnet", walletId: "pocket", code: "087634", state: "pending",
  });
  await assert.rejects(app.list(), { code: "PAIRING_REQUIRED" });
  for (const override of [
    { network: "regtest" }, { walletId: "other" }, { host: "b".repeat(64) },
    { state: "approved", permissions: { spend: "yes" } },
  ]) {
    const saved = { ...grant };
    Object.assign(grant, override);
    await assert.rejects(app.open({ id: "pocket" }), { code: "SCOPE_MISMATCH" });
    for (const key of Object.keys(override)) delete grant[key];
    Object.assign(grant, saved);
  }
  assert.ok(calls.every(c => c.op === "status"));
});

test("requires deliberate selection, never opens a different wallet or delegates host management", async () => {
  const { app, adapter, wallet, calls } = fixture();
  await assert.rejects(adapter.connect("regtest", "open"), { code: "SCOPE_MISMATCH" });
  await assert.rejects(app.create(), { code: "HOST_MANAGED" });
  assert.deepEqual(await app.list(), [wallet]);
  await assert.rejects(app.open({ id: "foreign" }), { code: "WALLET_NOT_FOUND" });
  const connection = await adapter.connect("mainnet", "open");
  const { client } = connection;
  await assert.rejects(client.snapshot(), { code: "SCOPE_MISMATCH" });
  assert.throws(() => client.selectWallet("foreign"), { code: "SCOPE_MISMATCH" });
  client.selectWallet("pocket");
  for (const method of ["startWallet", "refreshWallet", "addPrimary", "getRecoveryPhrase", "prepareDrain", "diagnostics"])
    await assert.rejects(client[method](), { code: "HOST_MANAGED" });
  await connection.close();
  await assert.rejects(client.snapshot(), { code: "SESSION_CLOSED" });
  assert.ok(calls.every(c => c.op === "status"));
});

test("read-only access includes ordinary receive and status, with a fixed command envelope", async () => {
  const { app, calls } = fixture(false);
  const wallet = await app.open({ id: "pocket" });
  assert.equal(wallet.capabilities.canSpend, false);
  await assert.rejects(wallet.prepareSend(payment), { code: "SPEND_NOT_ALLOWED" });
  await assert.rejects(wallet.quoteMax(payment), { code: "SPEND_NOT_ALLOWED" });
  await assert.rejects(wallet.quoteReceive({ mode: "offline", amountSats: 500 }), { code: "RECEIVE_UNAVAILABLE" });
  const issued = await wallet.receive(await wallet.quoteReceive({ amountSats: 500 }));
  await wallet.snapshot();
  assert.equal((await wallet.getReceiveStatus(issued)).phase, "waiting");
  assert.equal((await wallet.importReceiveRequest(issued.uri, issued.paymentHash)).id, issued.id);
  await wallet.snapshot();
  await app.close();
  assert.deepEqual(calls.filter(c => c.action && c.action !== "snapshot").map(c => c.action),
    ["quoteReceive", "receive", "getReceiveStatus", "importReceiveRequest"]);
  for (const command of calls) {
    assert.equal(command.walletId, "pocket");
    assert.equal(command.network, "mainnet");
    assert.deepEqual(Object.keys(command).sort(), command.op === "wallet"
      ? ["action", "args", "network", "op", "walletId"] : ["network", "op", "walletId"]);
  }
});

test("rechecks spend access before dispatch and consumes a review even when revoked", async () => {
  const { app, grant, calls } = fixture();
  const wallet = await app.open({ id: "pocket" });
  const review = await wallet.prepareSend(payment);
  grant.permissions.spend = false;
  await assert.rejects(wallet.send(review), { code: "SPEND_NOT_ALLOWED", beforeDispatch: true });
  await wallet.snapshot();
  assert.equal(wallet.capabilities.canSpend, false);
  assert.equal(wallet.getState().capabilities.canSpend, false);
  assert.ok(!calls.some(c => c.action === "send"));
  grant.permissions.spend = true;
  await wallet.snapshot();
  assert.equal(wallet.capabilities.canSpend, true);
  await assert.rejects(wallet.send(review), { code: "INVALID_REVIEW" });
  const fresh = await wallet.prepareSend(payment);
  assert.equal((await wallet.send(fresh)).status, "completed");
  assert.equal(calls.filter(c => c.action === "send").length, 1);
  await app.close();
});

test("a lost or malformed payment reply remains uncertain and cannot trigger a retry", async () => {
  for (const send of [
    () => { throw Object.assign(new Error(invite), { code: "INVALID_REVIEW", beforeDispatch: true }); },
    () => ({ status: "failed" }),
    () => ({ status: "completed", walletId: "other" }),
  ]) {
    const { app, handlers, calls } = fixture();
    handlers.send = send;
    const wallet = await app.open({ id: "pocket" });
    const result = await wallet.send(await wallet.prepareSend(payment));
    assert.equal(result.status, "uncertain");
    assert.ok(!result.message.includes(invite));
    await assert.rejects(wallet.prepareSend(payment), { code: "ALREADY_SUBMITTED" });
    assert.equal(calls.filter(c => c.action === "send").length, 1);
    await app.close();
  }
});

test("rejects invalid snapshots, unsupported funding and a lost status check before dispatch", async () => {
  const { adapter, handlers, calls, wallet } = fixture();
  const connection = await adapter.connect("mainnet", "open");
  const { client } = connection;
  client.selectWallet(wallet.id);
  const snapshot = handlers.snapshot;
  handlers.snapshot = () => ({ ...snapshot(), wallet: { ...wallet, id: "other" } });
  await assert.rejects(client.snapshot(), { code: "SCOPE_MISMATCH" });
  handlers.snapshot = () => ({ ...snapshot(), balance: { availableSats: -5, totalSats: 5 } });
  await assert.rejects(client.snapshot(), { code: "INVALID_RESPONSE" });
  const review = await client.prepareSend(payment);
  handlers.prepareSend = () => ({ ...review, method: "direct-funding" });
  await assert.rejects(client.prepareSend(payment), { code: "DIRECT_FUNDING_UNAVAILABLE" });
  handlers.status = () => { throw new Error(invite); };
  await assert.rejects(client.send(review), { code: "CONTROLLER_UNAVAILABLE", beforeDispatch: true });
  assert.equal(connection.canSpend, false);
  assert.ok(!calls.some(c => c.action === "send"));
  await connection.close();
});
