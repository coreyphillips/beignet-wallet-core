import assert from "node:assert/strict";
import test from "node:test";
import { DEMO_ASSETS, DemoWalletClient, assetMessage, buildBip21, parsePayment } from "../src/index.js";
import { encodeFundingEnvelope } from "../src/funding-envelope.js";
import { bech32Encode } from "../src/payment-uri.js";
import { planInvoice } from "../src/lfbw.js";
import { NOW, PRIMARY, assetChannel, assetWallet, both, plainChannel, state, without } from "./asset-fixture.js";
import { ADDRESS, AssetModule, payingWallet } from "./asset-module.js";

// A wallet that can hold assets lives on one channel with its primary. It pays
// invoices and is paid by them, and never does what opens, buys or resizes an
// ordinary channel, whatever it holds.
const RECORD = "/api/wallets/wallet-1";
const ONLY_INVOICES = {
  name: "WalletError", code: "PAYMENT_UNSUPPORTED", message: "This wallet pays Lightning invoices only. Ask for an invoice instead.",
};
/** What a link says whose invoice does not read, or asks for a part of a sat, beside an address. */
const NOT_IN_A_LINK = {
  ...ONLY_INVOICES, message: "This wallet pays Lightning invoices only. If this link has one in it, paste that by itself, or ask for a new one.",
};
const OFFER = "lno1pqps7sjqpgtyzm3qv4uxzmtsd3jjqer9wd3hy6tsw35k7msjzfpy7nz5yqcnygrfdej82um5wf5k2uckyypwa3eyt44h6txtxquqh7lz5djge4afgfjn7k4rgrkuag0jsd5xvxg";
const LNURL = "lnurl1dp68gurn8ghj7um9wfmxjcm99e3k7mf0v9cxj0m385ekvcenxc6r2c35xvukxefcv5mkvv34x5ekzd3ev56nyd3hxqurzepexejxxepnxscrvwfnv9nxzcn9xq6xyefhvgcxxcmyxymnserxfq5fns";
const funding = () => encodeFundingEnvelope({ nodeId: PRIMARY, expiresAt: Date.now() + 600000, amountSats: 10000 });
/** What only a wallet with ordinary channels can pay. */
const OTHER_WAYS = {
  "an address": ADDRESS,
  "an address in capitals": ADDRESS.toUpperCase(),
  "an address with an amount": `bitcoin:${ADDRESS}?amount=0.0001`,
  "an address with direct funding": `bitcoin:${ADDRESS}?amount=0.0001&bgnq=${funding()}`,
  "an address beside an LNURL": `bitcoin:${ADDRESS}?lightning=${LNURL}`,
  // Such a link is for its address, as an invoice in units nearly always is for a part of a sat.
  "an address beside an invoice for a part of a sat":
    `bitcoin:${ADDRESS}?amount=0.0001&lightning=${new AssetModule().invoice({ msat: 10000500n }).bolt11}`,
  "an offer": OFFER,
  "an offer in a link": `lightning:${OFFER}`,
  "an LNURL": LNURL,
  "a Lightning address": "alex@example.com",
  "a request for an invoice": "lnr1qqgds4gweqxey37gexf5jus4kcrwuq3qqc3xu3s3rg94nj40zfsy866mhu5vxne6tcej5878k2mneuvgjy8s",
  "a silent payment address": `sp1${"q".repeat(113)}`,
};
const STATES = {
  "an asset": () => {},
  bitcoin: ({ module }) => { module.unit = "bitcoin"; },
  "an asset, and is switching": ({ module }) => { module.switching = { id: "e5".repeat(32), phase: "confirming", to: "bitcoin" }; },
  "what its module cannot say": ({ module }) => { module.down = "ASSETS_STARTING"; },
};

both("what is not an invoice is refused before anything is asked, whatever the wallet holds", async (options) => {
  for (const [holds, set] of Object.entries(STATES)) {
    const wallet = payingWallet(options);
    set(wallet);
    const { client, calls } = wallet;
    for (const [kind, request] of Object.entries(OTHER_WAYS)) {
      const refused = request.includes("?lightning=") || request.includes("&lightning=") ? NOT_IN_A_LINK : ONLY_INVOICES;
      for (const input of [{}, { amountSats: 5000 }, { amountUnits: "2500" }, { max: true }, { amountSats: 5000, feeRate: 3 }])
        await assert.rejects(client.prepareSend({ request, ...input }), refused, `${kind}, holding ${holds}`);
      await assert.rejects(client.quoteMax({ request }), refused);
    }
    assert.deepEqual(new Set(calls.map(({ method, path }) => `${method} ${path}`)), new Set([`GET ${RECORD}`]));
  }
});

both("what is damaged, dangerous or for another network says that instead", async (options) => {
  const { client, module, calls } = payingWallet(options);
  for (const [request, code] of [
    ["", "INVALID_REQUEST"], ["hello"], [module.invoice().bolt11.slice(0, -4), "BOLT11_CHECKSUM"], [`${ADDRESS.slice(0, -1)}q`],
    [bech32Encode("lntb1u", new Array(111).fill(0)), "WRONG_NETWORK"], [bech32Encode("tb", [0, ...new Array(32).fill(1)]), "WRONG_NETWORK"],
    ["xpub661MyMwAqRbcFtXgS5sYJABqqG9YLmC4Q1Rdap9gSE8NqtwybGhePY2gZ29ESFjqJoCu1Rupje8YtGqsefD265TMg7usUDFdp6W1EGMcet8", "EXTENDED_KEY"],
  ]) {
    const read = parsePayment(request, { network: "mainnet", now: NOW });
    if (code) assert.equal(read.code ?? "INVALID_REQUEST", code);
    await assert.rejects(client.prepareSend({ request }),
      { code: read.code ?? code, message: read.message ?? "Paste a payment request or Bitcoin address." });
  }
  assert.deepEqual(new Set(calls.map(({ path }) => path)), new Set([RECORD]));
});

// Everything an app can ask of a wallet that could end in a channel, of an
// engine that is willing.
const EVERYTHING_ON = {
  defaultNetwork: "mainnet", supportedNetworks: ["mainnet"], lfbwAvailable: true, offlineReceiveAvailable: true,
  concurrentOfflineReceiveAvailable: true, jitQuoteAvailable: true, drainAvailable: true, channelSendAvailable: true,
};
const WILLING = {
  "/api/config": EVERYTHING_ON,
  "/fees/estimates": { fast: 3, normal: 2, slow: 1, minimum: 1 },
  "/channel/splice-quote": { feeSats: 300, maxAmountSats: 9000 },
  "/channel-send/quote": { kind: "composite", quoteId: "plan-1", amountSats: 10000, feeSats: 400, channels: [{}, {}] },
  "/address/new": { address: ADDRESS },
  "/direct-funding/request": () => ({ request: funding(), expiresAt: Date.now() + 600000 }),
  "/jit/quote": { accepted: true, withinCeilings: true, feeSats: 10, flatFeeSat: 10, feePpm: 0 },
  "/receive/quote": { available: true, quoteId: "offline-1" },
};
async function askForEverything({ client, module }) {
  const attempt = async (call) => {
    try {
      return await call();
    } catch (error) {
      assert.equal(error.name, "WalletError", error.stack);
    }
  };
  const requests = [
    ...Object.values(OTHER_WAYS).map((request) => () => request),
    () => module.invoice().bolt11,
    () => module.invoice({ sats: null }).bolt11,
    // More than the channel can send.
    () => module.invoice({ sats: 900000 }).bolt11,
    () => buildBip21({ address: ADDRESS, amountSats: 10000, lightning: module.invoice().bolt11, funding: funding() }),
    () => buildBip21({ address: ADDRESS, amountSats: 900000, lightning: module.invoice({ sats: 900000 }).bolt11 }),
    // An invoice that is over leaves the address.
    () => buildBip21({ address: ADDRESS, amountSats: 10000, lightning: module.invoice({ expiry: -1 }).bolt11, funding: funding() }),
  ];
  for (const request of requests)
    for (const input of [{}, { amountSats: 5000 }, { amountUnits: "2500" }, { max: true }, { amountSats: 5000, feeRate: 3 }]) {
      const review = await attempt(() => client.prepareSend({ request: request(), ...input }));
      if (review) await attempt(() => client.send(review));
      await attempt(() => client.quoteMax({ request: request() }));
    }
  await attempt(() => client.prepareDrain({ address: ADDRESS }));
  for (const input of [
    {}, { amountSats: 5000 }, { amountSats: 5000000 }, { amountUnits: "1250" }, { amountUnits: "999999999" },
    { amountSats: 5000, mode: "offline" }, { amountUnits: "1250", mode: "offline" }, { amountSats: 5000000, peer: PRIMARY },
  ]) {
    const quote = await attempt(() => client.quoteReceive(input));
    const request = quote && (await attempt(() => client.receive(quote)));
    if (request) await attempt(() => client.getReceiveStatus(request));
  }
  await client.snapshot();
}
/** What changes nothing but the wallet's one channel, or only reads. */
const HARMLESS = new Set([
  "/invoice/decode", "/invoice/create", "/payment/estimate", "/invoice/pay-safe", "/invoice/pay-all/quote", "/invoice/pay-all", "/receive/requests",
  "/x/assets/send/quote", "/x/assets/send", "/x/assets/receive/quote", "/x/assets/receive",
]);
/** What asks for a channel, or for a coin that ends in one. Two of these are asked of the primary with a GET. */
const channelRoutes = (calls) =>
  new Set(calls.filter(({ method, path }) => (method === "GET" ? ["/jit/quote", "/receive/quote"] : [path]).includes(path) && !HARMLESS.has(path))
    .map(({ path }) => path));
const CHANNELS = {
  "with room": [plainChannel],
  "without room": [{ ...plainChannel, remoteBalanceSats: 0 }],
  "without a channel": [],
  "away from its primary": [{ ...plainChannel, htlcUsable: false }],
};

both("nothing an app can ask of it opens, buys or resizes an ordinary channel", async (options) => {
  for (const holds of Object.keys(STATES))
    for (const [how, channels] of Object.entries(holds === "bitcoin" ? CHANNELS : { "": [assetChannel] })) {
      const wallet = payingWallet(options);
      Object.assign(wallet.routes, WILLING, { "/channels": channels });
      if (how === "away from its primary") wallet.routes["/peers"] = [];
      STATES[holds](wallet);
      await askForEverything(wallet);
      assert.deepEqual(channelRoutes(wallet.calls), new Set(), `holding ${holds} ${how}`);
    }
});

both("the same calls of a bitcoin wallet do", async (options) => {
  const asked = new Set();
  for (const channels of Object.values(CHANNELS)) {
    const module = new AssetModule();
    module.unit = "bitcoin";
    const wallet = { ...assetWallet(module.routes, { ...options, assets: undefined, clock: module.clock }), module };
    Object.assign(wallet.routes, WILLING, { "/channels": channels });
    await askForEverything(wallet);
    for (const path of channelRoutes(wallet.calls)) asked.add(path);
    assert.deepEqual(wallet.calls.filter(({ path }) => path.startsWith("/x/")), []);
  }
  assert.deepEqual([...asked].sort(), [
    "/address/new", "/channel-send/execute", "/channel-send/quote", "/channel/splice-out", "/channel/splice-quote", "/direct-funding/request",
    "/direct-funding/send", "/drain/quote", "/jit/invoice", "/jit/quote", "/receive/invoice", "/receive/quote",
  ]);
});

test("a wallet with assets is offered no channel for what its own cannot take", () => {
  const plan = (over) => planInvoice({ wantedSats: 150000, channels: [plainChannel], primaryPubkey: PRIMARY, setup: "ready", ...over });
  for (const [over, ordinary, assets] of [
    [{ wantedSats: 50000 }, { kind: "plain" }, { kind: "plain" }],
    [{}, { kind: "jit" }, { kind: "refuse", code: "INSUFFICIENT_INBOUND" }],
    [{ wantedSats: 0, channels: [{ ...plainChannel, remoteBalanceSats: 0 }] }, { kind: "jit" }, { kind: "refuse", code: "INSUFFICIENT_INBOUND" }],
    [{ channels: [] }, { kind: "jit" }, { kind: "refuse", code: "NO_CHANNEL" }],
    [{ channels: [{ ...plainChannel, state: "CLOSED" }] }, { kind: "jit" }, { kind: "refuse", code: "NO_CHANNEL" }],
    [{ primaryConnected: false }, ...Array(2).fill({ kind: "refuse", code: "PRIMARY_DOWN", reason: "not-connected" })],
    [{ setup: "pending" }, ...Array(2).fill({ kind: "refuse", code: "NOT_READY" })],
  ]) {
    assert.deepEqual(plan(over), ordinary);
    assert.deepEqual(plan({ ...over, assets: true }), assets, JSON.stringify(over));
  }
});

both("a request its one channel has no room for says so", async (options) => {
  for (const [channels, code, message] of [
    [CHANNELS["without room"], "INSUFFICIENT_INBOUND", "This wallet cannot receive that much right now."],
    [[], "NO_CHANNEL", "This wallet has no channel yet."],
  ]) {
    const { client, module, routes } = payingWallet(options);
    module.unit = "bitcoin";
    routes["/channels"] = channels;
    for (const amountSats of [undefined, 5000]) await assert.rejects(client.quoteReceive({ amountSats }), { code, message });
  }
  const { client, module } = payingWallet(options);
  module.unit = "bitcoin";
  await assert.rejects(client.quoteReceive({ amountSats: 100001 }), { code: "INSUFFICIENT_INBOUND" });
  await assert.rejects(client.quoteReceive({ amountSats: 5000, mode: "offline" }),
    { code: "RECEIVE_UNAVAILABLE", message: "This wallet does not support offline receiving." });
  assert.equal((await client.quoteReceive({ amountSats: 100000 })).amountSats, 100000);
});

both("a request in bitcoin carries the invoice alone, for no address can fill its channel", async (options) => {
  const { client, module, asked } = payingWallet(options);
  module.unit = "bitcoin";
  const request = await client.receive(await client.quoteReceive({ amountSats: 5000, description: "Lunch" }));
  const { uri, bolt11, bitcoinTracking, warnings, unit } = request;
  assert.deepEqual([uri, "address" in request, bitcoinTracking, warnings, unit], [bolt11, false, "lightning-only", [], undefined]);
  assert.equal(asked("/receive/requests").at(-1).body.request.uri, bolt11);
  const { activity } = await client.snapshot();
  assert.deepEqual(activity.map((row) => [row.kind, row.amountSats, row.receiveRequest.uri, row.asset]), [["request", 5000, bolt11, undefined]]);
  assert.equal((await client.getReceiveStatus(request)).phase, "waiting");
});

both("coins on chain are not promised to its channel", async (options) => {
  const { client, module, routes } = payingWallet(options);
  module.unit = "bitcoin";
  Object.assign(routes, { "/balance": { onchain: 500000, lightning: 200000 }, "/utxos": [{ height: 800000, valueSats: 500000 }] });
  await assert.rejects(client.prepareSend({ request: module.invoice({ sats: 300000 }).bolt11 }), ({ message }) => {
    assert.doesNotMatch(message, /arriving|moving|block/);
    return true;
  });
});

const onChain = (sats) => `${sats} sats are on chain, not in your channel. You cannot pay with them.`;
both("coins on chain are said to be there, and not to be on their way", async (options) => {
  for (const [sats, height, shown] of [[24000, 800000, "24,000"], [80000, 800000, "80,000"], [80000, 0, "80,000"]]) {
    for (const unit of [null, "bitcoin"]) {
      const { client, module, routes } = payingWallet(options);
      module.unit = unit ?? module.unit;
      Object.assign(routes, { "/balance": { onchain: sats, lightning: 0, assetChannelSats: 0 }, "/utxos": [{ height, valueSats: sats }] });
      assert.deepEqual((await client.snapshot()).notes, [onChain(shown)]);
    }
  }
});

both("before a wallet has its channel, its coins are only said to be on chain", async (options) => {
  for (const channels of [[], [{ ...assetChannel, state: "CLOSED" }], [{ ...plainChannel, state: "FORCE_CLOSED" }]]) {
    const { client, routes } = payingWallet(options);
    Object.assign(routes, {
      "/channels": channels, "/balance": { onchain: 100000, lightning: 0 }, "/utxos": [{ height: 0, valueSats: 100000 }],
      "/x/assets/state": state({ unit: null, channel: null, assetBalance: null }),
    });
    assert.deepEqual((await client.snapshot()).notes, ["100,000 sats are on chain."]);
  }
});

test("the preview says the same of them", async () => {
  for (const unit of [DEMO_ASSETS[0].assetId, null]) {
    const { balance, notes } = await new DemoWalletClient({ unit }).snapshot();
    assert.deepEqual(notes, balance.pendingSats ? [onChain("50,000")] : []);
  }
});

// Emptying the wallet.

const SWITCH_FIRST = { name: "WalletError", code: "DRAIN_UNAVAILABLE", message: "Switch this wallet to bitcoin first." };
const ON_THE_UMBREL = { name: "WalletError", code: "DRAIN_UNAVAILABLE", message: "The money in this wallet is taken out on your Umbrel's own page." };

both("a wallet with assets is not emptied to an address from an app", async (options) => {
  const wallet = payingWallet(options);
  const { client, module, routes, calls } = wallet;
  routes["/api/config"] = EVERYTHING_ON;
  await assert.rejects(client.prepareDrain({ address: ADDRESS }), SWITCH_FIRST);
  await assert.rejects(client.prepareDrain({ address: ADDRESS, forceCloseChannelId: "11".repeat(32) }), SWITCH_FIRST);
  module.unit = "bitcoin";
  await assert.rejects(client.prepareDrain({ address: ADDRESS }), ON_THE_UMBREL);
  module.down = "ASSETS_STARTING";
  await assert.rejects(client.prepareDrain({ address: ADDRESS }), { code: "ASSETS_STARTING", message: assetMessage("ASSETS_STARTING") });
  assert.deepEqual(calls.filter(({ path }) => path.startsWith("/drain")), []);
  for (const [unit, refused] of [[DEMO_ASSETS[0].assetId, SWITCH_FIRST], [null, ON_THE_UMBREL]])
    await assert.rejects(new DemoWalletClient({ unit }).prepareDrain({ address: ADDRESS }), refused);
});

// A bitcoin wallet.

both("a bitcoin wallet asks for what it always did", async (options) => {
  const module = new AssetModule();
  module.unit = "bitcoin";
  const { client, calls } = assetWallet(
    { ...module.routes, ...without(WILLING, "/api/config") }, { ...options, assets: undefined, clock: module.clock },
  );
  // A host has other clients, one of which may have paid the invoice.
  const paidBefore = options.transport === "host" ? ["GET /payment"] : [];
  const asks = async (call, expected) => {
    calls.length = 0;
    const answer = await call();
    assert.deepEqual(calls.map(({ method, path }) => `${method} ${path}`), expected);
    return answer;
  };
  const review = await asks(() => client.prepareSend({ request: module.invoice().bolt11 }), [
    `GET ${RECORD}`, "POST /invoice/decode", "GET /liquidity", "GET /peers", ...paidBefore, "POST /payment/estimate",
  ]);
  assert.deepEqual(Object.keys(review), [
    "id", "destination", "description", "amountSats", "feeSats", "feeLabel", "estimatedFeeSats", "totalSats", "route", "expiresAt", "warnings",
  ]);
  await asks(() => client.send(review), [...paidBefore, "POST /invoice/pay-safe"]);
  const quote = await asks(() => client.quoteReceive({ amountSats: 5000 }), [`GET ${RECORD}`, "GET /channels", "GET /peers"]);
  const request = await asks(() => client.receive(quote), [
    "POST /address/new", "POST /invoice/create", "POST /invoice/decode", "POST /direct-funding/request", "POST /receive/requests",
  ]);
  assert.equal(request.address, ADDRESS);
  await asks(() => client.snapshot(), [
    `GET ${RECORD}`, "GET /info", "GET /balance", "GET /liquidity", "GET /channels", "GET /utxos", "GET /peers", "GET /payments", "GET /invoices",
    "GET /transactions", `GET ${RECORD}/activity`, "GET /receive/requests", "GET /receive/offline", "GET /direct-funding/received", "GET /api/config",
    "GET /receive/onchain",
  ]);
});
