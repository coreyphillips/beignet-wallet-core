import test from "node:test";
import assert from "node:assert/strict";
import {
  DEMO_ASSETS,
  DemoWalletClient,
  assetMessage,
  mergeActivity,
} from "../src/index.js";
import { bech32Encode } from "../src/payment-uri.js";
import {
  DOLLAR, HASH, NOW, SWITCH, TXID,
  appStore, asUnit, assetChannel, assetWallet, both, dollar, gold, holdsBitcoin, lost, plainChannel, refusal, settle,
  state, without,
} from "./asset-fixture.js";

// A wallet holds one unit at a time: bitcoin, or one asset whose units travel
// in an asset channel with its primary. What an app shows must never be a
// wrong zero, nor take the bitcoin under the units for the wallet's balance.
const MAX = "18446744073709551615";

// The bitcoin wallet.

both("a wallet whose record does not name assets asks no asset route and gets no new field", async (options) => {
  for (const assets of [undefined, false, null, "true", 1]) {
    const { client, calls } = assetWallet(holdsBitcoin, { ...options, assets });
    const snapshot = await client.snapshot();
    assert.deepEqual(Object.keys(snapshot).sort(),
      ["activity", "balance", "demo", "notes", "primary", "updatedAt", "wallet"]);
    assert.equal("assets" in snapshot.wallet, false);
    assert.deepEqual(calls.filter(({ path }) => path.startsWith("/x/")), []);
  }
});

both("a wallet whose record does not name assets is refused a list of them without asking", async (options) => {
  const { client, calls } = assetWallet(holdsBitcoin, { ...options, assets: undefined });
  await assert.rejects(client.listAssets(), { code: "ASSETS_UNAVAILABLE", message: assetMessage("ASSETS_UNAVAILABLE") });
  assert.deepEqual(calls.filter(({ path }) => path.startsWith("/x/")), []);
});

both("a wallet that can hold assets and holds bitcoin shows the same bitcoin", async (options) => {
  const plain = await assetWallet(holdsBitcoin, { ...options, assets: undefined }).client.snapshot();
  // A wallet that has no channel yet has no unit to name.
  for (const named of ["bitcoin", null]) {
    const { client } = assetWallet({
      ...holdsBitcoin, "/x/assets/state": { ...holdsBitcoin["/x/assets/state"], unit: named },
    }, options);
    const { unit, conversion, wallet, notes, ...rest } = await client.snapshot();
    assert.equal(unit, null);
    assert.equal(conversion, null);
    assert.deepEqual({ ...rest, wallet: without(wallet, "assets") }, without(plain, "notes"));
    // Coins on chain do not move into its channel, as they do into a plain wallet's.
    assert.match(plain.notes.join(" "), /^2,000 sats confirmed\. They move at/);
    assert.deepEqual(notes, ["2,000 sats are on chain, not in your channel. You cannot pay with them."]);
  }
});

both("the wallet's record says that its engine has the asset module", async (options) => {
  const { client } = assetWallet({}, options);
  assert.equal((await client.snapshot()).wallet.assets, true);
  assert.equal((await client.listWallets())[0].assets, true);
});

// The balance.

both("a snapshot carries the asset held and its balance, and bitcoin's figures stay bitcoin's", async (options) => {
  const { client } = assetWallet({}, options);
  const { unit, assetBalance, assetSend, assetReceive, assetError, conversion, balance, notes } = await client.snapshot();
  assert.deepEqual(unit, asUnit(dollar));
  assert.deepEqual(assetBalance,
    { totalUnits: "123758", availableUnits: "120000", receivableUnits: "376242", sendablePayments: 41, onChainUnits: "0" });
  assert.deepEqual(assetSend, { maxUnits: "120000" });
  assert.deepEqual(assetReceive, { maxUnits: "376242" });
  assert.equal(assetError, undefined);
  assert.equal(conversion, null);
  // 21,000 sats lie under the units, and 79,000 of the primary's opposite them.
  assert.equal(balance.totalSats, 24000);
  assert.equal(balance.availableSats, 0);
  assert.equal(balance.receivableSats, 0);
  assert.equal(notes.some((note) => /asset|unit/i.test(note)), false);
});

both("the largest balance there can be arrives exactly", async (options) => {
  const { client } = assetWallet({
    "/x/assets/state": state({ assetBalance: { ...state().assetBalance, totalUnits: MAX }, send: { maxUnits: MAX, reason: null } }),
  }, options);
  const snapshot = await client.snapshot();
  assert.equal(snapshot.assetBalance.totalUnits, MAX);
  assert.equal(snapshot.assetSend.maxUnits, MAX);
});

both("what stops a send or a receive arrives as a code", async (options) => {
  const { client } = assetWallet({
    "/x/assets/state": state({
      send: { maxUnits: "0", reason: "CHANNEL_BITCOIN_SHORT" },
      receive: { maxUnits: null, reason: "Your primary says: call me" },
    }),
  }, options);
  const { assetSend, assetReceive } = await client.snapshot();
  assert.deepEqual(assetSend, { maxUnits: "0", reason: "CHANNEL_BITCOIN_SHORT" });
  assert.match(assetMessage(assetSend.reason), /no bitcoin left to carry a payment/);
  // Text in place of a code still stops it, and is not passed on.
  assert.deepEqual(assetReceive, { maxUnits: null, reason: "INVALID_RESPONSE" });
});

both("an asset channel is never room, funding or trouble of the wallet's bitcoin", async (options) => {
  const opening = {
    ...assetChannel, channelId: "33".repeat(32), state: "AWAITING_FUNDING_CONFIRMED", htlcUsable: false,
    fundingTxid: TXID, restoreRecencyUnproven: true,
  };
  const { client } = assetWallet({
    ...holdsBitcoin,
    "/balance": { onchain: 2000, lightning: 200000, assetChannelSats: 42000 },
    "/channels": [plainChannel, { ...assetChannel, forceCloseAvailable: true }, opening],
    "/transactions": [{ txid: TXID, type: "sent", valueSats: -21000, feeSats: 200, confirmed: false, timestamp: NOW }],
    "/x/assets/state": state(),
  }, options);
  const { balance, notes, activity, forceCloseChannelId } = await client.snapshot();
  assert.equal(balance.totalSats, 202000);
  assert.equal(balance.pending.openingSats, 0);
  assert.equal(balance.receivableSats, 100000);
  // A drain that closes it would name no units.
  assert.equal(forceCloseChannelId, undefined);
  assert.equal(notes.some((note) => /held while/.test(note)), false);
  // Its funding is still the wallet's own transfer.
  assert.equal(activity[0].kind, "transfer");
});

both("an asset the module gives by its ID alone gets the names the wallet has read", async (options) => {
  const store = appStore();
  const wallet = assetWallet({
    "/x/assets/state": state({ unit: DOLLAR }), "/x/assets/assets": [dollar],
    "/payments": [carrier], "/x/assets/history": [sent()],
  }, { ...options, store });
  assert.deepEqual((await wallet.client.snapshot()).unit,
    asUnit({ assetId: DOLLAR, name: null, ticker: null, decimals: null, source: null }));
  await wallet.client.listAssets();
  const { unit, notes, activity } = await wallet.client.snapshot();
  assert.deepEqual(unit, asUnit(dollar));
  assert.deepEqual(activity[0].asset.unit, asUnit(dollar));
  assert.equal(notes.some((note) => /whole units/.test(note)), false);
  // After a relaunch the saved row still names it, from the first snapshot on.
  const relaunched = assetWallet({ "/x/assets/state": state({ unit: DOLLAR }) }, { ...options, store });
  assert.deepEqual((await relaunched.client.snapshot()).unit, asUnit(dollar));
  // What the module says itself comes before what the primary's list said.
  wallet.routes["/x/assets/state"] = state({ unit: { ...dollar, name: "Its own name", decimals: 6 } });
  const own = (await wallet.client.snapshot()).unit;
  assert.equal(own.name, "Its own name");
  assert.equal(own.decimals, 6);
});

both("what a send of everything keeps back does not count the sats under an asset", async (options) => {
  const { client } = assetWallet({
    ...holdsBitcoin,
    "/channels": [{ ...plainChannel, localReserveWaived: true }, { ...assetChannel, state: "SHUTTING_DOWN" }],
    "/invoice/decode": { paymentHash: HASH, amountSats: null, timestamp: NOW / 1000 - 60, expiry: 3600 },
    "/invoice/pay-all/quote": ({ maxFeeMsat }) => ({
      debitMsat: "200000000", maxFeeMsat, minRecipientMsat: String(200000000n - BigInt(maxFeeMsat)), routeFound: true, remainderMsat: "0",
    }),
  }, options);
  const { keptSats, keptReason } = await client.quoteMax({ request: bech32Encode("lnbc", new Array(111).fill(0)) });
  assert.deepEqual({ keptSats, keptReason }, { keptSats: 0, keptReason: "none" });
});

both("units on chain are told apart from the balance, also once there is no channel", async (options) => {
  const onChain = { assets: [{ assetId: DOLLAR, units: "5000" }, { assetId: "b2".repeat(32), units: "0" }, null, { units: "7" }], reason: null };
  for (const over of [{}, { "/x/assets/state": { ...holdsBitcoin["/x/assets/state"], unit: null } }]) {
    const wallet = assetWallet(over, options);
    await wallet.client.snapshot();
    wallet.routes["/x/assets/state"] = { ...wallet.routes["/x/assets/state"], onChain };
    const { assetsOnChain, notes } = await wallet.client.snapshot();
    assert.deepEqual(assetsOnChain, [{ unit: over["/x/assets/state"]
      ? asUnit({ assetId: DOLLAR, name: null, ticker: null, decimals: null, source: null }) : asUnit(dollar), units: "5000" }]);
    assert.equal(notes.some((note) => /on chain, outside your channel/.test(note)), true);
  }
  assert.equal("assetsOnChain" in await assetWallet({}, options).client.snapshot(), false);
});

both("what is back on chain while the channel closes is not said to be outside the balance", async (options) => {
  const { client } = assetWallet({ "/x/assets/state": state({
    channel: { channelId: assetChannel.channelId, state: "closing", held: false, closing: true },
    assetBalance: { totalUnits: "1000", availableUnits: "0", receivableUnits: "0", sendablePayments: null, onChainUnits: "950" },
    onChain: { assets: [{ assetId: DOLLAR, units: "950" }], reason: null },
    send: { maxUnits: "0", reason: "CHANNEL_CLOSING" }, receive: { maxUnits: "0", reason: "CHANNEL_CLOSING" },
  }) }, options);
  const { assetBalance, assetsOnChain, notes } = await client.snapshot();
  assert.deepEqual([assetBalance.totalUnits, assetsOnChain[0].units], ["1000", "950"]);
  assert.equal(notes.some((note) => /not in your balance/.test(note)), false);
  assert.equal(notes.some((note) => /channel is closing/.test(note)), true);
});

both("another channel of units that closes is told of beside the balance", async (options) => {
  for (const [othersClosing, tells] of [[1, true], [0, false], [undefined, false], ["1", false]]) {
    const { notes } = await assetWallet({ "/x/assets/state": state({ othersClosing }) }, options).client.snapshot();
    assert.equal(notes.some((note) => /^Another channel that held assets is closing/.test(note)), tells);
  }
});

both("units on chain that cannot be read are not known, never none", async (options) => {
  for (const onChain of [{ assets: null, reason: "RECORDS_UNREADABLE" }, { assets: {} }, null, undefined])
    for (const over of [{}, { unit: null, assetBalance: null, send: { maxUnits: "0", reason: "NO_CHANNEL" } }]) {
      const { client } = assetWallet({ "/x/assets/state": state({ ...over, onChain }) }, options);
      const { assetsOnChain, assetError, notes } = await client.snapshot();
      assert.equal(assetsOnChain, null);
      assert.equal(notes.some((note) => /assets on chain is not known/.test(note)), true);
      assert.equal(notes.some((note) => /outside your channel/.test(note)), false);
      // The balance of the channel is another matter.
      assert.equal(assetError, undefined);
    }
});

both("a wallet whose asset names no decimals says that its amounts are whole units", async (options) => {
  const { client } = assetWallet({ "/x/assets/state": state({ unit: gold }) }, options);
  const { unit, notes } = await client.snapshot();
  assert.equal(unit.decimals, null);
  assert.equal(notes.some((note) => /whole units/.test(note)), true);
});

// A balance that is not known.

const unreadable = [
  ["a refusal", refusal("PEER_UNREACHABLE"), "PEER_UNREACHABLE"],
  ["a refusal with a new code", refusal("SOMETHING_NEW"), "SOMETHING_NEW"],
  ["a module that is not running", refusal("EXTENSION_UNAVAILABLE", { module: false, status: 503 }), "EXTENSION_UNAVAILABLE"],
  ["a lost answer", lost(), { host: "NETWORK_ERROR", embedded: "ENGINE_UNAVAILABLE" }],
  ["nothing", () => null, "INVALID_RESPONSE"],
  ["text", "ok", "INVALID_RESPONSE"],
  ["a list", [], "INVALID_RESPONSE"],
  ["no unit", without(state(), "unit"), "INVALID_RESPONSE"],
  ["a unit without an ID", state({ unit: { name: "Test Dollar", decimals: 2 } }), "INVALID_RESPONSE"],
  ["a unit with half an ID", state({ unit: { ...dollar, assetId: DOLLAR.slice(2) } }), "INVALID_RESPONSE"],
  ["bitcoin in other words", state({ unit: "BTC" }), "INVALID_RESPONSE"],
  // The module answers, and cannot tell what its channel holds.
  ["records it cannot read", state({
    unit: null, assetBalance: { totalUnits: null, availableUnits: null, reason: "RECORDS_UNREADABLE" },
    send: { maxUnits: null, reason: "RECORDS_UNREADABLE" }, receive: { maxUnits: null, reason: "RECORDS_UNREADABLE" },
  }), "RECORDS_UNREADABLE"],
  ["several channels", state({
    unit: null, assetBalance: null,
    send: { maxUnits: null, reason: "SEVERAL_CHANNELS" }, receive: { maxUnits: null, reason: "SEVERAL_CHANNELS" },
  }), "SEVERAL_CHANNELS"],
  ["no unit and no limits", state({ unit: null, assetBalance: null, send: null, receive: null }), "INVALID_RESPONSE"],
];
both("an asset part that does not read leaves the balance unknown and the bitcoin part whole", async (options) => {
  const good = await assetWallet({}, options).client.snapshot();
  for (const [what, answer, code] of unreadable) {
    const { client } = assetWallet({ "/x/assets/state": answer }, options);
    const snapshot = await client.snapshot();
    // The engine's own balance shows a channel that holds units.
    assert.equal(snapshot.unit, "unknown", what);
    assert.equal(snapshot.assetBalance, null, what);
    const expected = code[options.transport] ?? code;
    assert.deepEqual(snapshot.assetError, { code: expected, message: assetMessage(expected) }, what);
    assert.deepEqual(snapshot.assetSend, { maxUnits: null, reason: expected }, what);
    assert.deepEqual(snapshot.assetReceive, { maxUnits: null, reason: expected }, what);
    // What the module does say stands, and it says that there is nothing else.
    const says = answer.unit === null;
    assert.deepEqual([snapshot.conversion, snapshot.assetsOnChain], says ? [null, undefined] : [undefined, null], what);
    assert.deepEqual(snapshot.balance, good.balance, what);
    assert.equal(snapshot.notes.some((note) => /asset balance is not known/.test(note)), true, what);
    assert.doesNotMatch(JSON.stringify(snapshot), /Internal words|socket closed|worker gone/, what);
  }
});

both("a module that cannot tell what a channel holds still tells of its switch and of units on chain", async (options) => {
  const wallet = assetWallet({}, options);
  await wallet.client.snapshot();
  wallet.routes["/x/assets/state"] = state({
    unit: null, assetBalance: { totalUnits: null, reason: "RECORDS_UNREADABLE" },
    send: { maxUnits: null, reason: "RECORDS_UNREADABLE" }, receive: { maxUnits: null, reason: "RECORDS_UNREADABLE" },
    conversion: { id: SWITCH, phase: "stuck", to: "bitcoin", txid: TXID },
    onChain: { assets: [{ assetId: DOLLAR, units: "5000" }], reason: null },
  });
  const { unit, assetBalance, conversion, assetsOnChain } = await wallet.client.snapshot();
  assert.deepEqual([unit, assetBalance], [asUnit(dollar), null]);
  assert.equal(conversion.phase, "stuck");
  assert.deepEqual(assetsOnChain, [{ unit: asUnit(dollar), units: "5000" }]);
});

both("a balance that does not read is not known, and the rest of the asset part stays", async (options) => {
  const { assetBalance } = state();
  for (const answer of [null, undefined, {}, without(assetBalance, "totalUnits"),
    ...[123758, "-1", "1.5", "", "0x10", "18446744073709551616", null].map((totalUnits) => ({ ...assetBalance, totalUnits }))]) {
    const { client } = assetWallet({ "/x/assets/state": state({ assetBalance: answer }) }, options);
    const snapshot = await client.snapshot();
    assert.equal(snapshot.assetBalance, null);
    assert.equal(snapshot.assetError.code, "INVALID_RESPONSE");
    assert.deepEqual(snapshot.unit, asUnit(dollar));
    assert.deepEqual(snapshot.assetReceive, { maxUnits: "376242" });
    assert.equal(snapshot.conversion, null);
  }
  // The module can say why.
  const told = assetWallet({
    "/x/assets/state": state({ assetBalance: { totalUnits: null, reason: "RECORDS_UNREADABLE" } }),
  }, options);
  assert.deepEqual((await told.client.snapshot()).assetError,
    { code: "RECORDS_UNREADABLE", message: assetMessage("RECORDS_UNREADABLE") });
  // One part that does not read is the only one not known.
  const { client } = assetWallet({
    "/x/assets/state": state({ assetBalance: { totalUnits: "5", availableUnits: 5, sendablePayments: -1, onChainUnits: "0" } }),
  }, options);
  const snapshot = await client.snapshot();
  assert.deepEqual(snapshot.assetBalance,
    { totalUnits: "5", availableUnits: null, receivableUnits: null, sendablePayments: null, onChainUnits: "0" });
  assert.equal(snapshot.assetError, undefined);
});

both("an asset once seen stays named while its balance cannot be read", async (options) => {
  const wallet = assetWallet({}, options);
  await wallet.client.snapshot();
  wallet.routes["/x/assets/state"] = refusal("ASSETS_STARTING", { status: 503 });
  const snapshot = await wallet.client.snapshot();
  assert.deepEqual(snapshot.unit, asUnit(dollar));
  assert.equal(snapshot.assetBalance, null);
  // It had no switch under way then, which says nothing about now.
  assert.equal("conversion" in snapshot, false);
  // Another wallet of the same client knows nothing of it.
  wallet.routes["/api/wallets/wallet-2"] = { id: "wallet-2", network: "mainnet", assets: true, lfbw: { enabled: true, setup: "ready" } };
  wallet.routes["/api/wallets/wallet-2/activity"] = [];
  wallet.client.selectWallet("wallet-2");
  assert.equal((await wallet.client.snapshot()).unit, "unknown");
});

both("a bitcoin wallet whose asset module does not answer still shows its bitcoin", async (options) => {
  const wallet = assetWallet({ ...holdsBitcoin, "/x/assets/state": refusal("ASSETS_STARTING", { status: 503 }) }, options);
  const snapshot = await wallet.client.snapshot();
  assert.equal(snapshot.unit, null);
  assert.equal(snapshot.assetBalance, null);
  assert.equal(snapshot.assetError.code, "ASSETS_STARTING");
  assert.equal(snapshot.assetsOnChain, null);
  assert.equal(snapshot.balance.availableSats, 190000);
  assert.equal(snapshot.notes.some((note) => /asset/i.test(note)), false);
  // It last said bitcoin, but the engine now shows a channel that is closing with units in it.
  wallet.routes["/x/assets/state"] = holdsBitcoin["/x/assets/state"];
  await wallet.client.snapshot();
  wallet.routes["/x/assets/state"] = lost();
  wallet.routes["/balance"] = { onchain: 2000, lightning: 0, assetChannelClosingSats: 21000 };
  assert.equal((await wallet.client.snapshot()).unit, "unknown");
});

both("an asset module that never answers holds a snapshot up for five seconds at most", async (options, t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const never = () => new Promise(() => {});
  const { client } = assetWallet({ "/x/assets/state": never, "/x/assets/history": never }, options);
  let snapshot;
  client.snapshot().then((value) => { snapshot = value; });
  await settle();
  t.mock.timers.tick(4999);
  await settle();
  assert.equal(snapshot, undefined);
  t.mock.timers.tick(1);
  await settle();
  assert.equal(snapshot.unit, "unknown");
  assert.equal(snapshot.assetBalance, null);
  assert.equal(snapshot.assetError.code, "ASSETS_TIMEOUT");
  assert.equal(snapshot.balance.totalSats, 24000);
});

both("the balance and the history fail one without the other", async (options) => {
  const history = [sent()];
  const noHistory = await assetWallet({ "/payments": [carrier], "/x/assets/history": lost() }, options).client.snapshot();
  assert.equal(noHistory.assetBalance.totalUnits, "123758");
  assert.equal(noHistory.assetError, undefined);
  assert.deepEqual(noHistory.activity[0].asset, { unit: "unknown", units: null });
  const noState = await assetWallet({ "/payments": [carrier], "/x/assets/state": lost(), "/x/assets/history": history }, options)
    .client.snapshot();
  assert.equal(noState.assetBalance, null);
  assert.equal(noState.activity[0].asset.units, "1250");
});

// Payments.

/** The engine's record of a payment in units: the bitcoin that carried it, and what it was worth to the payee. */
const carrier = {
  paymentHash: HASH, direction: "OUTGOING", status: "COMPLETED", amountSats: 354, feeSats: 1,
  auxiliary: true, auxiliaryValueSats: 2100, createdAt: NOW - 61000, completedAt: NOW - 60000,
  metadata: { description: "Coffee" },
};
const incoming = { ...without(carrier, "auxiliaryValueSats"), direction: "INCOMING", amountSats: 2100, feeSats: undefined };
/** The module's row of the same payment. */
const sent = (over) =>
  ({ id: HASH, kind: "send", at: NOW - 60500, assetId: DOLLAR, units: "1250", sats: 2101, phase: "paid", ...over });
const received = (over) => sent({ id: "quote-of-the-receive", kind: "receive", paymentHash: HASH, ...over });
const invoice = {
  paymentHash: HASH, status: "PENDING", amountSats: 2100, description: "Lunch", createdAt: NOW - 60000, expiry: 600, bolt11: "lnbc1test",
};
const only = async (client) => {
  const { activity } = await client.snapshot();
  assert.equal(activity.length, 1, JSON.stringify(activity));
  return activity[0];
};

both("an asset payment is one row, in the units of its asset", async (options) => {
  const { client } = assetWallet({ "/payments": [carrier], "/x/assets/history": [sent({ feeUnits: "3" })] }, options);
  assert.deepEqual(await only(client), {
    id: `payment:${HASH}`, kind: "sent", title: "Payment sent", description: "Coffee",
    // Neither the 354 sats that carried it nor their fee.
    amountSats: 2101, feeSats: 0, feeKnown: false, feeEstimated: false,
    status: "completed", timestamp: NOW - 60000, reference: HASH, paymentHash: HASH,
    asset: { unit: asUnit(dollar), units: "1250", feeUnits: "3" },
  });
  const other = assetWallet({ "/payments": [incoming], "/x/assets/history": [received()] }, options);
  const row = await only(other.client);
  assert.equal(row.kind, "received");
  assert.equal(row.amountSats, 2101);
  assert.deepEqual(row.asset, { unit: asUnit(dollar), units: "1250" });
});

both("a payment only one of the two lists is still one row", async (options) => {
  const forgotten = await only(assetWallet({ "/x/assets/history": [sent()] }, options).client);
  assert.equal(forgotten.id, `payment:${HASH}`);
  assert.equal(forgotten.kind, "sent");
  assert.equal(forgotten.timestamp, NOW - 60500);
  assert.equal(forgotten.asset.units, "1250");
  // The engine marks it, and the module does not say what it was.
  const unnamed = await only(assetWallet({ "/payments": [carrier] }, options).client);
  assert.deepEqual(unnamed.asset, { unit: "unknown", units: null });
  assert.equal(unnamed.amountSats, 2100);
  assert.equal(unnamed.feeKnown, false);
  const unpriced = await only(assetWallet({ "/payments": [without(carrier, "auxiliaryValueSats")] }, options).client);
  assert.equal(unpriced.amountSats, 0);
});

both("a payment ends when either side says so, and is uncertain when the module is", async (options) => {
  for (const [engine, phase, status] of [
    ["PENDING", "sending", "pending"],
    ["PENDING", "uncertain", "uncertain"],
    ["PENDING", "a new phase", "uncertain"],
    ["PENDING", "failed", "failed"],
    ["PENDING", "paid", "completed"],
    ["FAILED", "failed", "failed"],
    ["COMPLETED", "sending", "completed"],
    ["COMPLETED", "uncertain", "completed"],
  ]) {
    const { client } = assetWallet({
      "/payments": [{ ...carrier, status: engine }], "/x/assets/history": [sent({ phase })],
    }, options);
    assert.equal((await only(client)).status, status, `${engine} and ${phase}`);
  }
});

both("of several entries for one payment the newest counts", async (options) => {
  const entries = [sent({ at: NOW - 3000, phase: "failed", units: "1" }), sent({ at: NOW - 1000 }), sent({ at: NOW - 2000, phase: "uncertain" })];
  for (const history of [entries, entries.toReversed()]) {
    const row = await only(assetWallet({ "/x/assets/history": history }, options).client);
    assert.equal(row.status, "completed");
    assert.equal(row.asset.units, "1250");
  }
});

both("a row that names its asset names it for the others", async (options) => {
  const { client } = assetWallet({
    "/x/assets/history": [sent({ assetId: gold.assetId }), sent({ id: "cc".repeat(32), unit: { ...gold, decimals: 3 } })],
  }, options);
  const { activity } = await client.snapshot();
  assert.equal(activity.length, 2);
  for (const row of activity) assert.deepEqual(row.asset.unit, asUnit({ ...gold, decimals: 3 }));
});

both("a request in units is asked, paid or expired in units", async (options) => {
  const wallet = assetWallet({ "/invoices": [invoice], "/x/assets/history": [received({ phase: "waiting" })] }, options);
  const asked = await only(wallet.client);
  assert.equal(asked.kind, "request");
  assert.equal(asked.status, "pending");
  assert.equal(asked.description, "Lunch");
  assert.equal(asked.receiveRequest.bolt11, "lnbc1test");
  assert.deepEqual(asked.asset, { unit: asUnit(dollar), units: "1250" });
  wallet.routes["/x/assets/history"] = [received({ phase: "expired" })];
  assert.equal((await only(wallet.client)).status, "expired");
  // The module heard of the payment before the engine's list did.
  wallet.routes["/x/assets/history"] = [received()];
  const paid = await only(wallet.client);
  assert.equal(paid.kind, "received");
  assert.equal(paid.title, "Payment received");
  assert.equal(paid.status, "completed");
  assert.equal(paid.receiveRequest.bolt11, "lnbc1test");
  // The engine marks an invoice that asset payments paid.
  const marked = await only(assetWallet({ "/invoices": [{ ...invoice, status: "PAID", auxiliary: true }] }, options).client);
  assert.deepEqual(marked.asset, { unit: "unknown", units: null });
});

both("history rows that do not read are left out one by one", async (options) => {
  const { client } = assetWallet({
    "/x/assets/history": [null, 5, "x", {}, { kind: "send" }, sent({ id: "no-hash" }), received({ paymentHash: "ab" }),
      sent({ kind: "gift" }), sent({ at: "yesterday" }), { id: "s", kind: "switch", phase: "done", at: NOW }, sent({ units: 1250 })],
  }, options);
  const row = await only(client);
  assert.deepEqual(row.asset, { unit: asUnit(dollar), units: null });
});

both("a payment keeps its own asset and its exact units for good", async (options) => {
  const store = appStore();
  const wallet = assetWallet({ "/payments": [carrier], "/x/assets/history": [sent({ units: MAX })] }, { ...options, store });
  await wallet.client.snapshot();
  assert.deepEqual(store.rows()[0].asset, { unit: asUnit(dollar), units: MAX });
  // The wallet moves on to gold, and the old row comes with its ID alone.
  wallet.routes["/x/assets/state"] = state({ unit: gold });
  assert.deepEqual((await only(wallet.client)).asset, { unit: asUnit(dollar), units: MAX });
  // After a relaunch the engine still marks the payment, and nobody else lists it.
  for (const history of [[], lost()]) {
    const relaunched = assetWallet({ "/payments": [carrier], "/x/assets/history": history, "/x/assets/state": state({ unit: gold }) },
      { ...options, store });
    const row = await only(relaunched.client);
    assert.deepEqual(row.asset, { unit: asUnit(dollar), units: MAX });
    assert.equal(row.amountSats, 2101);
  }
  // Then the engine forgets it too, and the wallet is back in bitcoin.
  const forgotten = assetWallet(holdsBitcoin, { ...options, store });
  assert.deepEqual((await only(forgotten.client)).asset, { unit: asUnit(dollar), units: MAX });
  // A saved row that lost its name gets it back.
  store.put([{ ...store.rows()[0], asset: { unit: { assetId: DOLLAR }, units: MAX } }]);
  assert.deepEqual((await only(assetWallet({}, { ...options, store }).client)).asset, { unit: asUnit(dollar), units: MAX });
});

both("a payment first seen without its asset gets it once anybody says", async (options) => {
  const store = appStore();
  const wallet = assetWallet({ "/payments": [carrier], "/x/assets/history": lost() }, { ...options, store });
  assert.deepEqual((await only(wallet.client)).asset, { unit: "unknown", units: null });
  for (const units of [null, "1250"]) {
    wallet.routes["/x/assets/history"] = [sent({ units })];
    assert.deepEqual((await only(wallet.client)).asset, { unit: asUnit(dollar), units });
    wallet.routes["/x/assets/history"] = lost();
    assert.deepEqual((await only(wallet.client)).asset, { unit: asUnit(dollar), units });
  }
});

both("a saved asset row that does not read never turns into bitcoin", async (options) => {
  const store = appStore();
  await assetWallet({ "/payments": [carrier], "/x/assets/history": [sent()] }, { ...options, store }).client.snapshot();
  const [saved] = store.rows();
  for (const asset of [null, 5, "x", {}, { unit: null, units: "1250" }, { unit: { assetId: "a1" }, units: 1250 }]) {
    store.put([{ ...saved, asset }]);
    const { client } = assetWallet({}, { ...options, store });
    assert.deepEqual((await only(client)).asset, { unit: "unknown", units: null }, JSON.stringify(asset));
  }
});

both("a receipt the payer took back on chain fails, also when it was completed", async (options) => {
  const store = appStore();
  const wallet = assetWallet({ "/payments": [incoming], "/x/assets/history": [received()] }, { ...options, store });
  assert.equal((await only(wallet.client)).status, "completed");
  assert.equal(store.rows().length, 1);
  wallet.routes["/x/assets/history"] = [received({ phase: "lost" })];
  const row = await only(wallet.client);
  assert.equal(row.status, "failed");
  assert.deepEqual(row.asset, { unit: asUnit(dollar), units: "1250", lost: true });
  // It stays failed while the module does not answer, after a relaunch, and once both forget it.
  for (const history of [lost(), refusal("ASSETS_STARTING", { status: 503 }), []]) {
    wallet.routes["/x/assets/history"] = history;
    for (const { client } of [wallet, assetWallet({ ...wallet.routes }, { ...options, store })]) {
      const { status, asset } = await only(client);
      assert.deepEqual([status, asset], ["failed", row.asset]);
    }
  }
  wallet.routes["/payments"] = [];
  assert.equal((await only(wallet.client)).status, "failed");
});

both("a saved request paid in units keeps them, and one whose units went back is not paid", async (options) => {
  const request = {
    id: "saved", uri: "bitcoin:bc1qtest?lightning=lnbc1test", address: "bc1qtest", bolt11: "lnbc1test", paymentHash: HASH,
    amountSats: 2100, description: "Lunch", expiresAt: NOW + 60000, createdAt: NOW - 90000, bitcoinTracking: "ambiguous",
  };
  const wallet = assetWallet({
    "/receive/requests": { requests: [request] }, "/payments": [incoming], "/x/assets/history": [received()],
  }, options);
  const paid = await only(wallet.client);
  assert.equal(paid.status, "completed");
  assert.equal(paid.receiveRequest.id, "saved");
  assert.deepEqual(paid.asset, { unit: asUnit(dollar), units: "1250" });
  // The engine still calls it paid: its invoice was.
  wallet.routes["/x/assets/history"] = [received({ phase: "lost" })];
  assert.equal((await only(wallet.client)).status, "failed");
});

// Switches.

const asDollars = (units) => ({ unit: dollar, units });
/** The module's row of a switch from bitcoin to an asset. */
const switched = (over) => ({
  id: SWITCH, kind: "switch", at: NOW - 50000, assetId: DOLLAR, phase: "done", txid: TXID,
  gives: { sats: 300000 }, gets: asDollars("178571"), feeSats: 420, ...over,
});
/** The engine's record of the same transaction. */
const funding = { txid: TXID, type: "sent", valueSats: -420, feeSats: 420, confirmed: true, confirmTimestamp: NOW - 49000 };

both("a switch is one transfer with what it gave, what it got, its fee and its transaction", async (options) => {
  const { client } = assetWallet({
    "/x/assets/history": [switched()], "/transactions": [funding],
    "/channels": [{ ...assetChannel, fundingTxid: TXID }],
  }, options);
  assert.deepEqual(await only(client), {
    id: `switch:${SWITCH}`, kind: "transfer", title: "Switched to an asset", description: "",
    amountSats: 300000, feeSats: 420, feeKnown: true, feeEstimated: false,
    status: "completed", timestamp: NOW - 50000, reference: `switch:${SWITCH}`, txid: TXID,
    conversion: {
      id: SWITCH, phase: "done", message: assetMessage("done"),
      gives: { unit: null, sats: 300000 }, gets: { unit: asUnit(dollar), units: "178571" },
      feeSats: 420, txid: TXID, at: NOW - 50000,
    },
  });
  const back = await only(assetWallet({
    "/x/assets/history": [switched({ gives: asDollars(MAX), gets: { sats: 299000 } })],
  }, options).client);
  assert.equal(back.title, "Switched to Bitcoin");
  assert.equal(back.amountSats, 299000);
  assert.deepEqual(back.conversion.gives, { unit: asUnit(dollar), units: MAX });
});

both("a payment under the ID of a switch hides neither of them", async (options) => {
  const wallet = assetWallet({ "/x/assets/history": [switched()] }, options);
  await wallet.client.snapshot();
  // The primary knows that ID, and an invoice can name any payment hash.
  wallet.routes["/payments"] = [{ paymentHash: SWITCH, direction: "OUTGOING", status: "PENDING", amountSats: 5000, createdAt: NOW - 1000 }];
  const { activity } = await wallet.client.snapshot();
  assert.deepEqual(activity.map(({ id, status }) => [id, status]),
    [[`payment:${SWITCH}`, "pending"], [`switch:${SWITCH}`, "completed"]]);
});

both("a switch that is running shows in the snapshot and as one pending row", async (options) => {
  const conversion = {
    ...without(switched({ phase: "confirming", confirmations: 1, needed: 3, held: true, reason: "CHANNEL_HELD" }), "at"),
  };
  const wallet = assetWallet({
    ...holdsBitcoin, "/transactions": [{ ...funding, confirmed: false }],
    "/x/assets/state": { ...holdsBitcoin["/x/assets/state"], conversion },
  }, options);
  const snapshot = await wallet.client.snapshot();
  const expected = {
    id: SWITCH, phase: "confirming", message: `${assetMessage("confirming")} ${assetMessage("CHANNEL_HELD")}`,
    gives: { unit: null, sats: 300000 }, gets: { unit: asUnit(dollar), units: "178571" },
    feeSats: 420, txid: TXID, confirmations: 1, needed: 3, held: true, reason: "CHANNEL_HELD",
  };
  assert.deepEqual(snapshot.conversion, expected);
  assert.equal(snapshot.activity.length, 1);
  assert.equal(snapshot.activity[0].status, "pending");
  assert.equal(snapshot.activity[0].title, "Switching to an asset");
  assert.equal(snapshot.activity[0].feeEstimated, true);
  assert.deepEqual(without(snapshot.activity[0].conversion, "at"), expected);
  // It stays while the module does not answer.
  wallet.routes["/x/assets/state"] = lost();
  assert.deepEqual((await wallet.client.snapshot()).conversion, expected);
  // The state is of now, and a history that lists it as ended may be of before.
  wallet.routes["/x/assets/state"] = { ...holdsBitcoin["/x/assets/state"], conversion };
  wallet.routes["/x/assets/history"] = [switched()];
  assert.equal((await only(wallet.client)).status, "pending");
  wallet.routes["/x/assets/state"] = holdsBitcoin["/x/assets/state"];
  assert.equal((await only(wallet.client)).status, "completed");
});

both("a running switch of which only its target is said shows where it goes", async (options) => {
  const wallet = assetWallet({ ...holdsBitcoin, "/x/assets/assets": [dollar] }, options);
  await wallet.client.listAssets();
  // Each is another switch, with an ID of its own.
  const running = (id, to) => {
    wallet.routes["/x/assets/state"] =
      { ...holdsBitcoin["/x/assets/state"], conversion: { id, phase: "agreeing", to, txid: null } };
    return wallet.client.snapshot();
  };
  const there = await running(SWITCH, DOLLAR);
  assert.deepEqual(there.conversion, {
    id: SWITCH, phase: "agreeing", message: assetMessage("agreeing"), gives: null, gets: { unit: asUnit(dollar), units: null },
  });
  assert.equal(there.activity[0].title, "Switching to an asset");
  assert.equal(there.activity[0].amountSats, 0);
  const back = await running("back-to-bitcoin", "bitcoin");
  assert.deepEqual(back.conversion.gets, { unit: null, sats: null });
  assert.equal(back.activity[0].title, "Switching to Bitcoin");
  for (const to of [null, undefined, "BTC", "a1"]) assert.equal((await running(`going-to-${to}`, to)).conversion.gets, null);
});

both("a running switch the wallet's records do not name is under way all the same", async (options) => {
  for (const id of [null, undefined, "short", 5]) {
    const conversion = { id, phase: "agreeing", to: "bitcoin", txid: TXID };
    const { client, routes } = assetWallet({ "/x/assets/state": state({ conversion }) }, options);
    const snapshot = await client.snapshot();
    assert.equal("id" in snapshot.conversion, false);
    assert.equal(snapshot.conversion.phase, "agreeing");
    assert.deepEqual(snapshot.conversion.gets, { unit: null, sats: null });
    assert.deepEqual(snapshot.activity, []);
    // Something is under way that does not read at all.
    routes["/x/assets/state"] = state({ conversion: {} });
    assert.equal((await client.snapshot()).conversion.phase, "uncertain");
  }
  const { client } = assetWallet({ "/x/assets/state": state({ conversion: "yes" }) }, options);
  assert.equal("conversion" in await client.snapshot(), false);
});

both("a switch that carries no time keeps the time it was first seen", async (options) => {
  const conversion = without(switched({ phase: "confirming" }), "at");
  const wallet = assetWallet({ "/x/assets/state": state({ conversion }) }, { ...options, store: appStore() });
  assert.equal((await only(wallet.client)).timestamp, NOW);
  wallet.clock.now += 60000;
  wallet.routes["/x/assets/state"] = state({ conversion: { ...conversion, phase: "done" } });
  assert.equal((await only(wallet.client)).timestamp, NOW);
  wallet.clock.now += 60000;
  assert.equal((await only(wallet.client)).timestamp, NOW);
});

both("each phase of a switch has its status, and a new phase is uncertain", async (options) => {
  for (const [phase, status, title] of [
    ["starting", "pending", "Switching to an asset"],
    ["agreeing", "pending", "Switching to an asset"],
    ["confirming", "pending", "Switching to an asset"],
    ["cancelling", "pending", "Switching to an asset"],
    ["stuck", "pending", "Switching to an asset"],
    ["done", "completed", "Switched to an asset"],
    ["returned", "failed", "Switch not made"],
    ["closed", "failed", "Switch not made"],
    ["uncertain", "uncertain", "Switch result unknown"],
    ["paused", "uncertain", "Switch result unknown"],
  ]) {
    const { client } = assetWallet({ "/x/assets/history": [switched({ phase })] }, options);
    const row = await only(client);
    assert.equal(row.status, status, phase);
    assert.equal(row.title, title, phase);
    assert.equal(row.conversion.phase, phase === "paused" ? "uncertain" : phase);
  }
});

both("a switch once done stays one row when a later read shows less", async (options) => {
  const store = appStore();
  // First seen by its transaction alone.
  const wallet = assetWallet({
    "/transactions": [funding], "/channels": [{ ...assetChannel, fundingTxid: TXID }], "/x/assets/history": lost(),
  }, { ...options, store });
  assert.equal((await only(wallet.client)).id, `transaction:${TXID}`);
  wallet.routes["/x/assets/history"] = [switched()];
  const row = await only(wallet.client);
  assert.equal(row.id, `switch:${SWITCH}`);
  assert.deepEqual(store.rows(), [row]);
  const { gives, gets, feeSats, ...bare } = switched();
  for (const history of [lost(), [], [switched({ phase: "uncertain" })], [bare]]) {
    const later = assetWallet({
      "/transactions": [funding], "/channels": [{ ...assetChannel, fundingTxid: TXID }], "/x/assets/history": history,
    }, { ...options, store });
    assert.deepEqual(await only(later.client), row);
  }
  // The module's own word undoes it.
  wallet.routes["/x/assets/history"] = [switched({ phase: "returned" })];
  assert.equal((await only(wallet.client)).status, "failed");
  assert.deepEqual(store.rows(), []);
});

both("a saved switch whose details do not read is still the wallet's transfer", async (options) => {
  const store = appStore();
  await assetWallet({ "/x/assets/history": [switched()] }, { ...options, store }).client.snapshot();
  const [saved] = store.rows();
  for (const conversion of [null, 5, {}, { ...saved.conversion, id: "" }]) {
    store.put([{ ...saved, conversion }]);
    const row = await only(assetWallet({}, { ...options, store }).client);
    assert.deepEqual(row, without(saved, "conversion"));
  }
  for (const [gives, known] of [[{ sats: "many" }, null], [{ unit: null, sats: "many" }, { unit: null, sats: null }]]) {
    store.put([{ ...saved, conversion: { ...saved.conversion, gives, gets: { unit: dollar, units: 5 }, extra: "secret" } }]);
    assert.deepEqual((await only(assetWallet({}, { ...options, store }).client)).conversion,
      { ...saved.conversion, gives: known, gets: { unit: asUnit(dollar), units: null } });
  }
});

test("activity merged from plain lists reads the asset history too", () => {
  const rows = mergeActivity({
    payments: [carrier, { ...carrier, paymentHash: "cc".repeat(32), auxiliary: undefined, amountSats: 900, feeSats: 2 }],
    transactions: [funding], assetHistory: [sent(), switched()],
  }, NOW);
  assert.deepEqual(rows.map(({ id, amountSats, feeSats }) => [id, amountSats, feeSats]), [
    [`switch:${SWITCH}`, 300000, 420],
    [`payment:${HASH}`, 2101, 0],
    [`payment:${"cc".repeat(32)}`, 900, 2],
  ]);
  assert.equal("asset" in rows[2], false);
  assert.equal(mergeActivity({ assetHistory: { rows: [sent()], next: null } }, NOW)[0].asset.units, "1250");
});

// The list to choose from.

both("the assets to choose from come cleaned, each with a short ID of its own", async (options) => {
  const { client, asked, routes } = assetWallet({
    "/x/assets/assets": [
      { ...dollar, shortId: "trust me", bid: "1", ask: "2" },
      { ...gold, name: "  Gold\u{202E}\u{200B}\n bar\t1 ", ticker: `${"T".repeat(15)}\u{1F600}${"U".repeat(9)}`, decimals: 0, source: "issuer" },
      { assetId: "c3".repeat(32), name: "Sats", ticker: "BTC", decimals: 8 },
      { assetId: "d4".repeat(32), name: "\u{FF22}\u{FF34}\u{FF23}", ticker: "\u{20BF}", decimals: 13 },
      { assetId: "e5".repeat(32).toUpperCase(), name: "N".repeat(70), ticker: "", decimals: "2", source: 7 },
      // A ticker stands right after an amount, and a word for bitcoin is one in any dress.
      { assetId: "a7".repeat(32), name: "B.T.C.", ticker: ",000 USD", decimals: 0 },
      { assetId: "b8".repeat(32), name: "BTC\u{301}", ticker: "\u{5D0}000", decimals: 0 },
      // The first version of the module lists IDs alone.
      "f6".repeat(32),
      dollar, null, {}, "f6", { name: "No ID" },
    ],
  }, options);
  const list = await client.listAssets();
  const id = (pair) => pair.repeat(32);
  assert.deepEqual(list, [
    asUnit(dollar),
    // Sixteen characters end in the middle of the face, which goes as a whole.
    { ...asUnit(gold), name: "Gold  bar 1", ticker: "T".repeat(15), decimals: 0, source: "issuer" },
    asUnit({ assetId: id("c3"), name: null, ticker: null, decimals: 8, source: null }),
    asUnit({ assetId: id("d4"), name: null, ticker: null, decimals: null, source: null }),
    asUnit({ assetId: id("e5"), name: "N".repeat(64), ticker: null, decimals: null, source: null }),
    asUnit({ assetId: id("a7"), name: null, ticker: null, decimals: 0, source: null }),
    asUnit({ assetId: id("b8"), name: null, ticker: null, decimals: 0, source: null }),
    asUnit({ assetId: id("f6"), name: null, ticker: null, decimals: null, source: null }),
  ]);
  assert.equal(list[0].shortId, "a1a1a1\u{2026}a1a1a1");
  assert.equal(asked("/x/assets/assets").length, 1);
  routes["/x/assets/assets"] = { assets: routes["/x/assets/assets"] };
  assert.deepEqual(await client.listAssets(), list);
});

both("a list that does not read is an error in this package's words", async (options) => {
  for (const [answer, code] of [
    [refusal("PEER_UNREACHABLE", { message: "Mallory's node says hi" }), "PEER_UNREACHABLE"],
    [refusal("SOMETHING_NEW"), "SOMETHING_NEW"],
    [refusal("INTERNAL_ERROR", { module: false, status: 500 }), "INTERNAL_ERROR"],
    [{ assets: null }, "INVALID_RESPONSE"],
    [() => null, "INVALID_RESPONSE"],
  ]) {
    const { client } = assetWallet({ "/x/assets/assets": answer }, options);
    await assert.rejects(client.listAssets(), { name: "WalletError", code, message: assetMessage(code) });
  }
});

test("every code has a sentence, and a new one gets the general one", () => {
  const general = assetMessage("SOMETHING_NEW");
  assert.match(general, /^[A-Z].*\.$/);
  for (const code of [undefined, null, 5, "constructor", "__proto__"]) assert.equal(assetMessage(code), general);
  assert.notEqual(assetMessage("PEER_UNREACHABLE"), general);
});

// The preview.

test("the preview without an option is the one it was", async () => {
  const client = new DemoWalletClient();
  const snapshot = await client.snapshot();
  assert.deepEqual(Object.keys(snapshot).sort(), ["activity", "balance", "demo", "notes", "primaries", "primariesReceiveTarget",
    "primariesThresholdSat", "primary", "updatedAt", "wallet"]);
  assert.equal("assets" in snapshot.wallet, false);
  assert.equal(snapshot.balance.totalSats, 334650);
  assert.deepEqual(snapshot.activity.map((row) => [row.id, row.amountSats, row.status]), [
    ["demo-1", 150000, "completed"], ["demo-2", 4200, "completed"], ["demo-3", 50000, "pending"], ["demo-4", 18450, "completed"],
  ]);
  assert.deepEqual((await new DemoWalletClient({}).snapshot()).balance, snapshot.balance);
});

test("the preview without assets is refused a list of them", async () => {
  await assert.rejects(new DemoWalletClient().listAssets(), { code: "ASSETS_UNAVAILABLE", message: assetMessage("ASSETS_UNAVAILABLE") });
});

test("the preview can hold bitcoin beside assets to choose from", async () => {
  const client = new DemoWalletClient({ unit: null });
  const snapshot = await client.snapshot();
  assert.equal(snapshot.wallet.assets, true);
  assert.equal(snapshot.unit, null);
  assert.equal(snapshot.conversion, null);
  assert.deepEqual(snapshot.balance, (await new DemoWalletClient().snapshot()).balance);
  assert.deepEqual(await client.listAssets(), DEMO_ASSETS);
  for (const asset of DEMO_ASSETS)
    assert.deepEqual(asset, asUnit(asset));
  assert.throws(() => new DemoWalletClient({ unit: "ff".repeat(32) }), { code: "INVALID_PARAMS" });
});

test("the preview can hold an asset, with a balance and rows in its units", async () => {
  for (const asset of DEMO_ASSETS) {
    const client = new DemoWalletClient({ unit: asset.assetId });
    const { unit, assetBalance, assetSend, assetReceive, conversion, activity, balance, notes, wallet } = await client.snapshot();
    assert.equal(wallet.assets, true);
    assert.deepEqual(unit, asset);
    assert.ok(BigInt(assetBalance.totalUnits) >= BigInt(assetBalance.availableUnits) && BigInt(assetBalance.availableUnits) > 0n);
    assert.equal(assetSend.maxUnits, assetBalance.availableUnits);
    assert.equal(assetReceive.maxUnits, assetBalance.receivableUnits);
    assert.equal(conversion, null);
    assert.equal(balance.totalSats, 0);
    assert.equal(notes.some((note) => /whole units/.test(note)), asset.decimals === null);
    const inUnits = activity.filter((row) => row.asset);
    assert.deepEqual([...new Set(inUnits.map((row) => row.kind))].sort(), ["received", "sent"]);
    for (const row of inUnits) assert.deepEqual(row.asset.unit, asset);
    const change = activity.find((row) => row.conversion);
    assert.equal(change.kind, "transfer");
    assert.equal(change.conversion.phase, "done");
    assert.deepEqual(change.conversion.gets.unit, asset);
    // What it held before the switch is still bitcoin.
    assert.ok(activity.some((row) => !row.asset && !row.conversion && row.amountSats > 0 && row.timestamp < change.timestamp));
    assert.ok(activity.every((row) => row.asset || row.conversion || row.timestamp < change.timestamp));
    // The balance is what the rows say.
    const sum = inUnits.reduce((units, row) => units + (row.kind === "sent" ? -1n : 1n) * BigInt(row.asset.units), 0n);
    assert.equal(assetBalance.totalUnits, String(BigInt(change.conversion.gets.units) + sum));
  }
});
