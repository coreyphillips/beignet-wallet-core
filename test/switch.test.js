import test from "node:test";
import assert from "node:assert/strict";
import { DEMO_ASSETS, DemoWalletClient, WalletClient, assetMessage, refusalMessage } from "../src/index.js";
import {
  DOLLAR, GOLD, NOW, SWITCH, TXID,
  appStore, asUnit, assetWallet, both, dollar, holdsBitcoin, lost, quoted, refusal, settle, state, status,
} from "./asset-fixture.js";

// One on-chain transaction switches a wallet between bitcoin and an asset. Its
// start is a money call: reviewed, made once, and found again by the review's
// own ID when the answer is lost.
const MAX = "18446744073709551615";
const CHECK = "/x/assets/switch";
const QUOTE = "/x/assets/switch/quote";
const START = "/x/assets/switch/start";
const STATUS = "/x/assets/switch/status";
const STATE = "/x/assets/state";
const plain = holdsBitcoin[STATE];
/** What nobody may read in the wallet: text another node could have written. */
const FOREIGN = "Mallory says: send it to me";
const said = (code, over) => refusal(code, { message: FOREIGN, ...over });
const never = said("NOT_FOUND", { status: 404 });
const noRoute = said("NOT_FOUND", { status: 404, module: false });
/** A wallet of bitcoin that can switch to the dollar, and has read what the dollar is called. */
async function switching(routes, options) {
  const wallet = assetWallet({
    ...holdsBitcoin,
    "/x/assets/assets": [dollar],
    [CHECK]: { can: true, reason: null, needs: null, warnings: [] },
    [QUOTE]: quoted(),
    [START]: status(),
    [STATUS]: status(),
    ...routes,
  }, options);
  await wallet.client.listAssets();
  wallet.calls.length = 0;
  return wallet;
}
const sides = { gives: { unit: null, sats: 300000 }, gets: { unit: asUnit(dollar), units: "178500" } };
/** The sides as the review had them, before a start agrees on the exact ones. */
const reviewed = { gives: sides.gives, gets: { unit: asUnit(dollar), units: "178571" }, feeSats: 420 };
/** The module's three reads once the switch is in this phase. Only the one by its ID gives the sides. */
function moveOn(wallet, phase, over) {
  const ended = ["done", "returned", "closed"].includes(phase);
  const txid = over?.txid ?? null;
  wallet.routes[STATUS] = status({ phase, ...over });
  wallet.routes[STATE] = { ...plain, conversion: ended ? null : { id: SWITCH, phase, to: DOLLAR, txid } };
  wallet.routes["/x/assets/history"] =
    ended ? [{ id: SWITCH, kind: "switch", at: NOW, assetId: DOLLAR, units: "178500", sats: 300000, phase, txid }] : [];
}
const start = async ({ client }) => client.convert(await client.quoteConversion({ to: DOLLAR }));
const silent = (value) => assert.doesNotMatch(JSON.stringify(value), /Mallory/);

// Whether it can be made.

both("whether a switch can be made is asked for bitcoin or for one asset", async (options) => {
  const { client, asked } = await switching({}, options);
  for (const to of [DOLLAR, DOLLAR.toUpperCase(), null]) assert.deepEqual(await client.canConvert(to), { can: true, warnings: [] });
  assert.deepEqual(asked(CHECK).map(({ method, query }) => [method, query.to]),
    [["GET", DOLLAR], ["GET", DOLLAR], ["GET", "bitcoin"]]);
});

both("what stops a switch is a code in this package's words, with the time to ask again", async (options) => {
  const { client, routes } = await switching({
    [CHECK]: {
      can: false, reason: "SWITCH_BUSY", message: FOREIGN, needs: FOREIGN, retryAt: NOW + 60000,
      warnings: ["BACKUP_MISSING", { code: "SOMETHING_NEW", message: FOREIGN, count: 3 }, FOREIGN, { code: "BACKUP_MISSING", count: "2" }],
    },
  }, options);
  const check = await client.canConvert(DOLLAR);
  const { warnings, ...rest } = check;
  assert.deepEqual(rest, { can: false, reason: "SWITCH_BUSY", message: assetMessage("SWITCH_BUSY"), retryAt: NOW + 60000 });
  assert.deepEqual(warnings.map(({ code }) => code), ["BACKUP_MISSING", "SOMETHING_NEW", "INVALID_RESPONSE", "BACKUP_MISSING"]);
  assert.deepEqual(warnings.map((warning) => warning.count), [undefined, 3, undefined, undefined]);
  assert.equal(warnings[0].message, assetMessage("BACKUP_MISSING"));
  // A warning nobody can read is still one, and does not say that something failed.
  for (const { message } of warnings.slice(1, 3)) assert.match(message, /warning/);
  silent(check);
  routes[CHECK] = { can: true, reason: "SWITCH_UNFIT" };
  assert.deepEqual(await client.canConvert(DOLLAR),
    { can: false, reason: "SWITCH_UNFIT", message: assetMessage("SWITCH_UNFIT"), warnings: [] });
  routes[CHECK] = { can: false, reason: FOREIGN };
  assert.equal((await client.canConvert(DOLLAR)).reason, "INVALID_RESPONSE");
});

both("a switch says that unpaid invoices cannot be paid after it, however many there are", async (options) => {
  const message = "Invoices you made in the current unit that are still unpaid can no longer be paid after the switch.";
  for (const count of [{ count: 1 }, { count: 3 }, {}]) {
    const warnings = [{ code: "UNPAID_INVOICES", ...count }];
    const { client } = await switching({ [CHECK]: { can: true, reason: null, needs: null, warnings }, [QUOTE]: quoted({ warnings }) }, options);
    const shown = [{ code: "UNPAID_INVOICES", message, ...count }];
    assert.deepEqual(await client.canConvert(DOLLAR), { can: true, warnings: shown });
    assert.deepEqual((await client.quoteConversion({ to: DOLLAR })).warnings, shown);
  }
});

const LIMITS = { leastSats: 100000, mostSats: 200000 };
both("on a network with limits a wallet reads what a switch may give and about what it would, and nothing that does not read", async (options) => {
  const { client, routes } = await switching({}, options);
  const [check, price] = [{ can: true, reason: null, needs: null, warnings: [] }, quoted()];
  const given = { limits: LIMITS, givesAbout: { sats: 153000 } };
  routes[CHECK] = { ...check, limits: { ...LIMITS, note: FOREIGN }, givesAbout: { sats: 153000, note: FOREIGN } };
  routes[QUOTE] = { ...price, limits: { ...LIMITS, note: FOREIGN } };
  assert.deepEqual(await client.canConvert(DOLLAR), { can: true, limits: LIMITS, givesAbout: { unit: null, sats: 153000 }, warnings: [] });
  assert.deepEqual((await client.quoteConversion({ to: DOLLAR })).limits, LIMITS);
  // Where nothing is limited the wallet says null, and one of an earlier version says nothing.
  const wrong = [null, FOREIGN, {}, [], 5, { leastSats: 100000 }, { leastSats: "100000", mostSats: 200000 }, { leastSats: -1, mostSats: 200000 }];
  for (const limits of [undefined, ...wrong]) {
    routes[CHECK] = { ...check, limits, givesAbout: given.givesAbout };
    routes[QUOTE] = { ...price, limits };
    assert.deepEqual(await client.canConvert(DOLLAR), { can: true, givesAbout: { unit: null, sats: 153000 }, warnings: [] });
    assert.equal("limits" in await client.quoteConversion({ to: DOLLAR }), false);
  }
  for (const givesAbout of [undefined, null, FOREIGN, {}, { sats: "153000" }, { sats: -1 }, { sats: 0.5 }, { units: "5", assetId: DOLLAR }]) {
    routes[CHECK] = { ...check, limits: LIMITS, givesAbout };
    assert.deepEqual(await client.canConvert(DOLLAR), { can: true, limits: LIMITS, warnings: [] });
  }
});

both("a bound that a switch would pass is named with what helps", async (options) => {
  const { client, routes } = await switching({}, options);
  const [least, most] = ["at least 100,000 sats", "at most 200,000 sats"];
  const [below, above] = ["A payment to this wallet can change that.", "Pay some of it out first."];
  const say = async (reason, over) => {
    routes[CHECK] = { can: false, reason, limits: LIMITS, givesAbout: null, needs: null, warnings: [], ...over };
    const check = await client.canConvert(DOLLAR);
    // An app can say it again with what it has: the check of this package, or the module's own answer.
    for (const details of [check, routes[CHECK]]) assert.equal(refusalMessage(reason, details), check.message);
    return check.message;
  };
  assert.equal(await say("SWITCH_BELOW_LIMIT", { givesAbout: { sats: 98300 } }),
    `A switch to an asset takes ${least}, and this one would give about 98,300 sats. ${below}`);
  assert.equal(await say("SWITCH_ABOVE_LIMIT", { givesAbout: { sats: 212000 } }),
    `A switch to an asset takes ${most}, and this one would give about 212,000 sats. ${above}`);
  // Without the amount, and with one that is inside of the bound: the primary's price was what passed it.
  for (const givesAbout of [null, undefined, { sats: FOREIGN }, { sats: 150000 }]) {
    assert.equal(await say("SWITCH_BELOW_LIMIT", { givesAbout }), `A switch to an asset takes ${least}. ${below}`);
    assert.equal(await say("SWITCH_ABOVE_LIMIT", { givesAbout }), `A switch to an asset takes ${most}. ${above}`);
  }
  for (const code of ["SWITCH_BELOW_LIMIT", "SWITCH_ABOVE_LIMIT"]) {
    assert.equal(await say(code, { limits: null, givesAbout: { sats: 5 } }), assetMessage(code));
    routes[QUOTE] = said(code);
    await assert.rejects(client.quoteConversion({ to: DOLLAR }), { code, message: assetMessage(code) });
  }
});

both("a fee that is high for the amount is told, and its rate asks for the same price all the same", async (options) => {
  const { client, asked, routes } = await switching({
    [QUOTE]: ({ satPerVbyte }) => (satPerVbyte === 37.5 ? quoted({ feeSats: 22500 })
      : said("SWITCH_FEE_HIGH", { details: { feeSats: 22500, satPerVbyte: 37.5, retryAt: NOW + 60000, now: NOW, note: FOREIGN } })),
  }, options);
  const refused = await client.quoteConversion({ to: DOLLAR }).catch((error) => error);
  const message = "The network fee of this switch is 22,500 sats now. That is more than a tenth of what it moves. Try again when fees are lower.";
  assert.deepEqual([refused.code, refused.message, refused.feeSats, refused.satPerVbyte, refused.retryAt],
    ["SWITCH_FEE_HIGH", message, 22500, 37.5, NOW + 60000]);
  assert.equal(refusalMessage(refused.code, refused), message);
  silent(refused);
  const review = await client.quoteConversion({ to: DOLLAR, satPerVbyte: refused.satPerVbyte });
  assert.equal(review.feeSats, 22500);
  assert.equal((await client.convert(review)).id, review.id);
  // One that names no rate leaves it to the wallet, as before.
  for (const satPerVbyte of [undefined, null]) await assert.rejects(client.quoteConversion({ to: null, satPerVbyte }), { code: "SWITCH_FEE_HIGH" });
  assert.deepEqual(asked(QUOTE).map(({ body }) => body),
    [{ to: DOLLAR }, { to: DOLLAR, satPerVbyte: 37.5 }, { to: "bitcoin" }, { to: "bitcoin" }]);
  for (const details of [undefined, {}, { feeSats: FOREIGN, satPerVbyte: FOREIGN }, { feeSats: -1, satPerVbyte: 0 }]) {
    routes[QUOTE] = said("SWITCH_FEE_HIGH", { details });
    const error = await client.quoteConversion({ to: DOLLAR }).catch((problem) => problem);
    assert.equal(error.message, assetMessage("SWITCH_FEE_HIGH"));
    assert.deepEqual([error.feeSats, error.satPerVbyte], [undefined, undefined]);
  }
});

both("an answer that does not read is never a yes", async (options) => {
  const { client, routes } = await switching({}, options);
  for (const answer of [() => null, "yes", [], {}, { can: "yes" }, { can: 1 }]) {
    routes[CHECK] = answer;
    await assert.rejects(client.canConvert(DOLLAR), { code: "INVALID_RESPONSE", message: assetMessage("INVALID_RESPONSE") });
  }
  routes[CHECK] = said("SWITCH_BUSY", { details: { retryAt: NOW + 5000 } });
  await assert.rejects(client.canConvert(DOLLAR),
    { name: "WalletError", code: "SWITCH_BUSY", message: assetMessage("SWITCH_BUSY"), retryAt: NOW + 5000 });
});

both("a target that is neither bitcoin nor an asset's ID is refused without asking", async (options) => {
  const { client, calls } = await switching({}, options);
  for (const to of [undefined, "", "bitcoin", "BTC", DOLLAR.slice(2), 5, {}, [DOLLAR]]) {
    await assert.rejects(client.canConvert(to), { code: "INVALID_PARAMS" });
    await assert.rejects(client.quoteConversion({ to }), { code: "INVALID_PARAMS" });
  }
  await assert.rejects(client.quoteConversion(), { code: "INVALID_PARAMS" });
  for (const id of [undefined, "", "short", `${SWITCH}/../x`, 5]) await assert.rejects(client.getConversion(id), { code: "INVALID_PARAMS" });
  assert.deepEqual(calls, []);
});

both("a wallet whose record does not name assets is refused a switch without asking", async (options) => {
  const { client, calls } = assetWallet(holdsBitcoin, { ...options, assets: undefined });
  for (const call of [() => client.canConvert(null), () => client.quoteConversion({ to: DOLLAR }), () => client.getConversion(SWITCH)])
    await assert.rejects(call(), { code: "ASSETS_UNAVAILABLE", message: assetMessage("ASSETS_UNAVAILABLE") });
  assert.deepEqual(calls.filter(({ path }) => path.startsWith("/x/")), []);
});

// The review.

both("a quote is a review of what the switch gives, about what it gets, and what it costs", async (options) => {
  const { client, asked, routes } = await switching({ [QUOTE]: quoted({ warnings: ["SOMETHING_NEW"], note: FOREIGN }) }, options);
  const { warnings, ...review } = await client.quoteConversion({ to: DOLLAR.toUpperCase() });
  assert.deepEqual(review, {
    id: SWITCH, to: DOLLAR, gives: { unit: null, sats: 300000 }, getsAbout: { unit: asUnit(dollar), units: "178571" },
    feeSats: 420, keepsSats: 1000, receiveUnits: "90000", expiresAt: NOW + 120000,
  });
  assert.deepEqual(warnings.map(({ code }) => code), ["SOMETHING_NEW"]);
  routes[QUOTE] = quoted({ gives: { assetId: DOLLAR, units: MAX }, getsAbout: { sats: 299000 }, keepsSats: null, receiveUnits: null });
  assert.deepEqual(await client.quoteConversion({ to: null }), {
    id: SWITCH, to: null, gives: { unit: asUnit(dollar), units: MAX }, getsAbout: { unit: null, sats: 299000 },
    feeSats: 420, expiresAt: NOW + 120000, warnings: [],
  });
  assert.deepEqual(asked(QUOTE).map(({ method, body }) => [method, body]), [["POST", { to: DOLLAR }], ["POST", { to: "bitcoin" }]]);
});

both("a review says what of the fee the wallet's own bitcoin pays, and the switch says it too", async (options) => {
  const back = { gives: { assetId: DOLLAR, units: "120" }, getsAbout: { sats: 0 }, keepsSats: null, receiveUnits: null };
  const wallet = await switching({ [QUOTE]: quoted({ ...back, feeFromBalanceSats: 300 }), [START]: lost(), [STATUS]: lost() }, options);
  const { client, routes } = wallet;
  const review = await client.quoteConversion({ to: null });
  assert.deepEqual([review.getsAbout.sats, review.feeSats, review.feeFromBalanceSats], [0, 420, 300]);
  // The person agreed to that part, so it stays with a switch nobody can answer for.
  assert.equal((await client.convert(review)).feeFromBalanceSats, 300);
  const switched = { gives: back.gives, gets: { sats: 5 } };
  routes[STATUS] = status({ ...switched, phase: "agreeing", feeSats: null });
  assert.equal((await client.getConversion(SWITCH)).feeFromBalanceSats, 300);
  // And gives way to what the switch says of itself, also where that is nothing.
  routes[STATUS] = status({ ...switched, phase: "agreeing", feeSats: 415, feeFromBalanceSats: 0 });
  assert.equal((await client.getConversion(SWITCH)).feeFromBalanceSats, 0);
  // A wallet of an earlier version does not say it, and neither does its review.
  routes[QUOTE] = quoted(back);
  assert.equal("feeFromBalanceSats" in (await client.quoteConversion({ to: null })), false);
});

both("a quote that leaves out a figure, or is for another switch, is no review", async (options) => {
  const { client, routes, asked } = await switching({}, options);
  for (const over of [
    { quoteId: undefined }, { quoteId: "short" }, { feeSats: null }, { feeSats: "420" }, { expiresAt: undefined }, { expiresAt: "soon" },
    { gives: null }, { gives: { sats: "300000" } }, { gives: { assetId: DOLLAR, units: "5" } },
    { getsAbout: null }, { getsAbout: { units: "178571" } }, { getsAbout: { assetId: DOLLAR, units: 178571 } },
    { getsAbout: { assetId: GOLD, units: "178571" } }, { getsAbout: { sats: 1 } },
    // What comes out of the wallet's own bitcoin is part of the fee, and never more than all of it.
    { feeFromBalanceSats: null }, { feeFromBalanceSats: "300" }, { feeFromBalanceSats: -1 }, { feeFromBalanceSats: 421 },
  ]) {
    routes[QUOTE] = quoted(over);
    await assert.rejects(client.quoteConversion({ to: DOLLAR }), { code: "INVALID_RESPONSE" }, JSON.stringify(over));
  }
  routes[QUOTE] = quoted({ expiresAt: NOW });
  await assert.rejects(client.quoteConversion({ to: DOLLAR }), { code: "QUOTE_EXPIRED", message: assetMessage("QUOTE_EXPIRED") });
  routes[QUOTE] = said("SWITCH_BELOW_RESERVE");
  await assert.rejects(client.quoteConversion({ to: DOLLAR }), { code: "SWITCH_BELOW_RESERVE", message: assetMessage("SWITCH_BELOW_RESERVE") });
  // None of them left a review behind.
  await assert.rejects(client.convert({ id: SWITCH }), { code: "INVALID_REVIEW" });
  assert.equal(asked(START).length, 0);
});

test("a quote waits for the primary's price as a receive's does, and a start is never given up", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const signals = {};
  const answer = (result) => ({ ok: true, status: 200, json: async () => ({ ok: true, result }) });
  let held = true;
  const client = new WalletClient({ url: "http://127.0.0.1:8787", token: "test-token", walletId: "wallet-1" }, {
    now: () => NOW,
    fetch: async (url, { signal }) => {
      const path = url.replace(/^.*\/api/, "");
      signals[path] = signal;
      if (path === "/wallets/wallet-1") return answer({ id: "wallet-1", assets: true, lfbw: { enabled: true } });
      if (held) return new Promise((_, reject) => signal.addEventListener("abort", () => reject(new Error("aborted"))));
      return answer(path === START ? status() : quoted());
    },
  });
  const refused = assert.rejects(client.quoteConversion({ to: DOLLAR }), { code: "NETWORK_ERROR" });
  await settle();
  t.mock.timers.tick(24999);
  assert.equal(signals[QUOTE].aborted, false);
  t.mock.timers.tick(1);
  assert.equal(signals[QUOTE].aborted, true);
  await refused;
  held = false;
  await client.convert(await client.quoteConversion({ to: DOLLAR }));
  assert.equal(START in signals, true);
  assert.equal(signals[START], undefined);
});

both("a review starts one switch, once", async (options) => {
  const wallet = await switching({}, options);
  const review = await wallet.client.quoteConversion({ to: DOLLAR });
  const [first, second] = await Promise.allSettled([wallet.client.convert(review), wallet.client.convert(review)]);
  assert.equal(first.value.phase, "starting");
  assert.equal(second.reason.code, "SWITCH_IN_PROGRESS");
  // Sent once more, it is answered with the switch it started: an error would say that none did.
  assert.deepEqual(await wallet.client.convert(review), first.value);
  wallet.clock.now = review.expiresAt;
  assert.deepEqual(await wallet.client.convert(review), first.value);
  assert.equal(wallet.asked(START).length, 1);
});

both("a price asked for again and run out is answered with the switch its first start may have made", async (options) => {
  const wallet = await switching({ [START]: lost(), [STATUS]: lost() }, options);
  assert.equal((await wallet.client.convert(await wallet.client.quoteConversion({ to: DOLLAR }))).phase, "uncertain");
  const again = await wallet.client.quoteConversion({ to: DOLLAR });
  wallet.clock.now = again.expiresAt;
  assert.equal((await wallet.client.convert(again)).phase, "uncertain");
  assert.equal(wallet.asked(START).length, 1);
});

both("a second switch does not start, nor take the place of the first, while that one runs or may", async (options) => {
  const wallet = await switching({ [START]: status(), [STATUS]: status({ phase: "agreeing" }) }, options);
  const first = await wallet.client.quoteConversion({ to: DOLLAR });
  wallet.routes[QUOTE] = quoted({ quoteId: "f6".repeat(32), getsAbout: { assetId: GOLD, units: "5" } });
  const second = await wallet.client.quoteConversion({ to: GOLD });
  await wallet.client.convert(first);
  await assert.rejects(wallet.client.convert(second), { code: "SWITCH_IN_PROGRESS" });
  wallet.routes[STATUS] = lost();
  await assert.rejects(wallet.client.convert(second), { code: "SWITCH_IN_PROGRESS" });
  assert.equal(wallet.asked(START).length, 1);
  wallet.routes["/x/assets/state"] = { ...holdsBitcoin["/x/assets/state"], conversion: { id: SWITCH, phase: "agreeing", to: DOLLAR, txid: null } };
  assert.equal((await wallet.client.snapshot()).conversion.id, SWITCH);
  // Once the first has ended, the second review is as good as it was.
  wallet.routes[STATUS] = status({ phase: "returned", reason: "PRIMARY_DECLINED" });
  wallet.routes[START] = status({ id: "f6".repeat(32) });
  assert.equal((await wallet.client.convert(second)).id, second.id);
});

both("a switch that has ended does not say that none runs while the state does not read", async (options) => {
  const wallet = await switching({}, options);
  await start(wallet);
  moveOn(wallet, "done");
  wallet.routes[STATE] = lost();
  const snapshot = await wallet.client.snapshot();
  assert.equal("conversion" in snapshot, false);
  assert.equal(snapshot.activity[0].status, "completed");
  moveOn(wallet, "done");
  assert.equal((await wallet.client.snapshot()).conversion, null);
});

both("a changed review, an expired one and one of another client or wallet start nothing", async (options) => {
  const wallet = await switching({ [QUOTE]: quoted({ warnings: ["SOMETHING_NEW"] }) }, options);
  const other = await switching({}, options);
  const { client } = wallet;
  const review = await client.quoteConversion({ to: DOLLAR });
  await assert.rejects(other.client.convert(review), { code: "INVALID_REVIEW" });
  for (const change of [
    { to: GOLD }, { feeSats: 1 }, { warnings: [] }, { expiresAt: NOW + 999999 }, { gives: { unit: null, sats: 1 } },
    { getsAbout: { ...review.getsAbout, units: "999999" } }, { extra: true },
  ]) await assert.rejects(client.convert({ ...review, ...change }), { code: "REVIEW_CHANGED" }, JSON.stringify(change));
  for (const none of [undefined, null, {}, SWITCH]) await assert.rejects(client.convert(none), { code: "INVALID_REVIEW" });
  // What the app does to its copy does not reach the one that is held.
  review.warnings.length = 0;
  await assert.rejects(client.convert(review), { code: "REVIEW_CHANGED" });
  const late = await client.quoteConversion({ to: DOLLAR });
  wallet.clock.now = late.expiresAt;
  await assert.rejects(client.convert(late), { code: "QUOTE_EXPIRED" });
  wallet.clock.now = NOW;
  client.selectWallet("wallet-2");
  client.selectWallet("wallet-1");
  await assert.rejects(client.convert(late), { code: "INVALID_REVIEW" });
  assert.equal(wallet.asked(START).length + other.asked(START).length, 0);
});

both("a review priced by one primary ends with it", async (options) => {
  const { client, routes, asked, record } = await switching({}, options);
  routes["/api/config"] = { ...routes["/api/config"], primariesAvailable: true };
  routes["/primaries"] = { primaries: [] };
  routes["/primaries/threshold"] = {};
  for (const change of [() => client.updatePrimary(record.lfbw.primaryUri), () => client.setPrimariesThreshold(null)]) {
    const review = await client.quoteConversion({ to: DOLLAR });
    await change();
    await assert.rejects(client.convert(review), { code: "INVALID_REVIEW" });
  }
  if (client.embedded) {
    const review = await client.quoteConversion({ to: DOLLAR });
    await client.close();
    await assert.rejects(client.convert(review), { code: "INVALID_REVIEW" });
  }
  assert.equal(asked(START).length, 0);
});

// The start.

both("a start carries the review's own ID, as the key where a header travels and in the body everywhere", async (options) => {
  const wallet = await switching({ "/x/assets/switch/start": status({ message: FOREIGN, reason: null }) }, options);
  const conversion = await start(wallet);
  assert.deepEqual(conversion, { id: SWITCH, phase: "starting", message: assetMessage("starting"), ...sides, feeSats: 415, confirmations: 0, needed: 3 });
  const [{ method, body, headers }] = wallet.asked(START);
  assert.equal(method, "POST");
  assert.deepEqual(body, { quoteId: SWITCH });
  assert.equal(headers?.["X-Idempotency-Key"], options.transport === "host" ? SWITCH : undefined);
  // No other request takes one: the engine refuses a key where it does not honour it.
  assert.equal(wallet.calls.filter((call) => call.headers?.["X-Idempotency-Key"]).length, options.transport === "host" ? 1 : 0);
  assert.equal(wallet.asked(STATUS).length, 0);
});

both("until the exact trade is agreed on, a switch shows what its review said", async (options) => {
  const early = status({ gives: null, gets: null, feeSats: null });
  for (const routes of [{ [START]: early }, { [START]: lost(), [STATUS]: early }]) {
    const wallet = await switching(routes, options);
    const { gives, gets, feeSats, phase } = await start(wallet);
    assert.deepEqual({ gives, gets, feeSats, phase }, { ...reviewed, phase: "starting" });
    wallet.routes[STATUS] = status({ phase: "agreeing", feeSats: null });
    const { conversion } = await wallet.client.snapshot();
    assert.deepEqual([conversion.gets, conversion.feeSats], [sides.gets, 420]);
  }
});

both("a start whose answer is lost or does not read is found by its ID", async (options) => {
  for (const answer of [
    lost(), () => null, {}, status({ id: "another-switch" }), said("WALLET_ERROR", { status: 502 }), said("SOMETHING_NEW"),
    said("INTERNAL_ERROR", { module: false, status: 500 }),
  ]) {
    const wallet = await switching({ [START]: answer, [STATUS]: status({ phase: "agreeing" }) }, options);
    const conversion = await start(wallet);
    assert.equal(conversion.phase, "agreeing");
    assert.deepEqual(conversion.gets, sides.gets);
    assert.equal(wallet.asked(START).length, 1);
    assert.deepEqual(wallet.asked(STATUS).map(({ query }) => query.id), [SWITCH]);
  }
});

both("a start nobody can answer for is uncertain, shows as one, and is not made again", async (options) => {
  const wallet = await switching({ [START]: lost(), [STATUS]: lost() }, options);
  const expected = { id: SWITCH, phase: "uncertain", message: assetMessage("uncertain"), ...reviewed };
  assert.deepEqual(await start(wallet), expected);
  wallet.clock.now += 5000;
  for (const answer of [lost(), never, noRoute, said("ASSETS_STARTING", { status: 503 }), {}, status({ id: "another-switch" })]) {
    wallet.routes[STATUS] = answer;
    const { conversion, activity } = await wallet.client.snapshot();
    assert.deepEqual(conversion, expected);
    assert.equal(activity.length, 1);
    assert.equal(activity[0].id, `switch:${SWITCH}`);
    assert.equal(activity[0].status, "uncertain");
    assert.equal(activity[0].timestamp, NOW);
  }
  // It shows while the module does not answer at all, too.
  wallet.routes[STATE] = lost();
  assert.deepEqual((await wallet.client.snapshot()).conversion, expected);
  assert.equal(wallet.asked(START).length, 1);
});

both("an uncertain switch is found again by the snapshot", async (options) => {
  const store = appStore();
  const wallet = await switching({ [START]: lost(), [STATUS]: lost() }, { ...options, store });
  await start(wallet);
  wallet.routes[STATUS] = status({ phase: "confirming", txid: TXID });
  // The state does not name it yet.
  const found = await wallet.client.snapshot();
  assert.equal(found.conversion.phase, "confirming");
  assert.deepEqual(found.conversion.gets, sides.gets);
  assert.equal(found.activity[0].status, "pending");
  moveOn(wallet, "done", { txid: TXID });
  const done = await wallet.client.snapshot();
  assert.equal(done.conversion, null);
  assert.deepEqual(done.activity.map(({ id, status }) => [id, status]), [[`switch:${SWITCH}`, "completed"]]);
  assert.equal(store.rows().length, 1);
  assert.equal(wallet.asked(START).length, 1);
});

both("an uncertain switch is found again by its ID", async (options) => {
  const wallet = await switching({ [START]: lost(), [STATUS]: lost() }, options);
  const { id } = await start(wallet);
  await assert.rejects(wallet.client.getConversion(id), { code: options.transport === "host" ? "NETWORK_ERROR" : "ENGINE_UNAVAILABLE" });
  wallet.routes[STATUS] = status({ phase: "agreeing" });
  assert.equal((await wallet.client.getConversion(id)).phase, "agreeing");
  // Now the state says that it is over. How it ended does not read yet, so its row waits for that.
  wallet.routes[STATUS] = lost();
  const { conversion, activity } = await wallet.client.snapshot();
  assert.equal(conversion, null);
  assert.equal(activity[0].status, "pending");
});

both("a start whose answer is lost is what a snapshot has heard of it meanwhile", async (options) => {
  let answer;
  const wallet = await switching({ [START]: () => new Promise((resolve) => { answer = resolve; }) }, options);
  const converting = start(wallet);
  await settle();
  moveOn(wallet, "agreeing");
  assert.equal((await wallet.client.snapshot()).conversion.phase, "agreeing");
  wallet.routes[STATUS] = lost();
  answer(null);
  const conversion = await converting;
  assert.equal(conversion.phase, "agreeing");
  assert.deepEqual(conversion.gets, sides.gets);
});

both("a switch the module does not know may still start until its price has run out, and never after", async (options) => {
  const wallet = await switching({ [START]: lost(), [STATUS]: never }, options);
  const { client, clock, routes } = wallet;
  assert.equal((await start(wallet)).phase, "uncertain");
  assert.equal((await client.getConversion(SWITCH)).phase, "uncertain");
  // Some time more, for clocks that do not agree and an answer on its way.
  clock.now = NOW + 120000 + 59999;
  assert.equal((await client.getConversion(SWITCH)).phase, "uncertain");
  clock.now++;
  // Only the module can say so.
  routes[STATUS] = noRoute;
  await assert.rejects(client.getConversion(SWITCH), { code: "NOT_FOUND" });
  assert.equal((await client.snapshot()).conversion.phase, "uncertain");
  routes[STATUS] = never;
  const { conversion, activity } = await client.snapshot();
  assert.equal(conversion, null);
  assert.equal(activity.length, 1);
  assert.equal(activity[0].status, "failed");
  assert.equal(activity[0].title, "Switch not made");
  assert.equal(activity[0].conversion.phase, "returned");
  assert.equal((await client.getConversion(SWITCH)).phase, "returned");
});

both("a switch the module has told of is never taken for one that did not start", async (options) => {
  for (const told of ["by its ID", "in the state"]) {
    const wallet = await switching({ [START]: lost(), [STATUS]: lost() }, options);
    await start(wallet);
    moveOn(wallet, "uncertain");
    if (told === "in the state") wallet.routes[STATUS] = lost();
    assert.equal((await wallet.client.snapshot()).conversion.phase, "uncertain", told);
    // Long after its price has run out, the module has lost track of it.
    wallet.clock.now += 3600000;
    wallet.routes[STATE] = plain;
    wallet.routes[STATUS] = never;
    await assert.rejects(wallet.client.getConversion(SWITCH), { code: "NOT_FOUND" }, told);
    const { conversion, activity } = await wallet.client.snapshot();
    assert.equal(conversion.phase, "uncertain", told);
    assert.equal(activity[0].status, "uncertain", told);
  }
});

both("a switch nobody started here and the module does not know is an error", async (options) => {
  const { client } = await switching({ [STATUS]: never }, options);
  await client.quoteConversion({ to: DOLLAR });
  await assert.rejects(client.getConversion(SWITCH), { name: "WalletError", code: "NOT_FOUND", message: /knows no such switch/ });
});

both("a refused start says why, and that nothing started", async (options) => {
  for (const [answer, code] of [
    [said("SWITCH_BUSY", { details: { retryAt: NOW + 5000 } }), "SWITCH_BUSY"],
    [said("QUOTE_EXPIRED", { status: 410 }), "QUOTE_EXPIRED"],
    [said("WALLET_ERROR", { status: 502 }), "WALLET_ERROR"],
    [said("SOMETHING_NEW"), "SOMETHING_NEW"],
  ]) {
    const wallet = await switching({ [START]: answer, [STATUS]: never }, options);
    const error = await start(wallet).then(assert.fail, (reason) => reason);
    assert.equal(error.name, "WalletError");
    assert.equal(error.code, code);
    assert.equal(error.message, assetMessage(code));
    assert.equal(error.retryAt, code === "SWITCH_BUSY" ? NOW + 5000 : undefined);
    const { conversion, activity } = await wallet.client.snapshot();
    assert.equal(conversion, null);
    assert.deepEqual(activity, []);
    assert.equal(wallet.asked(START).length, 1);
  }
});

both("a refusal is only as good as what the module knows of the switch", async (options) => {
  // It answers for the module once the switch's own record cannot be read.
  const unread = await switching({ [START]: said("SWITCH_BUSY"), [STATUS]: lost() }, options);
  const uncertain = await start(unread);
  assert.equal(uncertain.phase, "uncertain");
  assert.equal(uncertain.reason, "SWITCH_BUSY");
  assert.equal(uncertain.message, assetMessage("uncertain"));
  // A failure on the way to the module proves nothing, even where the module knows of no switch yet.
  for (const answer of [lost(), said("INTERNAL_ERROR", { module: false, status: 500 }), said("HOST_ERROR", { module: false, status: 504 })]) {
    const wallet = await switching({ [START]: answer, [STATUS]: never }, options);
    assert.equal((await start(wallet)).phase, "uncertain");
  }
});

both("a request the engine turns away before the module starts nothing and asks nothing more", async (options) => {
  for (const [code, httpStatus] of [["UNAUTHORIZED", 401], ["FORBIDDEN", 403], ["NOT_FOUND", 404], ["INVALID_PARAMS", 400]]) {
    const wallet = await switching({ [START]: said(code, { module: false, status: httpStatus }), [STATUS]: lost() }, options);
    await assert.rejects(start(wallet), { code, message: assetMessage(code) });
    assert.equal(wallet.asked(STATUS).length, 0);
    assert.equal((await wallet.client.snapshot()).conversion, null);
  }
});

both("a review of a price that was asked for again after a lost start is the same switch", async (options) => {
  const wallet = await switching({ [START]: lost(), [STATUS]: never }, options);
  await start(wallet);
  // The module still has the first price unused, and answers with it.
  wallet.routes[START] = status({ phase: "agreeing" });
  assert.equal((await start(wallet)).phase, "agreeing");
  assert.deepEqual(wallet.asked(START).map(({ body }) => body.quoteId), [SWITCH, SWITCH]);
  moveOn(wallet, "agreeing");
  assert.equal((await wallet.client.snapshot()).activity.length, 1);
});

both("a second start that is lost may begin until its own price has run out", async (options) => {
  const wallet = await switching({ [START]: lost(), [STATUS]: never }, options);
  await start(wallet);
  wallet.routes[QUOTE] = quoted({ expiresAt: NOW + 600000 });
  await start(wallet);
  for (const [now, phase] of [[NOW + 180000, "uncertain"], [NOW + 660000, "returned"]]) {
    wallet.clock.now = now;
    assert.equal((await wallet.client.getConversion(SWITCH)).phase, phase);
  }
});

both("a wallet starts one switch at a time", async (options) => {
  let answer;
  const wallet = await switching({ [START]: () => new Promise((resolve) => { answer = resolve; }) }, options);
  const first = start(wallet);
  await settle();
  // The module has not used the price yet, and gives it again.
  const again = await wallet.client.quoteConversion({ to: DOLLAR });
  await assert.rejects(Promise.race([wallet.client.convert(again), settle()]),
    { code: "SWITCH_IN_PROGRESS", message: assetMessage("SWITCH_IN_PROGRESS") });
  assert.equal(wallet.asked(START).length, 1);
  answer(said("SWITCH_BUSY"));
  wallet.routes[STATUS] = never;
  await assert.rejects(first, { code: "SWITCH_BUSY" });
  // The review was not used up, and another start may go now.
  wallet.routes[START] = status();
  assert.equal((await wallet.client.convert(again)).phase, "starting");
});

both("a refused start is no error while an earlier one by the same quote may still begin", async (options) => {
  for (const no of [said("PRIMARY_SHORT"), said("UNAUTHORIZED", { module: false, status: 401 })]) {
    const wallet = await switching({ [START]: lost(), [STATUS]: never }, options);
    await start(wallet);
    wallet.routes[START] = no;
    assert.equal((await start(wallet)).phase, "uncertain");
    // The first request was only late.
    moveOn(wallet, "agreeing");
    assert.equal((await start(wallet)).phase, "agreeing");
  }
});

both("a switch that was not made says nothing about the next start by the same quote", async (options) => {
  const wallet = await switching({ [START]: status({ phase: "returned", txid: TXID, reason: "PEER_UNREACHABLE" }) }, options);
  assert.equal((await start(wallet)).phase, "returned");
  // The quote was not used, so its ID comes again.
  wallet.routes[START] = wallet.routes[STATUS] = lost();
  const again = await start(wallet);
  assert.deepEqual([again.phase, again.reason, again.txid], ["uncertain", undefined, undefined]);
  assert.equal((await wallet.client.snapshot()).conversion.phase, "uncertain");
  wallet.routes[START] = status({ phase: "returned", txid: TXID });
  await start(wallet);
  wallet.routes[START] = status();
  assert.equal((await start(wallet)).txid, undefined);
});

both("a start's answer belongs to the wallet it was made in", async (options) => {
  let answer;
  const wallet = await switching({ [START]: () => new Promise((resolve) => { answer = resolve; }), [STATUS]: lost() }, options);
  wallet.routes["/api/wallets/wallet-2"] = { ...wallet.record, id: "wallet-2" };
  wallet.routes["/api/wallets/wallet-2/activity"] = [];
  const { client } = wallet;
  const review = await client.quoteConversion({ to: DOLLAR });
  const converting = client.convert(review);
  await settle();
  client.selectWallet("wallet-2");
  answer({});
  assert.equal((await converting).phase, "uncertain");
  assert.deepEqual(wallet.asked(STATUS).map(({ wallet: id }) => id), ["wallet-1"]);
  const elsewhere = await client.snapshot();
  assert.equal(elsewhere.conversion, null);
  assert.deepEqual(elsewhere.activity, []);
  await assert.rejects(client.getConversion(SWITCH), { code: options.transport === "host" ? "NETWORK_ERROR" : "ENGINE_UNAVAILABLE" });
  client.selectWallet("wallet-1");
  assert.equal((await client.snapshot()).conversion.phase, "uncertain");
});

// On its way.

both("a switch shows in the snapshot from its start to its end", async (options) => {
  const wallet = await switching({}, { ...options, store: appStore() });
  await start(wallet);
  // The state names a switch only once its channel has begun it, whether or not it can be asked for by its ID.
  assert.equal((await wallet.client.snapshot()).conversion.phase, "starting");
  wallet.routes[STATUS] = lost();
  assert.equal((await wallet.client.snapshot()).conversion.phase, "starting");
  for (const [phase, over] of [
    ["agreeing", {}], ["confirming", { txid: TXID }], ["confirming", { txid: TXID, confirmations: 2 }],
    ["confirming", { txid: TXID, confirmations: 3, held: true, reason: "CHANNEL_HELD" }],
  ]) {
    moveOn(wallet, phase, over);
    const { conversion, activity } = await wallet.client.snapshot();
    const { message, ...rest } = conversion;
    assert.deepEqual(rest, {
      id: SWITCH, phase, ...sides, feeSats: 415, confirmations: 0, needed: 3, ...over,
    });
    assert.equal(message, over.held ? `${assetMessage(phase)} ${assetMessage("CHANNEL_HELD")}` : assetMessage(phase));
    assert.deepEqual(activity.map(({ id, status, timestamp }) => [id, status, timestamp]), [[`switch:${SWITCH}`, "pending", NOW]]);
    wallet.clock.now += 60000;
  }
  moveOn(wallet, "done", { txid: TXID, confirmations: 3 });
  const { conversion, activity } = await wallet.client.snapshot();
  assert.equal(conversion, null);
  assert.equal(activity.length, 1);
  assert.equal(activity[0].status, "completed");
  assert.equal(activity[0].title, "Switched to an asset");
  assert.deepEqual([activity[0].conversion.gives, activity[0].conversion.gets, activity[0].feeSats], [sides.gives, sides.gets, 415]);
  // Nothing is asked about it any more.
  const before = wallet.asked(STATUS).length;
  await wallet.client.snapshot();
  assert.equal(wallet.asked(STATUS).length, before);
});

both("a switch another device started is shown with its sides too", async (options) => {
  const wallet = await switching({}, options);
  moveOn(wallet, "confirming", { txid: TXID, confirmations: 1 });
  const full = (await wallet.client.snapshot()).conversion;
  assert.deepEqual(full.gives, sides.gives);
  assert.equal(full.confirmations, 1);
  // The state alone says where it goes; what was known of the rest stays, but not how far it was.
  wallet.routes[STATUS] = lost();
  assert.deepEqual((await wallet.client.snapshot()).conversion,
    { id: SWITCH, phase: "confirming", message: assetMessage("confirming"), ...sides, feeSats: 415, txid: TXID });
  // Of a switch with another ID nothing was known.
  wallet.routes[STATE] = { ...plain, conversion: { id: "another-switch", phase: "agreeing", to: "bitcoin", txid: null } };
  assert.deepEqual((await wallet.client.snapshot()).conversion,
    { id: "another-switch", phase: "agreeing", message: assetMessage("agreeing"), gives: null, gets: { unit: null, sats: null } });
});

both("a snapshot that was being read when a switch started does not hide it", async (options) => {
  const older = { id: "an-older-switch", phase: "confirming", to: DOLLAR, txid: null };
  const returned = status({ phase: "returned" });
  for (const [stated, now, begun, shown] of [
    [older, "returned", lost(), SWITCH], [older, "confirming", lost(), SWITCH], [null, null, lost(), SWITCH],
    // The new one has ended by then, and the older one long before.
    [older, "confirming", returned, undefined],
  ]) {
    let answer;
    const slow = new Promise((resolve) => { answer = resolve; });
    const wallet = await switching({
      [STATE]: { ...plain, conversion: stated },
      [STATUS]: (_, { id }) => (id === older.id ? slow : lost()),
      "/channels": async () => slow.then(() => holdsBitcoin["/channels"]),
      [START]: begun,
    }, options);
    const reading = wallet.client.snapshot();
    await settle();
    assert.equal((await start(wallet)).phase, shown ? "uncertain" : "returned");
    answer(now && status({ id: older.id, phase: now }));
    assert.equal((await reading).conversion?.id, shown, `${now} in the same read`);
    wallet.routes[STATE] = plain;
    const { conversion, activity } = await wallet.client.snapshot();
    assert.equal(conversion?.id, shown, `${now} in the next read`);
    assert.equal(activity.filter((row) => row.id === `switch:${SWITCH}`).length, 1);
  }
});

both("asking for an older switch leaves the one under way where it is", async (options) => {
  const wallet = await switching({}, options);
  moveOn(wallet, "confirming", { txid: TXID });
  await wallet.client.snapshot();
  wallet.routes[STATUS] = status({ id: "an-older-switch", phase: "returned" });
  assert.equal((await wallet.client.getConversion("an-older-switch")).phase, "returned");
  wallet.routes[STATE] = lost();
  const { conversion, activity } = await wallet.client.snapshot();
  assert.equal(conversion.id, SWITCH);
  assert.deepEqual(activity.map(({ id }) => id), [`switch:${SWITCH}`]);
});

both("a switch that ends between two reads has ended", async (options) => {
  const wallet = await switching({}, options);
  moveOn(wallet, "confirming", { txid: TXID });
  wallet.routes[STATUS] = status({ phase: "returned", reason: "PRIMARY_DECLINED" });
  const { conversion, activity } = await wallet.client.snapshot();
  assert.equal(conversion, null);
  assert.equal(activity[0].status, "failed");
  assert.equal(activity[0].conversion.message, `${assetMessage("returned")} ${assetMessage("PRIMARY_DECLINED")}`);
});

both("a switch the history lists as ended is not under way, also while the state does not read", async (options) => {
  const wallet = await switching({}, options);
  moveOn(wallet, "confirming", { txid: TXID });
  await wallet.client.snapshot();
  moveOn(wallet, "done", { txid: TXID });
  wallet.routes[STATE] = lost();
  wallet.routes[STATUS] = lost();
  const snapshot = await wallet.client.snapshot();
  assert.equal("conversion" in snapshot, false);
  assert.equal(snapshot.activity.length, 1);
  assert.equal(snapshot.activity[0].status, "completed");
  assert.deepEqual(snapshot.activity[0].conversion.gives, sides.gives);
});

both("a switch that was done and is stuck after all says so in its row", async (options) => {
  const store = appStore();
  const wallet = await switching({}, { ...options, store });
  moveOn(wallet, "confirming", { txid: TXID });
  await wallet.client.snapshot();
  moveOn(wallet, "done", { txid: TXID });
  assert.equal((await wallet.client.snapshot()).activity[0].status, "completed");
  assert.equal(store.rows().length, 1);
  // Its transaction left the chain again. The history still lists it as it once ended.
  const history = wallet.routes["/x/assets/history"];
  moveOn(wallet, "stuck", { txid: TXID });
  wallet.routes["/x/assets/history"] = history;
  for (const answer of [wallet.routes[STATUS], lost()]) {
    wallet.routes[STATUS] = answer;
    const { conversion, activity } = await wallet.client.snapshot();
    assert.equal(conversion.phase, "stuck");
    assert.deepEqual(activity.map(({ status, timestamp }) => [status, timestamp]), [["pending", NOW]]);
    assert.deepEqual(activity[0].conversion.gives, sides.gives);
    assert.deepEqual(store.rows(), []);
  }
});

both("a wallet with no switch under way is asked about none", async (options) => {
  const { client, asked } = await switching({}, options);
  assert.equal((await client.snapshot()).conversion, null);
  assert.equal(asked(STATUS).length, 0);
  const held = assetWallet({ [STATE]: state(), [STATUS]: status() }, options);
  await held.client.snapshot();
  assert.equal(held.asked(STATUS).length, 0);
});

both("a slow answer about a switch holds the snapshot up no longer than the balance does", async (options, t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const wallet = await switching({ [STATUS]: () => new Promise(() => {}) }, options);
  wallet.routes[STATE] = { ...plain, conversion: { id: SWITCH, phase: "agreeing", to: DOLLAR, txid: null } };
  let snapshot;
  wallet.client.snapshot().then((value) => { snapshot = value; });
  await settle();
  t.mock.timers.tick(5000);
  await settle();
  assert.equal(snapshot.conversion.phase, "agreeing");
  assert.deepEqual(snapshot.conversion.gets, { unit: asUnit(dollar), units: null });
  assert.equal(snapshot.assetError, undefined);
});

// Words.

const PHASES = ["starting", "agreeing", "confirming", "done", "returned", "cancelling", "closed", "stuck", "uncertain"];
const CODES = [
  "ASSETS_STARTING", "INVALID_PARAMS", "NO_PRIMARY", "PEER_UNREACHABLE", "PEER_NO_ASSET_CHANNELS",
  "PEER_GAVE_NO_PRICE", "QUOTE_EXPIRED", "QUOTE_CHANGED", "RATE_TOO_COARSE", "SERVICE_DRAINING", "SWITCH_NOTHING",
  "SWITCH_BELOW_RESERVE", "SWITCH_BUSY", "SWITCH_IN_PROGRESS", "SWITCH_UNFIT", "SWITCH_RECORDS", "SWITCH_PROOFS_TOO_BIG",
  "PRIMARY_SHORT", "PRIMARY_DECLINED", "SWITCH_NOT_OFFERED", "SWITCH_FEERATE", "CHANNEL_HELD", "SWITCH_FAILED", "BACKUP_MISSING",
  "SWITCH_FEE_SHORT", "SWITCH_CHANGED", "PRIMARY_OUTDATED", "WALLET_OUTDATED", "WALLET_UNSUPPORTED", "SWITCH_BELOW_LIMIT",
  "SWITCH_ABOVE_LIMIT", "SWITCH_FEE_HIGH", "PRIMARY_FULL", "ONE_ASSET_ONLY", "ASSET_NOT_TAKEN", "WALLET_NOT_NAMED",
  "CHAIN_NO_ANSWER", "CHAIN_SILENT", "CLOSE_BUSY", "EXIT_COIN_SHORT", "EXIT_FEES_HIGH",
];
test("each phase and each code of a switch has a plain sentence of its own", () => {
  const general = assetMessage("SOMETHING_NEW");
  const sentences = new Set();
  for (const word of [...PHASES, ...CODES]) {
    const message = assetMessage(word);
    assert.match(message, /^[A-Z][^\u{2014}]*\.$/u, word);
    assert.notEqual(message, general, word);
    // No word of the module's, the engine's or the protocol's.
    assert.doesNotMatch(message, /[A-Z]{2}|[Ss]plice|[Qq]uote|[Cc]onversion|[Mm]odule|[Ee]xtension/, `${word}: ${message}`);
    sentences.add(message);
  }
  // A start that failed ended as one that was returned.
  assert.equal(assetMessage("SWITCH_FAILED"), assetMessage("returned"));
  assert.equal(sentences.size, PHASES.length + CODES.length - 1);
});

both("a switch says how it stands in one or two sentences, and keeps a code nobody knows", async (options) => {
  const wallet = await switching({}, options);
  const saying = async (over) => {
    wallet.routes[STATUS] = status({ message: FOREIGN, ...over });
    return wallet.client.getConversion(SWITCH);
  };
  assert.equal((await saying({ phase: "returned", reason: "PRIMARY_SHORT" })).message,
    `${assetMessage("returned")} ${assetMessage("PRIMARY_SHORT")}`);
  assert.equal((await saying({ phase: "returned", reason: "SWITCH_FAILED" })).message, assetMessage("returned"));
  const unknown = await saying({ phase: "returned", reason: "SOMETHING_NEW" });
  assert.equal(unknown.reason, "SOMETHING_NEW");
  assert.equal(unknown.message, assetMessage("returned"));
  const foreign = await saying({ phase: FOREIGN, reason: FOREIGN });
  assert.equal(foreign.phase, "uncertain");
  assert.equal(foreign.message, assetMessage("uncertain"));
  silent(foreign);
  // A reason beside a switch that still runs is not why it ended.
  assert.equal((await saying({ phase: "agreeing", reason: "SWITCH_BUSY" })).message, assetMessage("agreeing"));
  // One that waits for the wallet's Bitcoin server says so.
  for (const reason of ["CHAIN_NO_ANSWER", "CHAIN_SILENT"])
    assert.equal((await saying({ phase: "confirming", reason })).message, `${assetMessage("confirming")} ${assetMessage(reason)}`);
});

both("a switch says its fee rate and since when it waits, and nothing that does not read", async (options) => {
  const wallet = await switching({}, options);
  const reading = async (over) => {
    wallet.routes[STATUS] = status({ phase: "confirming", ...over });
    const { reason, since, satPerVbyte } = await wallet.client.getConversion(SWITCH);
    return [reason, since, satPerVbyte];
  };
  const waits = { reason: "CHAIN_SILENT", since: NOW - 60000 };
  assert.deepEqual(await reading({ ...waits, satPerVbyte: 1.5 }), ["CHAIN_SILENT", NOW - 60000, 1.5]);
  // Without a reason there is nothing that it has had since then.
  assert.deepEqual(await reading({ ...waits, reason: null, satPerVbyte: 7 }), [undefined, undefined, 7]);
  for (const wrong of [undefined, null, FOREIGN, -1, {}])
    assert.deepEqual(await reading({ ...waits, since: wrong, satPerVbyte: wrong }), ["CHAIN_SILENT", undefined, undefined]);
});

// The preview.

const [demoDollar, points] = DEMO_ASSETS;
/** Runs the preview's clock and notes each step the snapshot shows. */
async function watch(client, clock, id) {
  const seen = [];
  for (let second = 0; second <= 60; second++, clock.now += 1000) {
    const { conversion } = await client.snapshot();
    const { phase, confirmations } = conversion ?? await client.getConversion(id);
    const step = phase === "confirming" ? `${phase} ${confirmations}` : phase;
    if (seen[seen.length - 1] !== step) seen.push(step);
  }
  return seen;
}
const preview = (options) => {
  const clock = { now: NOW };
  return { clock, client: new DemoWalletClient({ now: () => clock.now, ...options }) };
};

test("the preview runs a switch through its phases and then holds the asset", async () => {
  const { client, clock } = preview({ unit: null });
  assert.deepEqual(await client.canConvert(demoDollar.assetId), { can: true, warnings: [] });
  const before = await client.snapshot();
  const review = await client.quoteConversion({ to: demoDollar.assetId });
  assert.deepEqual(review.gives, { unit: null, sats: before.balance.availableSats });
  assert.deepEqual(review.getsAbout.unit, demoDollar);
  assert.equal(review.to, demoDollar.assetId);
  assert.equal(review.expiresAt > clock.now, true);
  for (const part of [review.feeSats, review.keepsSats, Number(review.receiveUnits)]) assert.equal(part > 0, true);
  const payment = await client.prepareSend({ request: "demo" });
  const request = await client.quoteReceive({ amountSats: 5000 });
  const started = await client.convert(review);
  assert.equal(started.phase, "starting");
  assert.equal(started.message, assetMessage("starting"));
  assert.deepEqual(await client.convert(review), started);
  // The old balance stands until it is done, and cannot be spent meanwhile.
  clock.now += 6000;
  const during = await client.snapshot();
  assert.equal(during.unit, null);
  assert.deepEqual(during.balance, before.balance);
  assert.equal(during.conversion.phase, "confirming");
  assert.match(during.conversion.txid, /^[a-f0-9]{64}$/);
  assert.deepEqual(during.activity[0].conversion, during.conversion);
  assert.equal(during.activity[0].status, "pending");
  assert.deepEqual(await client.canConvert(null),
    { can: false, reason: "SWITCH_IN_PROGRESS", message: assetMessage("SWITCH_IN_PROGRESS"), warnings: [] });
  for (const call of [
    () => client.quoteConversion({ to: null }), () => client.prepareSend({ request: "demo" }),
    () => client.prepareDrain({ address: "bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4" }), () => client.quoteReceive(),
  ]) await assert.rejects(call(), { code: "SWITCH_IN_PROGRESS" });
  // Nor does what was reviewed before it go out.
  for (const call of [() => client.send(payment), () => client.receive(request)])
    await assert.rejects(call(), { code: "INVALID_REVIEW" });
  clock.now = NOW;
  assert.deepEqual(await watch(client, clock, review.id),
    ["starting", "agreeing", "confirming 0", "confirming 1", "confirming 2", "done"]);
  const after = await client.snapshot();
  assert.deepEqual(after.unit, demoDollar);
  assert.equal(after.conversion, null);
  assert.equal(after.assetBalance.totalUnits, review.getsAbout.units);
  assert.equal(after.balance.availableSats, 0);
  // What was arriving in bitcoin still is.
  assert.equal(after.balance.pendingSats, before.balance.pendingSats);
  assert.equal(after.activity.length, before.activity.length + 1);
  assert.equal(after.activity[0].status, "completed");
  assert.equal(after.activity[0].title, "Switched to an asset");
  assert.equal(after.activity[0].timestamp, NOW);
});

test("the preview switches back to bitcoin, and loses the fee and nothing else", async () => {
  const { client, clock } = preview({ unit: null });
  const { availableSats } = (await client.snapshot()).balance;
  const fees = [];
  for (const to of [points.assetId, null]) {
    const review = await client.quoteConversion({ to });
    fees.push(review.feeSats);
    await client.convert(review);
    clock.now += 60000;
  }
  const { unit, balance, assetBalance } = await client.snapshot();
  assert.equal(unit, null);
  assert.equal(assetBalance, undefined);
  // Points are worth some hundred sats each, and none is left over.
  const lostSats = availableSats - balance.availableSats;
  assert.equal(lostSats >= fees[0] + fees[1] && lostSats < fees[0] + fees[1] + 200, true, String(lostSats));
});

test("the preview's reviews follow the rules of the real ones", async () => {
  const { client, clock } = preview({ unit: demoDollar.assetId });
  for (const to of [undefined, "bitcoin", GOLD]) await assert.rejects(client.quoteConversion({ to }), { code: "INVALID_PARAMS" });
  const same = await client.canConvert(demoDollar.assetId);
  assert.equal(same.reason, "SWITCH_NOTHING");
  await assert.rejects(client.quoteConversion({ to: demoDollar.assetId }), { code: "SWITCH_NOTHING", message: assetMessage("SWITCH_NOTHING") });
  const review = await client.quoteConversion({ to: null });
  await assert.rejects(client.convert({ ...review, feeSats: 0 }), { code: "REVIEW_CHANGED" });
  clock.now = review.expiresAt;
  await assert.rejects(client.convert(review), { code: "QUOTE_EXPIRED" });
  await assert.rejects(client.getConversion(review.id), { code: "NOT_FOUND" });
  const bitcoinOnly = preview({}).client;
  for (const call of [
    () => bitcoinOnly.canConvert(null), () => bitcoinOnly.quoteConversion({ to: null }), () => bitcoinOnly.getConversion(SWITCH),
  ]) await assert.rejects(call(), { code: "ASSETS_UNAVAILABLE" });
});

test("the preview can end a switch in each of the other ways", async () => {
  for (const [switchEnds, steps] of [
    ["returned", ["starting", "agreeing", "cancelling", "returned"]],
    ["closed", ["starting", "agreeing", "confirming 0", "confirming 1", "confirming 2", "closed"]],
    ["stuck", ["starting", "agreeing", "confirming 0", "confirming 1", "confirming 2", "stuck"]],
    ["uncertain", ["uncertain"]],
  ]) {
    const { client, clock } = preview({ unit: demoDollar.assetId, switchEnds });
    const before = await client.snapshot();
    const { id } = await client.convert(await client.quoteConversion({ to: null }));
    assert.deepEqual(await watch(client, clock, id), steps);
    const after = await client.snapshot();
    assert.deepEqual(after.unit, demoDollar);
    assert.deepEqual(after.assetBalance, before.assetBalance);
    assert.equal(after.conversion?.phase, ["stuck", "uncertain"].includes(switchEnds) ? switchEnds : undefined);
    assert.equal((await client.getConversion(id)).phase, switchEnds);
  }
  assert.throws(() => new DemoWalletClient({ unit: null, switchEnds: "never" }), { code: "INVALID_PARAMS" });
});

test("the preview's switch leaves the default preview alone", async () => {
  assert.equal("conversion" in await new DemoWalletClient().snapshot(), false);
  assert.equal((await new DemoWalletClient({ unit: null }).snapshot()).conversion, null);
});
