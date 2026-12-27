import assert from "node:assert/strict";
import test from "node:test";
import { assetMessage } from "../src/index.js";
import { both, refusal } from "./asset-fixture.js";
import { ADDRESS, FOREIGN, payingWallet } from "./asset-module.js";

// What a person reads when a payment or a request in units is refused.
const GENERAL = assetMessage("SOMETHING_NEW");
/** What the asset module answers to one, and why a wallet cannot send or receive. */
const CODES = [
  "INVALID_PARAMS", "SERVICE_DRAINING", "QUOTE_EXPIRED", "QUOTE_CHANGED", "RATE_TOO_COARSE", "BAD_INVOICE", "INVOICE_EXPIRED", "AMOUNT_REQUIRED",
  "ALREADY_PAID", "SPENDING_LIMIT", "PAYMENT_NOT_ADMITTED", "PAYMENT_UNSUPPORTED", "OUTCOMES_UNDELIVERED", "PAYMENT_NOT_SENT", "ASSETS_STARTING",
  "NO_ROUTE", "OWN_INVOICE", "PRIMARY_LIMIT", "PRIMARY_DAILY_LIMIT",
  "NO_PRIMARY", "PEER_UNREACHABLE", "PEER_GAVE_NO_PRICE", "INSUFFICIENT_INBOUND", "PEER_CHANNEL_BITCOIN_SHORT", "INSUFFICIENT_OUTBOUND",
  "CHANNEL_BITCOIN_SHORT", "CHANNEL_SETTLING", "CHANNEL_PAYMENTS_FULL", "NO_CHANNEL", "SWITCH_IN_PROGRESS", "CHANNEL_HELD", "CHANNEL_CLOSING",
  "CHANNEL_FAILED", "SEVERAL_CHANNELS", "RECORDS_UNREADABLE",
];
const plain = (message) => {
  assert.match(message, /^[A-Z][^\u{2014}]*\.$/u);
  assert.notEqual(message, GENERAL);
  // No word of the wallet's inside, or of the network's.
  assert.doesNotMatch(message, /splice|quote|conversion|module|extension|peer|bound|liquidity|route|hash|msat/i, message);
  assert.doesNotMatch(message, /[A-Z]{2}/, message);
};

test("each code of paying and being paid has a plain sentence of its own", () => {
  for (const code of [...CODES, "PAYMENT_UNSUPPORTED link", "PRIMARY_LIMIT invoice"]) plain(assetMessage(code));
  assert.equal(new Set(CODES.map(assetMessage)).size, CODES.length);
  // These say nothing a person could act on.
  for (const code of ["NOT_FOUND", "WALLET_ERROR"]) assert.equal(assetMessage(code), GENERAL);
});

test("a person is not told to try again where that may never help", () => {
  // A wallet whose asset module has no code for the first two says the third for all of them.
  for (const code of ["NO_ROUTE", "OWN_INVOICE", "PAYMENT_NOT_SENT"]) assert.doesNotMatch(assetMessage(code), /try again/i);
});

both("an amount that is too small is changed where it was typed, and an invoice's own cannot be paid", async (options) => {
  const { client, module } = payingWallet(options);
  module.price = { units: 1n, sats: 10n };
  const own = "This invoice is worth less than the smallest unit of the asset, so it cannot be paid with it.";
  plain(own);
  const refused = (request, message) => assert.rejects(client.prepareSend(request), { name: "WalletError", code: "RATE_TOO_COARSE", message });
  await refused({ request: module.invoice({ msat: 7999n }).bolt11 }, own);
  module.price = { units: 1000n, sats: 1n };
  await refused({ request: module.invoice({ msat: null }).bolt11, amountUnits: "999" }, assetMessage("RATE_TOO_COARSE"));
  assert.match(assetMessage("RATE_TOO_COARSE"), /another amount/);
});

both("an amount over what the primary handles at a time is made smaller, by whoever can", async (options) => {
  const { client, module, routes } = payingWallet(options);
  for (const path of ["send/quote", "receive/quote"]) routes[`/x/assets/${path}`] = refusal("PRIMARY_LIMIT");
  const [typed, asked] = ["PRIMARY_LIMIT", "PRIMARY_LIMIT invoice"].map(assetMessage);
  assert.match(typed, /Try a smaller amount/);
  assert.match(asked, /This invoice .* Ask for one with a smaller amount/);
  const refused = (call, message) => assert.rejects(call, { name: "WalletError", code: "PRIMARY_LIMIT", message });
  await refused(client.quoteReceive({ amountUnits: "600" }), typed);
  await refused(client.prepareSend({ request: module.invoice({ msat: null }).bolt11, amountUnits: "600" }), typed);
  await refused(client.prepareSend({ request: module.invoice().bolt11 }), asked);
});

both("a primary that has had enough for the day says when to come back", async (options) => {
  const { client, module, routes, clock } = payingWallet(options);
  const [MINUTE, HOUR] = [60000, 3600000];
  for (const [wait, hours] of [
    [MINUTE, "an hour"], [HOUR, "an hour"], [HOUR + 1, "2 hours"], [5 * HOUR - MINUTE, "5 hours"], [24 * HOUR, "24 hours"],
    // One of the two clocks is wrong.
    [-MINUTE, "an hour"], [900 * HOUR, "24 hours"],
  ]) {
    const retryAt = clock.now + wait;
    const message = `Your primary node has reached its limit for the day. Try again in ${hours}.`;
    plain(message);
    const answer = refusal("PRIMARY_DAILY_LIMIT", { details: { retryAt } });
    for (const path of ["send", "receive", "switch"]) routes[`/x/assets/${path}/quote`] = answer;
    routes["/x/assets/switch"] = { can: false, reason: "PRIMARY_DAILY_LIMIT", retryAt, warnings: [] };
    for (const call of [
      client.prepareSend({ request: module.invoice().bolt11 }), client.quoteReceive({ amountUnits: "600" }), client.quoteConversion({ to: null }),
    ]) await assert.rejects(call, { name: "WalletError", code: "PRIMARY_DAILY_LIMIT", message, retryAt });
    assert.deepEqual(await client.canConvert(null), { can: false, reason: "PRIMARY_DAILY_LIMIT", message, retryAt, warnings: [] });
  }
  // A switch that failed for it stays in Activity, long after that day.
  assert.match(assetMessage("PRIMARY_DAILY_LIMIT"), /when a new one begins/);
});

both("a refusal says more where the wallet does", async (options) => {
  const { client, routes, module } = payingWallet(options);
  const switched = (answer) => { routes["/x/assets/switch/quote"] = answer; routes["/x/assets/switch"] = answer; };
  const said = new Set();
  for (const side of ["wallet", "primary"]) {
    const needs = { side, sats: 2500 };
    switched(refusal("SWITCH_BELOW_RESERVE", { details: { needs } }));
    await assert.rejects(client.quoteConversion({ to: null }), ({ code, message }) => {
      plain(message);
      said.add(message);
      return code === "SWITCH_BELOW_RESERVE";
    });
    switched({ can: false, reason: "SWITCH_BELOW_RESERVE", needs, warnings: [] });
    said.add((await client.canConvert(null)).message);
  }
  assert.equal(said.size, 2);
  switched({ can: false, reason: "SWITCH_BELOW_RESERVE", needs: { side: FOREIGN }, warnings: [] });
  assert.equal((await client.canConvert(null)).message, assetMessage("SWITCH_BELOW_RESERVE"));
  const request = module.invoice().bolt11;
  for (const phase of ["paid", "sending", "uncertain"]) {
    routes["/x/assets/send/quote"] = refusal("ALREADY_PAID", { details: { phase } });
    await assert.rejects(client.prepareSend({ request }), ({ message }) => {
      plain(message);
      said.add(message);
      return true;
    });
  }
  assert.equal(said.size, 5);
});

both("nothing another node wrote reaches a person, whichever call it came back on", async (options) => {
  const details = { phase: FOREIGN, needs: { side: FOREIGN }, retryAt: FOREIGN, message: FOREIGN };
  for (const code of [...CODES, "NOT_FOUND", "WALLET_ERROR", "SOMETHING_NEW"]) {
    const { client, routes, module } = payingWallet(options);
    const [first, second] = [module.invoice().bolt11, module.invoice().bolt11];
    const review = await client.prepareSend({ request: first });
    const quote = await client.quoteReceive({ amountUnits: "600" });
    const request = await client.receive(await client.quoteReceive({ amountUnits: "600" }));
    const paths = Object.keys(module.routes).filter((path) => path.startsWith("/x/assets/"));
    for (const path of paths) if (path !== "/x/assets/state") routes[path] = refusal(code, { message: FOREIGN, details });
    const refused = async (call, wanted = [code, assetMessage(code)]) => assert.rejects(call(), (error) => {
      assert.deepEqual([error.name, error.code, error.message, error.retryAt], ["WalletError", ...wanted, undefined]);
      assert.equal(JSON.stringify(error).includes(FOREIGN), false);
      return true;
    });
    await refused(() => client.prepareSend({ request: second }), [code, assetMessage(["RATE_TOO_COARSE", "PRIMARY_LIMIT"].includes(code) ? `${code} invoice` : code)]);
    await refused(() => client.send(review));
    await refused(() => client.quoteReceive({ amountUnits: "600" }));
    await refused(() => client.receive(quote));
    // What was paid is not known here, and that it was asked for is.
    if (code !== "NOT_FOUND") await refused(() => client.getReceiveStatus(request));
    assert.equal(JSON.stringify(await client.snapshot()).includes(FOREIGN), false);
    routes["/x/assets/state"] = refusal(code, { message: FOREIGN, details });
    for (const call of [
      () => client.prepareSend({ request: second }), () => client.quoteReceive({ amountUnits: "600" }),
      () => client.quoteReceive({ amountSats: 600 }), () => client.prepareDrain({ address: ADDRESS }),
    ]) await refused(call);
    const { assetError } = await client.snapshot();
    assert.deepEqual(assetError, { code, message: assetMessage(code) });
  }
});
