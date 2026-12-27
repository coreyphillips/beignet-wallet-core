import test from "node:test";
import assert from "node:assert/strict";
import { both, assetWallet, appStore, refusal, without, HASH, NOW, PRIMARY } from "./asset-fixture.js";
import { bech32Encode, convertBits } from "../src/payment-uri.js";
import { encodeFundingEnvelope } from "../src/funding-envelope.js";

/*
 * A channel takes a deposit in while it is still unconfirmed, and then its
 * coins are spent elsewhere (coreyphillips/beignet#2248). Six blocks after that
 * other spend the engine holds the channel: 90,000 sats that were in it before,
 * and the 60,000 of the deposit, which never arrived.
 */
const OPENING = "a0".repeat(32);
const DEPOSIT = "d1".repeat(32);
const NEXT = "d2".repeat(32);
const RIVAL = "e2".repeat(32);
const CHANNEL = "33".repeat(32);
const ADDRESS = bech32Encode("bc", [0, ...convertBits(new Array(20).fill(7), 8, 5, true)]);
const INVOICE = bech32Encode("lnbc500u", new Array(111).fill(0)); // 50,000 sats
const OPEN_INVOICE = bech32Encode("lnbc", new Array(111).fill(0));

const channel = (over = {}) => ({
  channelId: CHANNEL, peerPubkey: PRIMARY, state: "NORMAL", htlcUsable: true,
  localBalanceSats: 150000, remoteBalanceSats: 20000, capacitySats: 170000,
  fundingTxid: DEPOSIT, previousFundingTxids: [OPENING], lockedFundingTxids: [OPENING, DEPOSIT],
  ...over,
});
const conflict = (over = {}) => ({
  spliceTxid: DEPOSIT, conflictTxid: RIVAL, inputIndex: 1, height: 700,
  previousFundingTxid: OPENING, previousFundingOutputIndex: 0, exit: "earlier-funding-close", ...over,
});
const blocked = (exitBlockedBy) => conflict({ exit: "none", exitBlockedBy });
const held = (fundingConflict = conflict(), over = {}) =>
  channel({ htlcUsable: false, maxSendableSats: 0, fundingConflict, ...over });
const checked = (over = {}) => channel({
  htlcUsable: false,
  fundingCheck: { spliceTxid: DEPOSIT, conflictTxid: RIVAL, height: 700, depth: 2 },
  ...over,
});
/** Another channel of the same wallet, which takes payments. */
const other = channel({
  channelId: "44".repeat(32), localBalanceSats: 30000, remoteBalanceSats: 5000,
  fundingTxid: "a4".repeat(32), previousFundingTxids: undefined, lockedFundingTxids: ["a4".repeat(32)],
});

/** What the engine answers with the channel as it is in `channels`. */
const engine = (channels, over = {}) => ({
  "/channels": channels,
  "/balance": { onchain: 0, lightning: 0, conflictedSats: 90000 },
  "/liquidity": { maxSendableSats: 0 },
  "/utxos": [],
  "/fees/estimates": { normal: 2 },
  "/payment": refusal("NOT_FOUND", { module: false, status: 404 }),
  "/invoice/decode": ({ bolt11 }) => ({
    paymentHash: HASH, amountSats: bolt11 === INVOICE ? 50000 : null, timestamp: NOW / 1000, expiry: 3600,
  }),
  "/channel/splice-quote": { feeSats: 225, maxAmountSats: 25000 },
  ...over,
});
/** Before the other spend had a confirmation, and while it has a few. */
const live = { "/balance": { onchain: 0, lightning: 150000 }, "/liquidity": { maxSendableSats: 148000 } };
const checking = { "/balance": { onchain: 0, lightning: 150000 }, "/liquidity": { maxSendableSats: 0 } };
const wallet = (routes, options = {}) => assetWallet(routes, { assets: undefined, ...options });

const HOLD = {
  state: "held", sats: 90000, cancelled: { kind: "deposit", sats: 60000 }, exit: "close",
  channels: [{ channelId: CHANNEL, state: "held", exit: "close", txid: DEPOSIT, conflictTxid: RIVAL }],
};
const CHECK = {
  state: "checking", sats: 150000, cancelled: { kind: "transfer" },
  channels: [{ channelId: CHANNEL, state: "checking", txid: DEPOSIT, conflictTxid: RIVAL, confirmations: 2 }],
};

both("a channel held after a cancelled deposit says what it holds, why, and that a close returns it", async (options) => {
  const { client } = wallet(engine([held()]), options);
  const { fundingHold, balance, notes } = await client.snapshot();
  assert.deepEqual(fundingHold, HOLD);
  // In the total, as money coming back from a close is, and never among what
  // can be sent or what is on its way.
  assert.deepEqual(
    [balance.totalSats, balance.heldSats, balance.availableSats, balance.pendingSats],
    [90000, 90000, 0, 0],
  );
  assert.equal(Object.values(balance.pending).reduce((sum, part) => sum + part, 0), balance.pendingSats);
  assert.deepEqual(notes, [
    "90,000 sats are on hold, because a deposit was cancelled before it confirmed. Force close the channel to get them back.",
  ]);
});

test("the total falls by the cancelled deposit alone, and what is on chain stays beside it", async () => {
  const { client, routes } = wallet({
    ...engine([channel()], live), "/utxos": [{ height: 0, valueSats: 7000 }],
    "/balance": { onchain: 7000, lightning: 150000 },
  });
  const before = (await client.snapshot()).balance;
  assert.deepEqual([before.totalSats, before.availableSats, before.heldSats], [157000, 148000, undefined]);
  Object.assign(routes, engine([held()]), {
    "/utxos": [{ height: 0, valueSats: 7000 }], "/balance": { onchain: 7000, lightning: 0, conflictedSats: 90000 },
  });
  const { balance, notes } = await client.snapshot();
  assert.deepEqual([balance.totalSats, balance.pendingSats, balance.availableSats], [97000, 7000, 0]);
  assert.equal(notes[0], "7,000 sats arriving. Available after confirmation.");
});

for (const [why, blockedBy] of [
  ["a later commitment was signed after the adoption", "used-since"],
  ["its signature was not kept (adopted before this version)", "not-kept"],
  ["an earlier splice is still unconfirmed", "earlier-unconfirmed"],
  [`the earlier funding is already spent by ${RIVAL}`, "spent"],
  ["the kept signatures do not cover the commitment", "other"],
  ["Refusing to force close: this channel was restored from a backup", "other"],
])
  test(`a hold that no close ends says why in a word: ${blockedBy} (${why.slice(0, 24)})`, async () => {
    const { client } = wallet(engine([held(blocked(why))]));
    const { fundingHold, notes } = await client.snapshot();
    assert.equal(fundingHold.exit, "none");
    assert.deepEqual(fundingHold.channels, [{ ...HOLD.channels[0], exit: "none", blockedBy }]);
    assert.ok(!JSON.stringify(fundingHold).includes(why), "the engine's own words stay out");
    assert.deepEqual(notes, [
      "90,000 sats are on hold, because a deposit was cancelled before it confirmed. The wallet cannot close the channel safely right now.",
    ]);
  });

test("before the sixth confirmation the channel is being checked, and nothing leaves the total", async () => {
  const { client, routes } = wallet(engine([checked()], checking));
  const { fundingHold, balance, notes } = await client.snapshot();
  assert.deepEqual(fundingHold, CHECK);
  assert.deepEqual(
    [balance.totalSats, balance.availableSats, balance.pendingSats, "heldSats" in balance],
    [150000, 0, 0, false],
  );
  assert.deepEqual(notes, [
    "150,000 sats are in a channel that takes no payments while a transfer is being checked. It may not confirm.",
  ]);
  // The check ends well: the channel takes payments again, and nothing is left to say.
  Object.assign(routes, live, { "/channels": [channel()] });
  const after = await client.snapshot();
  assert.deepEqual([after.fundingHold, after.notes], [undefined, []]);
});

test("a channel that is only offline, or held for another reason, is not on hold after a deposit", async () => {
  for (const row of [
    channel({ htlcUsable: false }),
    channel({ htlcUsable: false, restoreRecencyUnproven: true }),
    channel({ state: "AWAITING_REESTABLISH", preReestablishState: "NORMAL", htlcUsable: false }),
    // What the host says of a channel that takes payments again is over.
    checked({ htlcUsable: true }),
  ]) {
    const { client } = wallet(engine([row], checking));
    const snapshot = await client.snapshot();
    assert.ok(!("fundingHold" in snapshot) && !("heldSats" in snapshot.balance), row.state);
  }
});

test("a held channel whose peer is away is still held, and one that closes or failed is not", async () => {
  const away = { state: "AWAITING_REESTABLISH", preReestablishState: "NORMAL" };
  for (const row of [held(conflict(), away), held(conflict(), { state: "SPLICING" })])
    assert.deepEqual((await wallet(engine([row])).client.snapshot()).fundingHold, HOLD);
  assert.deepEqual((await wallet(engine([checked(away)], checking)).client.snapshot()).fundingHold, CHECK);
  // The close has its own place in the balance, and a failed channel its own note.
  for (const [state, info] of [
    ["FORCE_CLOSED", { pendingCloseBalanceSats: 90000 }], ["CLOSED", {}], ["SHUTTING_DOWN", { pendingCloseBalanceSats: 90000 }],
    ["ERRORED", { erroredBalanceSats: 90000 }],
  ]) {
    const { client } = wallet(engine([held(conflict(), { state })], { "/info": info, "/balance": { onchain: 0, lightning: 0 } }));
    const snapshot = await client.snapshot();
    assert.deepEqual([snapshot.fundingHold, snapshot.balance.heldSats], [undefined, undefined], state);
    assert.equal(snapshot.balance.totalSats, state === "CLOSED" ? 0 : 90000, state);
  }
});

test("what was cancelled is named from the balance, and from the receipt where the engine kept no record", async () => {
  const cancelled = async (row, over = {}) =>
    (await wallet(engine([row], over)).client.snapshot()).fundingHold;
  // A payment out of several channels: the live figure is below the held one.
  assert.deepEqual((await cancelled(held(conflict(), { localBalanceSats: 40000 }))).cancelled, { kind: "payment", sats: 50000 });
  // The primary's own coin made the channel bigger: nothing of this wallet's moved.
  assert.deepEqual((await cancelled(held(conflict(), { localBalanceSats: 90000 }))).cancelled, { kind: "transfer" });
  // Taken in before the engine kept what a splice moved: its figure still counts it.
  const old = { "/balance": { onchain: 0, lightning: 0, conflictedSats: 150000, conflictedIncludesSplice: true } };
  assert.deepEqual(await cancelled(held(blocked("its signature was not kept (adopted before this version)")), old), {
    state: "held", sats: 150000, includesCancelled: true, cancelled: { kind: "transfer" }, exit: "none",
    channels: [{ ...HOLD.channels[0], exit: "none", blockedBy: "not-kept" }],
  });
  const paid = { "/direct-funding/received": [receipt()], "/receive/requests": { requests: [await savedRequest()] } };
  assert.deepEqual(
    (await cancelled(held(blocked("its signature was not kept (adopted before this version)")), { ...old, ...paid })).cancelled,
    { kind: "deposit", sats: 60000 },
  );
  assert.deepEqual((await cancelled(checked(), { ...checking, ...paid })).cancelled, { kind: "deposit", sats: 60000 });
});

test("two channels of one payment are held together, and one way out is a way out", async () => {
  const second = held(blocked("a later commitment was signed after the adoption"), { channelId: "55".repeat(32), localBalanceSats: 10000 });
  const { client } = wallet(engine([held(), second], { "/balance": { onchain: 0, lightning: 0, conflictedSats: 100000 } }));
  const { fundingHold } = await client.snapshot();
  assert.deepEqual([fundingHold.sats, fundingHold.exit, fundingHold.cancelled], [100000, "close", { kind: "deposit", sats: 60000 }]);
  assert.deepEqual(fundingHold.channels.map((c) => [c.channelId, c.exit, c.blockedBy]), [
    [CHANNEL, "close", undefined], ["55".repeat(32), "none", "used-since"],
  ]);
  // A held one speaks before one that is only being checked.
  const mixed = wallet(engine([checked({ channelId: "55".repeat(32) }), held()], { "/balance": { onchain: 0, lightning: 150000, conflictedSats: 90000 } }));
  const hold = (await mixed.client.snapshot()).fundingHold;
  assert.deepEqual([hold.state, hold.sats, hold.channels.map((c) => c.state)], ["held", 90000, ["held", "checking"]]);
});

test("a payment under way in a held channel is said, since nothing ends it before the hold does", async () => {
  const { client } = wallet(engine([held(conflict(), { htlcCount: 2 })]));
  assert.equal((await client.snapshot()).fundingHold.channels[0].paymentsUnderWay, 2);
});

test("a payer's funding put back by agreement is another case, and never told beside a hold", async () => {
  const lastSplice = { state: "conflicted", spliceTxid: DEPOSIT, conflictTxid: RIVAL, at: NOW };
  const both760 = async (channels, over) => {
    const { client, record } = wallet(engine(channels, over));
    record.lfbw = { ...record.lfbw, lastSplice };
    const { wallet: shown, fundingHold, notes } = await client.snapshot();
    return [shown.lfbw.lastSplice?.state, fundingHold?.state, notes.some((note) => note.includes("being restored"))];
  };
  assert.deepEqual(await both760([channel()], live), ["conflicted", undefined, true]);
  assert.deepEqual(await both760([held()]), [undefined, "held", false]);
  assert.deepEqual(await both760([checked()], checking), [undefined, "checking", false]);
});

test("a held channel is not a transfer that will confirm, and its money is not on its way", async () => {
  const over = { fundingConfirmed: false };
  const { client, record, routes } = wallet(engine([held(conflict(), over)], {
    "/balance": { onchain: 40000, lightning: 0, conflictedSats: 90000 }, "/utxos": [{ height: 690, valueSats: 40000 }],
  }));
  record.lfbw = { ...record.lfbw, lastChannelize: { at: NOW, action: "wait", reason: "channel-pending" } };
  const snapshot = await client.snapshot();
  assert.deepEqual(snapshot.notes, [
    "40,000 sats confirmed. They stay on chain while your channel is on hold.",
    "90,000 sats are on hold, because a deposit was cancelled before it confirmed. Force close the channel to get them back.",
  ]);
  assert.equal(snapshot.balance.pendingSats, 40000);
  // The same while it is only being checked, and as ever once it is over.
  Object.assign(routes, { "/channels": [checked(over)], "/balance": { onchain: 40000, lightning: 150000 } });
  assert.equal((await client.snapshot()).notes[0], "40,000 sats confirmed. They stay on chain while your channel is being checked.");
  Object.assign(routes, { "/channels": [channel(over)], "/liquidity": { maxSendableSats: 148000 } });
  assert.deepEqual((await client.snapshot()).notes, [
    "40,000 sats confirmed. They move once the current transfer confirms.",
    "150,000 sats are in a transfer that has not confirmed yet. You can send now. Bitcoin address payments complete after confirmation.",
  ]);
});

// --- sending

const ON_HOLD = {
  code: "FUNDS_HELD",
  message: "This money is on hold, because a deposit was cancelled before it confirmed. See Settings, Channel recovery.",
};
const BEING_CHECKED = {
  code: "FUNDS_HELD",
  message: "This channel takes no payments while a transfer is being checked. Try again in about an hour.",
};
for (const [name, row, over, refused] of [
  ["held", held(), {}, ON_HOLD], ["being checked", checked(), checking, BEING_CHECKED],
])
  both(`a payment says that the channel is ${name}, not that there is no route or no primary`, async (options) => {
    const { client, routes, asked } = wallet(engine([row], over), options);
    const sends = [
      { request: INVOICE }, { request: OPEN_INVOICE, amountSats: 1000 }, { request: OPEN_INVOICE, max: true },
      { request: ADDRESS, amountSats: 1000 }, { request: ADDRESS, max: true },
    ];
    for (const send of sends) await assert.rejects(client.prepareSend(send), refused, JSON.stringify(send).slice(-24));
    await assert.rejects(client.quoteMax({ request: OPEN_INVOICE }), refused);
    // Its peer being away is not the reason either.
    routes["/peers"] = [];
    for (const send of sends) await assert.rejects(client.prepareSend(send), refused, JSON.stringify(send).slice(-24));
    assert.deepEqual([asked("/payment/estimate").length, asked("/channel/splice-quote").length], [0, 0]);
  });

test("a payment that a second channel can make goes out, and one past it says how much is left to send", async () => {
  const two = engine([held(), other], {
    "/balance": { onchain: 0, lightning: 30000, conflictedSats: 90000 }, "/liquidity": { maxSendableSats: 29000 },
    "/payment/estimate": { estimatedFeeSats: 3 },
    "/invoice/pay-all/quote": ({ maxFeeMsat }) => ({
      debitMsat: "29000000", maxFeeMsat, minRecipientMsat: String(29000000n - BigInt(maxFeeMsat)), remainderMsat: "0", routeFound: true,
    }),
  });
  const { client } = wallet(two);
  assert.equal((await client.prepareSend({ request: OPEN_INVOICE, amountSats: 20000 })).amountSats, 20000);
  const some = (sats) => ({
    code: "FUNDS_HELD",
    message: `You can send up to ${sats} sats right now. The rest is on hold, because a deposit was cancelled before it confirmed.`,
  });
  await assert.rejects(client.prepareSend({ request: INVOICE }), some("29,000"));
  await assert.rejects(client.prepareSend({ request: ADDRESS, amountSats: 50000 }), some("25,000"));
  // More than the held money would cover: that is not what is missing.
  await assert.rejects(client.prepareSend({ request: OPEN_INVOICE, amountSats: 500000 }), { code: "INSUFFICIENT_FUNDS" });
  await assert.rejects(client.prepareSend({ request: ADDRESS, amountSats: 500000 }), { code: "INSUFFICIENT_FUNDS" });
  // All that can be sent goes, and the review says what stays and why.
  const all = await client.prepareSend({ request: OPEN_INVOICE, max: true });
  assert.deepEqual([all.keptSats, all.keptReason], [1000, "reserve"]);
  assert.deepEqual(all.warnings, ["90,000 sats stay in this wallet. They are on hold, because a deposit was cancelled before it confirmed."]);
});

test("an engine that cannot say why leaves the refusal as it was", async () => {
  const { client, routes } = wallet(engine([held()]));
  routes["/channels"] = refusal("INTERNAL_ERROR", { module: false, status: 500 });
  await assert.rejects(client.prepareSend({ request: INVOICE }), { code: "INSUFFICIENT_FUNDS" });
});

test("emptying the wallet is refused with the hold as the reason", async () => {
  const drain = refusal("DRAIN_BUSY", { module: false, message: "The home channel is not ready for a cooperative close" });
  const config = { defaultNetwork: "mainnet", supportedNetworks: ["mainnet"], lfbwAvailable: true, drainAvailable: true };
  const { client, routes } = wallet(engine([held()], { "/api/config": config, "/drain/quote": drain }));
  await assert.rejects(client.prepareDrain({ address: ADDRESS }), {
    code: "FUNDS_HELD",
    message: "This channel is on hold, because a deposit was cancelled before it confirmed. It cannot be emptied or closed together with your primary node. See Settings, Channel recovery.",
  });
  Object.assign(routes, checking, { "/channels": [checked()] });
  await assert.rejects(client.prepareDrain({ address: ADDRESS }), {
    code: "FUNDS_HELD", message: "This channel is being checked, because a transfer may not confirm. Try again in about an hour.",
  });
  Object.assign(routes, live, { "/channels": [channel()] });
  await assert.rejects(client.prepareDrain({ address: ADDRESS }), { code: "DRAIN_BUSY" });
});

// --- receiving

both("a receive meanwhile opens a new channel, and says so", async (options) => {
  const price = { accepted: true, withinCeilings: true, feeSats: 0, flatFeeSat: 0, feePpm: 0, lspPubkey: PRIMARY };
  const { client, routes } = wallet(engine([held()], { "/jit/quote": price }), options);
  const told = "Your channel is on hold, so this payment needs a new one.";
  assert.deepEqual((await client.quoteReceive({ amountSats: 30000 })).warnings, [told]);
  routes["/jit/quote"] = { ...price, feeSats: 300 };
  assert.deepEqual((await client.quoteReceive({ amountSats: 30000 })).warnings, [
    told, "300 sats are deducted if your primary provides new capacity.",
  ]);
  routes["/jit/quote"] = { accepted: false, reason: "The provider has no coins." };
  await assert.rejects(client.quoteReceive({ amountSats: 30000 }), {
    code: "RECEIVE_UNAVAILABLE", message: `${told} The provider has no coins.`,
  });
  Object.assign(routes, checking, { "/channels": [checked()], "/jit/quote": price });
  assert.deepEqual((await client.quoteReceive({ amountSats: 30000 })).warnings, [
    "Your channel is being checked, so this payment needs a new one.",
  ]);
  // A second channel that has the room takes it as ever.
  routes["/channels"] = [held(), { ...other, remoteBalanceSats: 40000 }];
  assert.deepEqual((await client.quoteReceive({ amountSats: 30000 })).warnings, []);
});

// --- history

const RECEIPT = "5e".repeat(32);
function receipt(over = {}) {
  return { receiptHash: RECEIPT, fundingTxid: DEPOSIT, channelId: CHANNEL, splice: true, amountSat: "60000", status: "PAID", paidAt: NOW, ...over };
}
/** A request whose payer funded the channel directly, as the host keeps it. */
async function savedRequest() {
  const { client, routes } = wallet(engine([channel({ remoteBalanceSats: 100000 })], live));
  Object.assign(routes, {
    "/address/new": { address: ADDRESS },
    "/invoice/create": { bolt11: bech32Encode("lnbc600u", new Array(111).fill(0)), paymentHash: HASH, amountSats: 60000, createdAt: NOW, expiry: 600 },
    "/invoice/decode": { paymentHash: HASH, amountSats: 60000, timestamp: NOW / 1000, expiry: 600 },
    "/direct-funding/request": {
      request: encodeFundingEnvelope({ nodeId: PRIMARY, expiresAt: NOW + 600000, amountSats: 60000, receiptHash: RECEIPT }),
      expiresAt: NOW + 600000,
    },
  });
  let saved;
  routes["/receive/requests"] = (body) => {
    if (body?.request) saved = { ...body.request, createdAt: NOW - 1000 };
    return body?.request ? { request: saved } : { requests: [] };
  };
  const request = await client.receive(await client.quoteReceive({ amountSats: 60000 }));
  assert.equal(request.paymentHash, HASH);
  return saved;
}
/** The engine's side once that request was paid by the deposit. */
const paidBy = async (channels, over = {}) => engine(channels, {
  "/receive/requests": { requests: [await savedRequest()] },
  "/receive/onchain": { address: ADDRESS, transactions: [] },
  "/direct-funding/received": [receipt()],
  ...over,
});
const history = async (client) =>
  (await client.snapshot()).activity.map((row) => [row.id, row.kind, row.status, row.amountSats, row.dropped === true]);
const PAID = [`payment:${HASH}`, "received", "completed", 60000, false];
const CANCELLED = [`payment:${HASH}`, "received", "failed", 60000, true];

both("the row of a deposit that was paid turns into one failed row, and stays so once the channel is gone", async (options) => {
  const store = appStore();
  const { client, routes } = wallet(await paidBy([channel()], live), { ...options, store });
  assert.deepEqual(await history(client), [PAID]);
  // Only being checked: nothing is known to be lost.
  Object.assign(routes, checking, { "/channels": [checked()] });
  assert.deepEqual(await history(client), [PAID]);
  const paidAt = (await client.snapshot()).activity[0].timestamp;

  Object.assign(routes, { ...engine([held()]) });
  const { activity } = await client.snapshot();
  assert.deepEqual(await history(client), [CANCELLED]);
  assert.deepEqual([activity[0].title, activity[0].timestamp], ["Deposit cancelled", paidAt]);
  assert.equal(activity[0].receiveRequest.paymentHash, HASH);
  assert.equal((await client.getReceiveStatus(activity[0].receiveRequest)).phase, "waiting", "the request is not paid");

  // Closed on the earlier funding, and then swept: the engine's receipt says
  // PAID for good, and the channel lists the splice among its fundings.
  const closed = held(conflict(), { state: "FORCE_CLOSED" });
  Object.assign(routes, { "/channels": [closed], "/balance": { onchain: 0, lightning: 0 }, "/info": { pendingCloseBalanceSats: 90000 } });
  assert.deepEqual(await history(client), [CANCELLED]);
  routes["/channels"] = [without({ ...closed, state: "CLOSED" }, "fundingConflict")];
  assert.deepEqual(await history(client), [CANCELLED]);
  assert.deepEqual(await history(wallet({ ...routes }, { ...options, store }).client), [CANCELLED], "after a new start");
  // The request itself may be forgotten; what became of the deposit is not.
  const later = wallet({ ...routes, "/receive/requests": { requests: [] }, "/direct-funding/received": [] }, { ...options, store });
  assert.deepEqual(await history(later.client), [CANCELLED]);
});

both("a hold that lifts gives the deposit's row back", async (options) => {
  const store = appStore();
  const { client, routes } = wallet(await paidBy([held()]), { ...options, store });
  assert.deepEqual(await history(client), [CANCELLED]);
  Object.assign(routes, live, { "/channels": [channel()] });
  assert.deepEqual(await history(client), [PAID]);
  const row = (await client.snapshot()).activity[0];
  assert.deepEqual([row.title, row.receiveStatus.phase, "dropped" in row], ["Payment received", "completed", false]);
  assert.deepEqual(await history(wallet({ ...routes }, { ...options, store }).client), [PAID]);
});

test("a host that remembers says of a deposit that it was cancelled, also to a page that never saw the hold", async () => {
  const closed = channel({ state: "CLOSED", htlcUsable: false });
  const { client, routes } = wallet(await paidBy([closed], {
    "/balance": { onchain: 90000, lightning: 0 }, "/direct-funding/received": [receipt({ cancelled: true })],
  }));
  assert.deepEqual(await history(client), [CANCELLED]);
  // Without the host's word the engine's receipt is all there is.
  routes["/direct-funding/received"] = [receipt()];
  assert.deepEqual(await history(wallet({ ...routes }).client), [PAID]);
});

test("a deposit taken in on top of a cancelled one is gone with it", async () => {
  const row = held(conflict(), { fundingTxid: NEXT, previousFundingTxids: [OPENING, DEPOSIT], lockedFundingTxids: [OPENING, DEPOSIT, NEXT] });
  const { client, routes } = wallet(await paidBy([row], { "/direct-funding/received": [receipt({ fundingTxid: NEXT })] }));
  assert.deepEqual(await history(client), [CANCELLED]);
  // One before it is in the channel for good.
  routes["/direct-funding/received"] = [receipt({ fundingTxid: OPENING })];
  assert.deepEqual(await history(wallet({ ...routes }).client), [PAID]);
});

for (const [way, paid] of [
  ["over Lightning", { "/payments": [{ paymentHash: HASH, direction: "INCOMING", status: "COMPLETED", amountSats: 60000, createdAt: NOW + 5000 }] }],
  ["to its address", { "/receive/onchain": { address: ADDRESS, transactions: [{ txid: RIVAL, amountSats: 60000, confirmed: true }] } }],
])
  test(`a request paid again ${way} shows that payment, and the cancelled deposit keeps a row`, async () => {
    const store = appStore();
    const { client, routes, clock } = wallet(await paidBy([held()]), { store });
    assert.deepEqual(await history(client), [CANCELLED]);
    clock.now += 60000;
    Object.assign(routes, paid);
    const sorted = (rows) => rows.sort(([a], [b]) => a.localeCompare(b));
    const expected = [[`funding:${DEPOSIT}`, "received", "failed", 60000, true], PAID];
    assert.deepEqual(sorted(await history(client)), expected);
    assert.deepEqual(sorted(await history(client)), expected, "read again");
    // The engine lists neither any more, and the channel is gone.
    Object.assign(routes, { "/payments": [], "/channels": [], "/direct-funding/received": [], "/balance": { onchain: 0, lightning: 0 } });
    assert.deepEqual(sorted(await history(wallet({ ...routes }, { store }).client)), expected);
  });

test("a stored row that claims to be a cancelled deposit is read with the same care as any other", async () => {
  const store = appStore();
  const { client, routes } = wallet(await paidBy([held()]), { store });
  await client.snapshot();
  const [row] = store.rows();
  assert.deepEqual([row.status, row.dropped, row.receiveStatus.fundingTxid], ["failed", true, DEPOSIT]);
  store.put([
    { ...row, junk: "x" }, { ...row, id: "a", reference: "a", receiveStatus: undefined },
    { ...row, id: "b", reference: "b", dropped: "yes" }, { ...row, id: "c", reference: "c", receiveStatus: { ...row.receiveStatus, method: "bitcoin" } },
  ]);
  Object.assign(routes, { "/channels": [], "/direct-funding/received": [], "/receive/requests": { requests: [] } });
  const { activity } = await wallet({ ...routes }, { store }).client.snapshot();
  assert.deepEqual(activity.map((entry) => entry.id), [`payment:${HASH}`]);
  assert.ok(!("junk" in activity[0]));
});
