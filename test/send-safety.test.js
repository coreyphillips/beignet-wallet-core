import test from "node:test";
import assert from "node:assert/strict";
import {
  WalletClient,
  EmbeddedWalletClient,
  DEFAULT_PRIMARY_URI,
} from "../src/index.js";
import { bech32Encode, convertBits } from "../src/payment-uri.js";
import { encodeFundingEnvelope } from "../src/funding-envelope.js";

// A send must never be paid twice, and what Activity says of it must stay
// true after the engine forgets its record. Two ways a send can go wrong here:
// one request that both Lightning and a direct funding can pay, and one
// payment made out of several channels, which the engine names twice.
const PRIMARY = DEFAULT_PRIMARY_URI.split("@")[0];
const ADDRESS = bech32Encode("bc", [0, ...convertBits(new Array(20).fill(7), 8, 5, true)]);
const INVOICE = bech32Encode("lnbc100u", new Array(111).fill(0));
const HASH = "ab".repeat(32);
const OFFER = "dd".repeat(16);
const ENVELOPE = encodeFundingEnvelope({
  nodeId: PRIMARY,
  expiresAt: Date.now() + 600000,
  amountSats: 10000,
});
const FUNDING = `bitcoin:${ADDRESS}?amount=0.0001&bgnq=${ENVELOPE}`;
const UNIFIED = `bitcoin:${ADDRESS}?amount=0.0001&lightning=${INVOICE}&bgnq=${ENVELOPE}`;

const coded = (code, message) => Object.assign(new Error(message), { code });
const record = {
  id: "wallet",
  network: "mainnet",
  lfbw: { enabled: true, primaryPubkey: PRIMARY, setup: "ready" },
};
/** A client of an engine in this process, answering by route. */
const embedded = (routes, store) =>
  new EmbeddedWalletClient({
    walletId: "wallet",
    store,
    runtime: {
      request: async ({ path, body }) => {
        if (path === "/api/wallets/wallet") return record;
        const route = path.replace("/wallets/wallet/api", "");
        const answer = routes(route.split("?")[0], body, route);
        if (answer === undefined) throw new Error(`Unexpected wallet request: ${path}`);
        return answer;
      },
    },
  });

/**
 * An engine holding a confirmed coin that covers the request. `payment` is
 * its record of the invoice's outgoing payment: a status, null for none, or an
 * error the read throws. `htlcOut` is an HTLC that can still settle behind a
 * FAILED record, which only the funding route knows about. `afterRead` runs
 * once a record has been read. `funding` is what the funding route answers.
 */
function engine(start) {
  const state = { payment: null, sendableSats: 0, ...start };
  let admitted = 0;
  const client = embedded((route, body) => {
    switch (route) {
      case "/utxos": return [{ height: 800000, valueSats: 30000 }];
      case "/liquidity": return { sendableSats: state.sendableSats };
      case "/peers": return [{ pubkey: PRIMARY, state: "connected" }];
      case "/channels": return [];
      case "/fees/estimates": return { normal: 2 };
      case "/invoice/decode":
        return { paymentHash: HASH, amountSats: 10000, timestamp: Math.floor(Date.now() / 1000), expiry: 3600 };
      case "/payment": {
        const { payment } = state;
        state.afterRead?.();
        if (payment instanceof Error) throw payment;
        if (payment === null) throw coded("NOT_FOUND", "Payment not found");
        return { paymentHash: HASH, status: payment };
      }
      case "/payment/estimate": return { estimatedFeeSats: 1 };
      case "/invoice/pay-safe":
        // The HTLC is out and holds the balance it was sent from.
        Object.assign(state, { payment: "PENDING", sendableSats: 0 });
        return { status: "PENDING", paymentHash: HASH };
      case "/direct-funding/send":
        // The engine judges the invoice itself as it admits the spend.
        assert.equal(body.paymentHash, HASH);
        if (state.funding) return state.funding;
        if (state.htlcOut || (state.payment !== null && state.payment !== "FAILED"))
          throw coded("DUPLICATE_PAYMENT", "This invoice is paid");
        admitted += 1;
        return { offerId: OFFER, status: "SIGNED_PENDING", fundingTxid: "ef".repeat(32) };
    }
  });
  return { client, state, funded: () => admitted };
}
const held = { code: "ALREADY_SUBMITTED" };
// A funding refused at the send never went out, and has a code of its own.
const unsent = { code: "DUPLICATE_PAYMENT" };

test("a direct funding is not reviewed for an invoice that is paid or on its way over Lightning", async () => {
  for (const payment of ["PENDING", "COMPLETED", "UNKNOWN"]) {
    const { client, funded } = engine({ payment });
    await assert.rejects(client.prepareSend({ request: UNIFIED }), held, payment);
    assert.equal(funded(), 0);
  }
  for (const payment of [null, "FAILED"]) {
    const { client, funded } = engine({ payment });
    const review = await client.prepareSend({ request: UNIFIED });
    assert.deepEqual([review.route, review.method], ["bitcoin", "direct-funding"]);
    assert.equal((await client.send(review)).status, "pending");
    assert.equal(funded(), 1);
  }
});

test("a Lightning payment another client started after the review stops the send", async () => {
  const { client, state, funded } = engine();
  const review = await client.prepareSend({ request: UNIFIED });
  state.payment = "PENDING";
  await assert.rejects(client.send(review), unsent);
  assert.equal(funded(), 0);
  // Once that payment has failed, the same review can still be sent.
  state.payment = "FAILED";
  assert.equal((await client.send(review)).status, "pending");
  assert.equal(funded(), 1);
});

test("a failed Lightning payment whose HTLC is still out stops the send, and the address is not offered instead", async () => {
  const { client, state, funded } = engine({ payment: "FAILED", htlcOut: true });
  await assert.rejects(client.send(await client.prepareSend({ request: UNIFIED })), unsent);
  assert.equal(funded(), 0);
  const again = await client.prepareSend({ request: UNIFIED });
  assert.equal(again.method, "direct-funding");
  state.htlcOut = false;
  assert.equal((await client.send(again)).status, "pending");
  assert.equal(funded(), 1);
});

test("a Lightning payment that starts after the last read is stopped by the engine", async () => {
  const { client, state, funded } = engine();
  const review = await client.prepareSend({ request: UNIFIED });
  state.afterRead = () => { state.payment = "PENDING"; };
  await assert.rejects(client.send(review), unsent);
  assert.equal(funded(), 0);
});

test("a payment record that cannot be read is not taken for no payment", async () => {
  const { client, funded } = engine({ payment: coded("STORAGE_ERROR", "The payment row could not be read.") });
  await assert.rejects(client.prepareSend({ request: UNIFIED }), { code: "STORAGE_ERROR" });
  assert.equal(funded(), 0);
});

test("the client that sent the invoice over Lightning does not fund it while that is pending", async () => {
  const { client, state, funded } = engine({ sendableSats: 50000 });
  const lightning = await client.prepareSend({ request: UNIFIED });
  assert.equal(lightning.route, "lightning");
  assert.equal((await client.send(lightning)).status, "pending");
  // The payment holds the balance, so the request would now fall to the coin.
  assert.equal(state.sendableSats, 0);
  await assert.rejects(client.prepareSend({ request: UNIFIED }), held);
  // Also at the moment the engine has no record of it yet.
  state.payment = null;
  await assert.rejects(client.prepareSend({ request: UNIFIED }), held);
  assert.equal(funded(), 0);
});

test("a funding that fails leaves the lock of a Lightning payment sent while it was out", async () => {
  const { client, state } = engine({ sendableSats: 50000 });
  const lightning = await client.prepareSend({ request: UNIFIED });
  state.sendableSats = 0;
  const funding = await client.prepareSend({ request: UNIFIED });
  assert.equal(funding.method, "direct-funding");
  let answer;
  state.funding = new Promise((resolve) => { answer = resolve; });
  const funded = client.send(funding);
  // The engine has the funding, unanswered, as the Lightning review goes.
  await new Promise(setImmediate);
  assert.equal((await client.send(lightning)).status, "pending");
  answer({ offerId: OFFER, status: "ABORTED" });
  assert.equal((await funded).status, "failed");
  // The invoice is still on its way, whatever the wallet can now send.
  state.sendableSats = 50000;
  await assert.rejects(client.prepareSend({ request: UNIFIED }), held);
});

/** An engine whose funding route throws `failure` each time it is asked. */
function refusing(failure) {
  let asked = 0;
  const client = embedded((route) => {
    switch (route) {
      case "/utxos": return [{ height: 800000, valueSats: 30000 }];
      case "/liquidity": return { sendableSats: 0 };
      case "/peers": return [{ pubkey: PRIMARY, state: "connected" }];
      case "/channels": return [];
      case "/fees/estimates": return { normal: 2 };
      case "/direct-funding/send": asked += 1; throw failure;
    }
  });
  return { client, asked: () => asked };
}

test("a funding the engine did not refuse by a code is uncertain, and its request stays held", async () => {
  for (const failure of [
    new Error("disk I/O error"),
    coded("RESULT_UNCERTAIN", "The wallet could not save the direct funding result"),
  ]) {
    const { client, asked } = refusing(failure);
    const review = await client.prepareSend({ request: FUNDING });
    assert.equal(review.method, "direct-funding");
    const sent = await client.send(review);
    assert.equal(sent.status, "uncertain");
    assert.match(sent.message, /did not confirm the result.*Check Activity/);
    assert.doesNotMatch(sent.message, /Nothing was sent|pay the address/);
    // The next review is the funding again, not the address, and it is held.
    const again = await client.prepareSend({ request: FUNDING });
    assert.equal(again.method, "direct-funding");
    await assert.rejects(client.send(again), held);
    assert.equal(asked(), 1);
  }
});

test("a coded refusal from before the witness still offers the address", async () => {
  const { client } = refusing(coded("OFFER_DECLINED", "offer declined"));
  const sent = await client.send(await client.prepareSend({ request: FUNDING }));
  assert.equal(sent.status, "failed");
  assert.match(sent.message, /Review again to pay the address/);
});

const QUOTE = "aa".repeat(32);
const COMPOSITE = "cc".repeat(32);
const TXID = "ef".repeat(32);
const AMOUNT = 450000;
/** A payment out of two channels, as the engine lists it by its own record. */
const composite = (more = {}) => ({
  id: COMPOSITE, compositeId: COMPOSITE, kind: "composite", stage: "LOCKED",
  address: ADDRESS, amountSats: AMOUNT, feeSats: 900, startedAt: Date.now(), txid: TXID, ...more,
});
const unconfirmed = {
  txid: TXID, type: "sent", valueSats: -(AMOUNT + 900), feeSats: 900,
  confirmed: false, timestamp: Math.floor(Date.now() / 1000),
};
/** An engine listing `sends` and `transactions`, whose two channels the send also funds. */
function sender() {
  const state = { sends: [], transactions: [] };
  const channel = (channelId) => ({
    channelId, peerPubkey: PRIMARY, htlcUsable: true, state: "NORMAL",
    localBalanceSats: 250000, remoteBalanceSats: 50000, fundingTxid: TXID,
  });
  const client = (store) => embedded((route) => {
    switch (route) {
      case "/api/wallets/wallet/activity": return [];
      case "/api/config": return { lfbwAvailable: true, channelSendAvailable: true };
      case "/info": return { pendingCloseBalanceSats: 0, erroredBalanceSats: 0 };
      case "/balance": return { onchain: 0, lightning: 500000, splicingSats: 0 };
      case "/liquidity": return { sendableSats: 490000 };
      case "/channels": return [channel("channel-1"), channel("channel-2")];
      case "/utxos": case "/payments": case "/invoices": return [];
      case "/transactions": return state.transactions;
      case "/peers": return [{ pubkey: PRIMARY, state: "connected" }];
      case "/receive/requests": return { requests: [] };
      case "/channel-send/list": return state.sends;
      case "/wallet/refresh": return { refreshed: true };
      case "/receive/onchain":
        return { address: ADDRESS, receivedSats: 0, confirmedSats: 0, transactions: [] };
      case "/fees/estimates": return { normal: 2 };
      case "/channel/splice-quote": return { feeSats: 225, maxAmountSats: 230000 };
      case "/channel-send/quote":
        return {
          quoteId: QUOTE, kind: "composite", address: ADDRESS, amountSats: AMOUNT, feeSats: 900,
          totalSats: AMOUNT + 900, feeratePerkw: 500,
          channels: [{ channelId: "channel-1" }, { channelId: "channel-2" }], skipped: [],
          expiresAt: Date.now() + 120000,
        };
      case "/channel-send/execute":
        // Answered under the quote it ran, before a transaction exists.
        return composite({ id: QUOTE, stage: "NEGOTIATING", txid: undefined });
    }
  }, store);
  return { state, client };
}
const rows = async (client) =>
  (await client.snapshot()).activity.map((row) => [row.id, row.status, row.dropped === true]);
/** What the app keeps between two clients. */
function memory() {
  let saved = null;
  return { load: async () => saved, save: async (value) => { saved = structuredClone(value); } };
}

test("a composite send whose transaction was dropped is one failed payment, not a completed one", async () => {
  for (const restarted of [false, true]) {
    const { state, client } = sender();
    const store = memory();
    state.sends = [composite()];
    state.transactions = [unconfirmed];
    const first = client(store);
    assert.deepEqual(await rows(first), [[`channel-send:${COMPOSITE}`, "completed", false]]);
    // The record stays LOCKED after its transaction is gone.
    state.transactions = [{ ...unconfirmed, dropped: true }];
    const reader = restarted ? client(store) : first;
    assert.deepEqual(await rows(reader), [[`channel-send:${COMPOSITE}`, "failed", true]]);
    // The engine stops listing the record, then the transaction. The
    // completed payment does not come back.
    state.sends = [];
    assert.deepEqual(await rows(reader), [[`transaction:${TXID}`, "failed", true]]);
    state.transactions = [];
    assert.deepEqual(await rows(reader), []);
  }
});

test("a composite send keeps its record's id from the answer on, also once the engine forgets the quote", async () => {
  const { state, client } = sender();
  const wallet = client();
  const review = await wallet.prepareSend({ request: ADDRESS, amountSats: AMOUNT });
  assert.deepEqual(review.channelSend, { kind: "composite", channels: 2 });
  const sent = await wallet.send(review);
  assert.equal(sent.status, "pending");
  assert.equal(sent.channelSend.id, COMPOSITE);
  assert.deepEqual(await rows(wallet), [[`submission:${review.id}`, "pending", false]]);
  // Listed under its quote while that runtime lives, under its record after.
  for (const id of [QUOTE, COMPOSITE]) {
    state.sends = [composite({ id, stage: "NEGOTIATING", txid: undefined })];
    assert.deepEqual(await rows(wallet), [[`channel-send:${COMPOSITE}`, "pending", false]]);
  }
});

test("the client that sent a composite does not show it pending after its failed record is pruned", async () => {
  const aborted = composite({ stage: "ABORTED", txid: undefined, reason: "a peer left" });
  for (const [sends, transactions, dropped] of [
    [[composite()], [{ ...unconfirmed, dropped: true }], true],
    [[aborted], [], false],
  ]) {
    const { state, client } = sender();
    const wallet = client();
    await wallet.send(await wallet.prepareSend({ request: ADDRESS, amountSats: AMOUNT }));
    Object.assign(state, { sends, transactions });
    assert.deepEqual(await rows(wallet), [[`channel-send:${COMPOSITE}`, "failed", dropped]]);
    Object.assign(state, { sends: [], transactions: [] });
    assert.deepEqual(await rows(wallet), []);
  }
});

test("a host that says the invoice is already paid refuses the send, and the address is not offered", async () => {
  const answers = {
    "/api/wallets/wallet": record,
    "/utxos": [{ height: 800000, valueSats: 30000 }],
    "/liquidity": { sendableSats: 0 },
    "/peers": [{ pubkey: PRIMARY, state: "connected" }],
    "/channels": [],
    "/fees/estimates": { normal: 2 },
  };
  const client = new WalletClient(
    { url: "http://127.0.0.1:8787", token: "test-token", walletId: "wallet" },
    {
      fetch: async (url) => {
        const path = new URL(url).pathname.replace(/^\/wallets\/[^/]+\/api/, "");
        if (path === "/direct-funding/send") {
          const error = { code: "DUPLICATE_PAYMENT", message: "This invoice is paid" };
          return { ok: false, status: 409, json: async () => ({ ok: false, error }) };
        }
        if (!(path in answers)) throw new Error(`Unexpected wallet request: ${path}`);
        return { ok: true, status: 200, json: async () => ({ ok: true, result: answers[path] }) };
      },
    },
  );
  await assert.rejects(client.send(await client.prepareSend({ request: FUNDING })), unsent);
  assert.equal((await client.prepareSend({ request: FUNDING })).method, "direct-funding");
});
