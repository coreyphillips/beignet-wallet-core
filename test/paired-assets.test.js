import test from "node:test";
import assert from "node:assert/strict";
import * as core from "../src/index.js";

const a = "a".repeat(64);
const b = "b".repeat(64);
const quoteId = "c".repeat(64);
const paymentHash = "d".repeat(64);
const max = "18446744073709551615";
const profile = { walletId: "one", network: "regtest" };
const unit = { assetId: a, ticker: "BTC", name: "North\u202e", decimals: 2, shortId: "SAT" };
const second = { assetId: b, ticker: "South", decimals: 3 };
const limit = { maxUnits: "20", reason: null };
const balance = { units: max, inChannels: "20", arriving: "0", onChain: "18446744073709551595", sending: "0", reason: null };
const row = { assetId: a, unit, offered: true, stage: "ready", reason: null, progress: null, balance, send: limit, receive: limit };
const other = { ...row, unit: second, assetId: b };
const now = 1000;
const state = {
  assets: [row, other], selected: a, available: true, upgraded: true, now,
  keptForClaimsSats: 8, offers: { at: null, reason: "PRIMARY_UNAVAILABLE" },
};
const timed = { quoteId, now, expiresAt: now + 10000 };
const progress = { reason: null, confirmations: null, needed: 3 };
const setup = { assetId: a, movesSats: 20, feeSats: 1, keepsSats: 11, buysSats: 8, receiveUnits: "20" };
const hold = { ...setup, ...progress, now, id: quoteId, phase: "asking", units: null };
const trade = { from: a, to: b, gives: "10", gets: max, feeSats: 2, rate: "1844674407370955161.5" };
const swap = { ...trade, now, id: quoteId, paymentHash, status: "done", reason: null };
const invoice = { assetId: a, amountUnits: "20" };
const receive = { ...timed, ...invoice, paymentHash, phase: "waiting", receivedUnits: "0", bolt11: "lnbcrt1example" };
const send = { ...invoice, quoteId, paymentHash, phase: "sending", feeUnits: "2", totalUnits: "22", sats: 10 };
const chain = { assetId: a, units: max, now, quoteId, feeSats: 2, alongSats: 100, totalSats: 102, satsPerVbyte: 1.5 };
const chainQuote = { ...chain, ...timed, unit, freedSats: 2, fromBalanceSats: 100, replaces: null };
const chainSend = { ...chain, ...progress, id: quoteId, txid: null, phase: "confirming" };
const entry = { id: quoteId, at: now, txid: null, assetId: a, unit };
const page = (...rows) => ({ now, next: "11", rows });
const request = "lnbcrt1example";
const spend = { quoteId, maxUnits: "22" };
const snapshot = {
  wallet: { id: profile.walletId, network: profile.network },
  balance: { totalSats: 50, availableSats: 40, pendingSats: 10, pending: { confirmedSats: 4 } },
  activity: [{ id: "sats", timestamp: 3 }, { id: "internal", paymentHash, timestamp: 5 }],
};

function client(reply, canSpend = () => true, calls = []) {
  return core.createPairedAssets({
    ...profile,
    canSpend,
    request: async (payload, signal) => {
      calls.push({ payload, signal });
      return typeof reply === "function" ? reply(payload.action) : reply;
    },
  });
}

const actions = {
  state: [undefined, state],
  offers: [undefined, [{ ...unit, bid: null, ask: "1.5", priceAt: now, now }]],
  history: [{ unit: a, before: "24", limit: "10" }, page()],
  select: [{ unit: b }, { selected: b }],
  holdQuote: [{ assetId: a, receiveUnits: "20" }, { ...timed, ...setup, blocks: 3 }],
  hold: [{ quoteId }, hold],
  holdCancel: [{ id: quoteId }, { ...hold, phase: "cancelled" }],
  swapQuote: [{ from: a, to: b, gives: "10" }, { ...timed, ...trade }],
  swap: [{ quoteId }, swap],
  swapStatus: [{ id: quoteId }, swap],
  receiveQuote: [invoice, { ...invoice, ...timed, openingFeeUnits: "3", netUnits: "17", invoiceSats: 10, opensChannel: true }],
  receive: [{ quoteId, description: "Coffee" }, receive],
  receiveStatus: [{ paymentHash }, receive],
  sendQuote: [{ assetId: a, request }, { ...timed, ...invoice, paymentHash, feeUnits: "2", totalUnits: "22", sats: 10, carrierSats: 1 }],
  send: [spend, send],
  sendStatus: [{ paymentHash }, { ...send, phase: "uncertain" }],
  chainQuote: [{ assetId: a, address: "taprt1example", satsPerVbyte: 1.5 }, chainQuote],
  chainSend: [{ quoteId, maxFeeSats: 2 }, chainSend],
  chainStatus: [{ quoteId }, chainSend],
};

test("paired calls have a closed vocabulary, one body at most and the caller's signal", async () => {
  const signal = new AbortController().signal;
  for (const [method, [input, reply]] of Object.entries(actions)) {
    const calls = [];
    const args = input ? [input] : [];
    const action = "asset" + method[0].toUpperCase() + method.slice(1);
    const answer = await client(reply, undefined, calls)[method](...args, signal);
    assert.deepEqual(calls, [{ payload: { ...profile, op: "wallet", units: 1, action, args }, signal }]);
    if (reply.phase) assert.equal(answer.phase, reply.phase);
    if (reply.quoteId) assert.equal(answer.quoteId, quoteId);
    if (reply.id) assert.equal(answer.id, quoteId);
    if (reply.status) assert.equal(answer.status, reply.status);
  }
  assert.deepEqual(Object.keys(client(null)).sort(), Object.keys(actions).sort());
});

test("receive-only access is checked at dispatch and never turns into spend", async () => {
  let allowed = true;
  const calls = [];
  const api = client(send, () => allowed, calls);
  await api.send(spend);
  allowed = false;
  for (const method of ["holdQuote", "hold", "holdCancel", "swapQuote", "swap", "sendQuote", "send", "chainQuote", "chainSend"]) {
    await assert.rejects(api[method](actions[method][0]), { code: "SPEND_DISABLED" });
  }
  assert.equal(calls.length, 1);
  for (const method of ["offers", "state", "history", "select", "receiveQuote", "receive", "receiveStatus", "sendStatus", "swapStatus", "chainStatus"]) {
    const [input, reply] = actions[method];
    await client(reply, () => false)[method](input);
  }
});

test("invalid unit, address, amount, cursor and extraneous body keys stay local", async () => {
  const calls = [];
  const api = client(null, undefined, calls);
  for (const [method, input] of [
    ["swapQuote", { from: a, to: b }],
    ["swapQuote", { ...trade, gives: "10", gets: "1" }],
    ["swapQuote", { from: a, to: a, gives: "1" }],
    ["swapQuote", { from: "bitcoin", to: a, gives: "10" }],
    ["swapQuote", { from: a, to: "bitcoin", gets: Number.MAX_SAFE_INTEGER + 1 }],
    ["swapQuote", { from: a, to: b, gets: 12 }],
    ["hold", { quoteId, walletId: "two" }],
    ["send", { ...spend, path: "/other" }],
    ["sendQuote", { assetId: a, request: "" }],
    ["history", { unit: a, before: 1 }],
    ["history", { unit: a, limit: "0" }],
    ["select", { unit: a.toUpperCase() }],
    ["receiveQuote", { assetId: "bitcoin", amountUnits: "1" }],
    ["chainQuote", { again: quoteId, address: "taprt1example" }],
    ["chainQuote", { again: quoteId, satsPerVbyte: -1 }],
    ["chainSend", { quoteId, maxFeeSats: 1.5 }],
    ...["18446744073709551616", "01", "0", 3, "", "1.0"].map(maxUnits => ["send", { quoteId, maxUnits }]),
  ]) await assert.rejects(api[method](input), { code: "INVALID_PARAMS" });
  assert.deepEqual(calls, []);
});

test("manager refusals and uncertain writes are returned once, without retries", async () => {
  for (const code of ["ASSET_UPGRADE_ON_UMBREL", "RECOVERY_QUORUM_STICKY", "RESULT_UNCERTAIN", "NO_ANSWER", "DEVICE_NOT_PAIRED"]) {
    const calls = [];
    const refused = Object.assign(new Error("Refused"), { code });
    const api = client(() => { throw refused; }, undefined, calls);
    await assert.rejects(api.holdQuote({ assetId: a }), error => error === refused);
    assert.equal(calls.length, 1);
  }
  const calls = [];
  await assert.rejects(client({ ...send, quoteId: a }, undefined, calls).send(spend), { code: "RESULT_UNCERTAIN" });
  assert.equal(calls.length, 1);
});

test("state is scoped locally, with exact balance strings, clean issuer labels and nullable limits", async () => {
  const result = await client({ ...state, walletId: "other" }).state();
  assert.equal(result.walletId, profile.walletId);
  assert.equal(result.network, profile.network);
  assert.equal(result.assets[0].balance.units, max);
  assert.equal(result.assets[0].unit.ticker, null);
  assert.equal(result.assets[0].unit.name, "North");
  assert.equal(result.assets[0].unit.shortId, "aaaaaa…aaaaaa");
  assert.equal(result.assets[0].receive.maxUnits, "20");
  assert.equal(result.offers.reason, "PRIMARY_UNAVAILABLE");
  const offer = (await client(actions.offers[1]).offers())[0];
  assert.equal(offer.ticker, null);
  assert.equal(offer.ask, "1.5");
  const pending = { ...row, send: { maxUnits: null, reason: "NOT_READY" }, stage: "setting-up", progress: { ...progress, step: "opening" } };
  const reading = (await client({ ...state, assets: [pending] }).state()).assets[0];
  assert.deepEqual(reading.progress, pending.progress);
  assert.deepEqual(reading.send, pending.send);
  const offline = { available: false, selected: "bitcoin", upgraded: false, assets: [], now, offers: null };
  assert.equal((await client(offline).state()).available, false);
});

test("bad selections and unreadable balances never fall through to sats or zero", async () => {
  for (const invalid of [
    { selected: "" }, { selected: quoteId }, { assets: [row, row] },
    { assets: [{ ...row, unit: second }] }, { assets: [{ ...row, balance: { ...balance, units: 1 } }] },
  ]) await assert.rejects(client({ ...state, ...invalid }).state(), { code: "INVALID_RESPONSE" });
  await assert.rejects(client({ selected: b }).select({ unit: a }), { code: "RESULT_UNCERTAIN" });
  const missing = { ...row, balance: { ...balance, units: null, reason: "NOT_READY" } };
  const reading = await client({ ...state, assets: [missing] }).state();
  const projected = core.projectAssetSnapshot(snapshot, reading, []);
  assert.equal(projected.unit.assetId, a);
  assert.equal(projected.assetBalance, null);
});

test("the quote fixes the asset, amount direction and full cost", async () => {
  const good = actions.sendQuote[1];
  const receiveQuote = actions.receiveQuote[1];
  for (const [method, input, reply] of [
    ["holdQuote", { assetId: a }, { ...actions.holdQuote[1], assetId: b }],
    ["sendQuote", { assetId: a, request }, { ...good, totalUnits: "21" }],
    ["sendQuote", { assetId: b, request }, good],
    ["receiveQuote", invoice, { ...receiveQuote, netUnits: "20" }],
    ["receiveQuote", invoice, { ...receiveQuote, assetId: b }],
    ["swapQuote", { from: a, to: b, gives: "9" }, { ...timed, ...trade }],
    ["swapQuote", { from: a, to: b, gets: "1" }, { ...timed, ...trade }],
    ["swapQuote", { from: b, to: a, gives: max }, { ...timed, ...trade }],
    ["chainQuote", { ...actions.chainQuote[0] }, { ...chainQuote, totalSats: 101 }],
    ["sendStatus", { paymentHash: b }, send],
    ["receiveStatus", { paymentHash: b }, receive],
    ["swapStatus", { id: quoteId }, { ...swap, id: b }],
    ["chainStatus", { quoteId: b }, chainSend],
  ]) await assert.rejects(client(reply)[method](input), { code: "INVALID_RESPONSE" });
  for (const [method, input, reply] of [
    ["hold", { quoteId: b }, hold],
    ["holdCancel", { id: b }, hold],
    ["send", { quoteId, maxUnits: "21" }, send],
    ["swap", { quoteId }, { ...swap, status: "closed" }],
    ["receive", { quoteId: b }, receive],
    ["chainSend", { quoteId, maxFeeSats: 1 }, chainSend],
  ]) await assert.rejects(client(reply)[method](input), { code: "RESULT_UNCERTAIN" });
  assert.equal((await client({ ...send, preimage: b }).sendStatus({ paymentHash })).preimage, undefined);
});

test("a swap may round a debit down, never an exact request for the other side", async () => {
  for (const side of [{ from: "bitcoin", gives: 20 }, { to: "bitcoin", gets: 23 }, {}]) {
    const quote = { ...timed, ...trade, ...side };
    const { from, to, gives, gets } = quote;
    const debit = from === "bitcoin" ? 21 : "11";
    assert.equal((await client(quote).swapQuote({ from, to, gives: debit })).gives, gives);
    assert.equal((await client(quote).swapQuote({ from, to, gets })).gets, gets);
  }
});

test("a selected balance never mixes profiles or bitcoin activity, and a swap shows this side only", async () => {
  for (const selected of [a, b]) {
    const result = await client({ ...state, selected }).state();
    const receipt = { ...entry, ...swap, kind: "swap", unit: selected === a ? unit : second };
    const history = await client(page(receipt, receipt)).history({ unit: selected });
    assert.equal(history.next, "11");
    assert.equal(history.unit, selected);
    const view = core.projectAssetSnapshot(snapshot, result, history.rows);
    assert.equal(view.balance.totalSats, snapshot.balance.totalSats);
    assert.equal(view.balance.availableSats, snapshot.balance.availableSats);
    assert.equal(view.unit.assetId, selected);
    assert.equal(view.assetBalance.totalUnits, max);
    assert.equal(view.assetBalance.onChainUnits, balance.onChain);
    assert.equal(view.assetBalance.availableUnits, balance.inChannels);
    assert.equal(view.assetSend.maxUnits, "20");
    assert.equal(view.assetReceive.maxUnits, "20");
    assert.equal(view.activity.length, 1);
    assert.equal(view.activity[0].asset.units, selected === a ? trade.gives : trade.gets);
    assert.equal(view.activity[0].asset.unit.assetId, selected);
    assert.equal(view.activity[0].amountSats, 0);
    assert.equal(view.activity[0].status, "completed");
    for (const wrong of [{ walletId: "two" }, { network: "other" }]) {
      assert.throws(() => core.projectAssetSnapshot(snapshot, { ...result, ...wrong }, []), { code: "INVALID_RESPONSE" });
      assert.throws(() => core.projectAssetSnapshot(snapshot, result, [{ ...history.rows[0], ...wrong }]), { code: "INVALID_RESPONSE" });
    }
  }
});

test("bitcoin projection keeps ordinary activity, omits duplicate swaps and accounts for reserved coins", async () => {
  const result = await client({ ...state, selected: "bitcoin" }).state();
  const receipt = { ...entry, ...swap, kind: "swap", to: "bitcoin", gets: 29 };
  const setup = { ...entry, ...hold, id: a, at: 44, kind: "hold", phase: "cancelled" };
  const { rows } = await client(page(receipt, setup)).history({ unit: "bitcoin" });
  const view = core.projectAssetSnapshot(snapshot, result, rows);
  assert.equal(view.unit, null);
  assert.equal(view.balance.pendingSats, 6);
  assert.equal(view.balance.pending.confirmedSats, 0);
  assert.equal(snapshot.balance.pending.confirmedSats, 4);
  assert.equal(view.activity.length, 3);
  assert.equal(view.activity[0].amountSats, 29);
  assert.equal(view.activity[0].asset, undefined);
  assert.equal(view.activity[1].amountSats, hold.movesSats);
  assert.equal(view.activity[1].status, "failed");
  assert.equal(view.activity[2].id, "sats");
});

test("history rejects mixed units, keeps requests, lost payments and ambiguous sends distinct", async () => {
  const result = await client(state).state();
  const ordinary = { ...entry, kind: "receive", units: "18", sats: 10, feeUnits: "2", description: "Hi\u202e", paymentHash };
  for (const [phase, kind, status] of [
    ["waiting", "request", "pending"], ["lost", "request", "failed"], ["paid", "received", "completed"],
    ["expired", "request", "expired"], ["uncertain", "sent", "uncertain"],
  ]) {
    const payment = { ...ordinary, phase, ...(kind === "sent" && { kind: "send", quoteId }) };
    const { rows } = await client(page(payment)).history({ unit: a });
    const [activity] = core.projectAssetSnapshot(snapshot, result, rows).activity;
    assert.equal(activity.status, status);
    assert.equal(activity.kind, kind);
    assert.equal(activity.description, "Hi");
    assert.equal(activity.asset.feeUnits, "2");
    assert.equal(!!activity.asset.lost, phase === "lost");
  }
  await assert.rejects(client(page({ ...ordinary, phase: "paid" })).history({ unit: b }), { code: "INVALID_RESPONSE" });
  await assert.rejects(client(page({ ...ordinary, phase: "paid" })).history({ unit: "bitcoin" }), { code: "INVALID_RESPONSE" });
});

test("quotes report the invoice's rounded amount and any replaced on-chain send", async () => {
  const rounded = await client(actions.sendQuote[1]).sendQuote({ assetId: a, request, amountUnits: "21" });
  assert.equal(rounded.amountUnits, "20");
  const replaced = await client({ ...chainQuote, replaces: b }).chainQuote(actions.chainQuote[0]);
  assert.equal(replaced.replaces, b);
  await assert.rejects(client(chainQuote).chainQuote({ again: quoteId }), { code: "INVALID_PARAMS" });
  await assert.rejects(client(actions.receiveQuote[1]).receiveQuote({ ...invoice, amountUnits: "19" }), { code: "INVALID_RESPONSE" });
});

test("totals are checked, in-flight amounts remain exact and refund progress stays visible", async () => {
  const moving = { ...balance, units: "23", onChain: "0", arriving: "3", sending: "11" };
  const reading = await client({ ...state, assets: [{ ...row, balance: moving }] }).state();
  const pending = { ...entry, kind: "close", reason: null, feeSats: null, units: "3", sats: null, phase: "forced" };
  const { rows } = await client(page(pending)).history({ unit: a });
  const view = core.projectAssetSnapshot(snapshot, reading, rows);
  assert.equal(view.assetBalance.arrivingUnits, "3");
  assert.equal(view.assetBalance.sendingUnits, "11");
  assert.equal(view.activity[0].status, "pending");
  assert.equal(view.activity[0].asset.units, "3");
  const broken = { ...row, balance: { ...moving, units: "34" } };
  await assert.rejects(client({ ...state, assets: [broken] }).state(), { code: "INVALID_RESPONSE" });
});

test("a late result cannot supply a different unit's amount under this unit's name", async () => {
  const reading = await client(state).state();
  const receipt = { ...entry, ...swap, kind: "swap", unit: second };
  const { rows } = await client(page(receipt)).history({ unit: b });
  assert.throws(() => core.projectAssetSnapshot(snapshot, reading, rows), { code: "INVALID_RESPONSE" });
  const switched = { ...entry, kind: "switch", feeSats: null, reason: null, phase: "returned", units: null, sats: null };
  const history = await client(page(switched)).history({ unit: a });
  const [item] = core.projectAssetSnapshot(snapshot, reading, history.rows).activity;
  assert.equal(item.asset.units, null);
  assert.equal(item.status, "failed");
  await assert.rejects(client(page({ ...switched, phase: "paid" })).history({ unit: a }), { code: "INVALID_RESPONSE" });
});

test("an already aborted confirmation is not dispatched", async () => {
  const controller = new AbortController();
  controller.abort();
  const calls = [];
  await assert.rejects(client(send, undefined, calls).send(spend, controller.signal), { name: "AbortError" });
  assert.deepEqual(calls, []);
});
