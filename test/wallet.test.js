import test from "node:test";
import assert from "node:assert/strict";
import {
  WalletClient,
  EmbeddedWalletClient,
  DemoWalletClient,
  DEFAULT_PRIMARY_URI,
  LIGHTNING_FEE_HEADROOM_SATS,
  MAX_FEE_RATE,
  parseSats,
  parsePayment,
  btcStringToSats,
  normalizeConnection,
  mergeActivity,
} from "../src/index.js";
import { bech32Encode, convertBits } from "../src/payment-uri.js";
import {
  arrivingFundsNote,
  inboundSats,
  lfbwStatus,
  planInvoice,
  receivableSats,
  CHANNELIZE_FLOOR_SATS,
} from "../src/lfbw.js";
import {
  base64urlDecode,
  base64urlEncode,
  decodeFundingEnvelope,
  encodeFundingEnvelope,
} from "../src/funding-envelope.js";

const NOW = 1788600000000;
const PK = DEFAULT_PRIMARY_URI.split("@")[0];
const ADDRESS = bech32Encode("bc", [
  0,
  ...convertBits(new Array(20).fill(7), 8, 5, true),
]);
const INVOICE = bech32Encode("lnbc100u", new Array(111).fill(0)); // 10,000 sats, fixture daemon validates signature.
const HASH = "ab".repeat(32);
const record = {
  id: "wallet-1",
  name: "My wallet",
  network: "mainnet",
  status: "running",
  lfbw: {
    enabled: true,
    primaryUri: DEFAULT_PRIMARY_URI,
    primaryPubkey: PK,
    setup: "ready",
  },
};
const channel = {
  channelId: "channel-1",
  peerPubkey: PK,
  htlcUsable: true,
  state: "NORMAL",
  localBalanceSats: 200000,
  remoteBalanceSats: 100000,
};
const result = (body, status = 200) => ({
  ok: status < 400,
  status,
  json: async () => body,
});
function fixture(overrides = {}, options = {}) {
  let now = NOW;
  const calls = [];
  const storedRequests = [];
  const defaults = {
    "/api/wallets": [record],
    "/api/wallets/wallet-1": record,
    "/api/wallets/wallet-1/activity": [],
    "/api/wallets/wallet-1/start": record,
    "/wallet/refresh": { refreshed: true },
    "/api/config": {
      defaultNetwork: "mainnet",
      defaultElectrum: null,
      supportedNetworks: ["mainnet", "regtest"],
      lfbwAvailable: true,
    },
    "/info": { pendingCloseBalanceSats: 0, erroredBalanceSats: 0 },
    "/balance": { onchain: 2000, lightning: 200000, splicingSats: 500 },
    "/liquidity": { sendableSats: 190000 },
    "/channels": [channel],
    "/utxos": [{ height: 0, valueSats: 2000 }],
    "/peers": [{ pubkey: PK, state: "connected" }],
    "/payments": [],
    "/payment": { response: result({ ok: false, error: { code: "NOT_FOUND", message: "Payment not found" } }, 404) },
    "/invoices": [],
    "/transactions": [],
    "GET /receive/requests": () => ({ requests: storedRequests }),
    "POST /receive/requests": ({ request }) => {
      const saved = { ...request, createdAt: NOW };
      storedRequests.push(saved);
      return { request: saved };
    },
    "/receive/onchain": {
      address: ADDRESS,
      receivedSats: 0,
      confirmedSats: 0,
      transactions: [],
    },
    "/invoice/decode": (_body, _query, seen) => ({
      paymentHash: HASH,
      amountSats: 10000,
      description: "Coffee",
      timestamp: seen.some((c) =>
        ["/invoice/create", "/jit/invoice"].includes(c.path),
      )
        ? NOW / 1000
        : NOW / 1000 - 60,
      expiry: seen.some((c) =>
        ["/invoice/create", "/jit/invoice"].includes(c.path),
      )
        ? 600
        : 3600,
    }),
    "/payment/estimate": { estimatedFeeSats: 7, warning: "Route estimate" },
    "/fees/estimates": { normal: 2 },
    "/channel/splice-quote": { feeSats: 225, maxAmountSats: 180000 },
    "/invoice/pay-safe": {
      status: "COMPLETED",
      paymentHash: HASH,
      amountSats: 10000,
      feeSats: 5,
      preimage: "secret-never-exposed",
    },
    "/channel/splice-out": { txid: "cd".repeat(32), ok: true },
    "/address/new": { address: ADDRESS },
    "/invoice/create": {
      bolt11: INVOICE,
      paymentHash: HASH,
      amountSats: 10000,
      createdAt: NOW,
      expiry: 600,
    },
    "/jit/invoice": {
      bolt11: INVOICE,
      paymentHash: HASH,
      amountSats: 10000,
      createdAt: NOW,
      expiry: 600,
      flatFeeSat: 10,
      feePpm: 101,
    },
    "/direct-funding/request": {
      request: encodeFundingEnvelope({
        nodeId: PK,
        expiresAt: NOW + 600000,
        amountSats: 10000,
      }),
      expiresAt: NOW + 600000,
    },
    "/mnemonic": { mnemonic: new Array(12).fill("fixture-word").join(" ") },
  };
  const client = new WalletClient(
    { url: "http://127.0.0.1:8787", token: "test-token", walletId: record.id },
    {
      now: () => now,
      ...(options.store ? { store: options.store } : {}),
      fetch: async (url, options) => {
        const path = new URL(url).pathname.replace(
          /^\/wallets\/[^/]+\/api/,
          "",
        );
        const query = new URL(url).search;
        const body = options.body ? JSON.parse(options.body) : undefined;
        calls.push({ path, query, ...options, body });
        const handler =
          overrides[`${options.method} ${path}`] ??
          overrides[path] ??
          defaults[`${options.method} ${path}`] ??
          defaults[path];
        if (handler === undefined)
          throw new Error("Unhandled fixture route: " + path);
        const value =
          typeof handler === "function"
            ? await handler(body, query, calls)
            : handler;
        if (value instanceof Error) throw value;
        return value?.response
          ? value.response
          : result({ ok: true, result: value });
      },
    },
  );
  return {
    client,
    calls,
    storedRequests,
    setNow: (value) => {
      now = value;
    },
  };
}

function embeddedFixture(overrides = {}, options = {}) {
  const backing = fixture(overrides);
  const client = new EmbeddedWalletClient({
    walletId: record.id,
    ...(options.store ? { store: options.store } : {}),
    runtime: {
      async request(command) {
        const response = await backing.client._fetch(
          "http://fixture" + command.path,
          {
            method: command.method,
            ...(command.body === undefined
              ? {}
              : { body: JSON.stringify(command.body) }),
          },
        );
        const envelope = await response.json();
        if (!envelope.ok)
          throw Object.assign(
            new Error(envelope.error.message),
            envelope.error,
            { status: response.status },
          );
        return envelope.result;
      },
    },
  });
  client._now = backing.client._now;
  return { client, calls: backing.calls, setNow: backing.setNow };
}

test("whole-satoshi parsing never rounds or accepts exponent notation", () => {
  assert.equal(parseSats("2100000000000000"), 2100000000000000);
  for (const value of [
    "",
    "1.1",
    "1e4",
    "0x10",
    "-1",
    "1,000",
    NaN,
    Infinity,
    null,
    2100000000000001,
  ])
    assert.throws(() => parseSats(value));
  assert.deepEqual(btcStringToSats("4.35"), { ok: true, sats: 435000000 });
  assert.equal(btcStringToSats("0.000000001").ok, false);
});

test("routing rejects wrong networks, bidi controls, duplicate conflicting amounts and fractional-sat invoices", () => {
  assert.equal(parsePayment(ADDRESS, { network: "regtest" }).kind, "invalid");
  assert.equal(parsePayment("\u202e" + ADDRESS).kind, "invalid");
  assert.equal(
    parsePayment(`bitcoin:${ADDRESS}?amount=0.0001&amount=0.0002`).kind,
    "invalid",
  );
  const fractional = bech32Encode("lnbc10p", new Array(111).fill(0));
  assert.equal(parsePayment(fractional).code, "FRACTIONAL_SAT_INVOICE");
});

test("a bitcoin: request's field names are read in any case, as BIP 321 writes them", () => {
  const CAPITALS = INVOICE.toUpperCase();
  // Lightning alone, the shape a till presents, however much of it is capitals.
  for (const request of [
    `bitcoin:?LIGHTNING=${CAPITALS}`,
    `BITCOIN:?LIGHTNING=${CAPITALS}`,
    `bitcoin:?Lightning=${INVOICE}`,
  ]) {
    const parsed = parsePayment(request);
    assert.equal(parsed.kind, "bolt11", request);
    assert.equal(parsed.invoice, INVOICE, request);
    assert.equal(parsed.amountSats, 10000, request);
  }
  // A whole unified request in capitals, as a dense QR writes it.
  const unified = parsePayment(
    `BITCOIN:${ADDRESS.toUpperCase()}?AMOUNT=0.0001&LIGHTNING=${CAPITALS}`,
  );
  assert.equal(unified.kind, "onchain");
  assert.equal(unified.address, ADDRESS);
  assert.equal(unified.amountSats, 10000);
  assert.equal(unified.lightning.invoice, INVOICE);
  // The words a payee wrote keep the case they were written in.
  const worded = parsePayment(
    `bitcoin:${ADDRESS}?AMOUNT=0.0001&LABEL=Cafe&MESSAGE=Two%20flat%20whites`,
  );
  assert.equal(worded.amountSats, 10000);
  assert.equal(worded.label, "Cafe");
  assert.equal(worded.message, "Two flat whites");
  // One field under two spellings is one field written twice: two amounts
  // that differ are refused, and two that agree are one amount.
  assert.equal(
    parsePayment(`bitcoin:${ADDRESS}?amount=0.0001&AMOUNT=0.0002`).code,
    "DUPLICATE_AMOUNT",
  );
  const twice = parsePayment(`bitcoin:${ADDRESS}?amount=0.0001&AMOUNT=0.0001`);
  assert.equal(twice.amountSats, 10000);
  assert.ok(twice.warnings.some((warning) => warning.code === "DUPLICATE_PARAM"));
  // An amount in capitals is still held against the invoice beside it.
  assert.equal(
    parsePayment(
      `BITCOIN:${ADDRESS.toUpperCase()}?AMOUNT=0.0002&LIGHTNING=${CAPITALS}`,
    ).code,
    "AMOUNT_CONFLICT",
  );
  assert.equal(parsePayment(`bitcoin:${ADDRESS}?AMOUNT`).code, "AMOUNT_EMPTY");
  // A field a payer must understand is refused in any case, as before.
  assert.equal(
    parsePayment(`bitcoin:${ADDRESS}?REQ-FOO=1`).code,
    "UNSUPPORTED_REQ_PARAM",
  );
});

test("a funding envelope that was put into capitals with its request is not read", () => {
  // Base64url keeps a capital and a small letter apart, and an envelope has
  // no check of its own, so this one still decodes after the folding: to
  // another amount, another expiry and no chain.
  const envelope = encodeFundingEnvelope({
    nodeId: PK,
    expiresAt: NOW + 600000,
    amountSats: 10000,
    requestId: "40" + "11".repeat(15),
  });
  const garbled = decodeFundingEnvelope(envelope.toUpperCase());
  assert.ok(garbled, "the folded envelope still decodes");
  assert.notEqual(garbled.amountSats, 10000);
  assert.equal(garbled.network, null);
  // A moment at which the garbled expiry has not passed.
  const now = garbled.expiresAt - 1;

  const written = `bitcoin:${ADDRESS}?bgnq=${envelope}`;
  const read = parsePayment(written, { network: "mainnet", now: NOW });
  assert.equal(read.amountSats, 10000);
  assert.equal(read.funding.amountSats, 10000);

  // The whole request in capitals, as a dense QR or a tag writes it. The
  // address is paid as an ordinary transaction, for no amount the envelope
  // seems to name.
  for (const opts of [{ now }, { network: "mainnet", now }]) {
    const capitals = parsePayment(written.toUpperCase(), opts);
    assert.equal(capitals.kind, "onchain");
    assert.equal(capitals.address, ADDRESS);
    assert.equal(capitals.funding, null);
    assert.equal(capitals.amountSats, null);
    assert.ok(capitals.warnings.some((warning) => warning.code === "FUNDING_UNREADABLE"));
  }
  // Beside an amount, the amount stands, and is not said to conflict.
  const priced = parsePayment(
    `BITCOIN:${ADDRESS.toUpperCase()}?AMOUNT=0.0001&BGNQ=${envelope.toUpperCase()}`,
    { network: "mainnet", now },
  );
  assert.equal(priced.kind, "onchain");
  assert.equal(priced.amountSats, 10000);
  assert.equal(priced.funding, null);
  // The name alone in capitals is the same sign: the receiver never wrote it.
  const renamed = parsePayment(`bitcoin:${ADDRESS}?BGNQ=${envelope}`, { network: "mainnet", now: NOW });
  assert.equal(renamed.funding, null);
  assert.equal(renamed.amountSats, null);
  assert.ok(renamed.warnings.some((warning) => warning.code === "FUNDING_UNREADABLE"));
  // Written twice, the first spelling is the one read, as for any field.
  const twice = parsePayment(`bitcoin:${ADDRESS}?bgnq=${envelope}&BGNQ=${envelope.toUpperCase()}`, {
    network: "mainnet",
    now: NOW,
  });
  assert.equal(twice.funding.amountSats, 10000);

  // The same damage under the name as written: the envelope names no chain
  // this wallet can be on, so it is not for this one.
  const unnamed = parsePayment(`bitcoin:${ADDRESS}?bgnq=${envelope.toUpperCase()}`, { network: "mainnet", now });
  assert.equal(unnamed.kind, "onchain");
  assert.equal(unnamed.funding, null);
  assert.equal(unnamed.amountSats, null);
  assert.ok(unnamed.warnings.some((warning) => warning.code === "FUNDING_WRONG_CHAIN"));
});

test("connection credentials never ride URL and nonlocal cleartext is refused", () => {
  for (const url of [
    "http://192.168.1.2:8787",
    "https://a:secret@example.test",
    "https://example.test?token=secret",
    "https://example.test/api",
    "ftp://localhost",
  ])
    assert.throws(() => normalizeConnection({ url, token: "secret" }));
  assert.equal(
    normalizeConnection({ url: "http://10.0.2.2:8787", token: "secret" }).url,
    "http://10.0.2.2:8787",
  );
  assert.throws(() =>
    normalizeConnection({ url: "https://example.test", token: "abc\nxyz" }),
  );
});

test("snapshot merges paid invoices once and does not leak preimages or metadata secrets", async () => {
  const { client } = fixture({
    "/payments": [
      {
        paymentHash: HASH,
        direction: "INCOMING",
        status: "COMPLETED",
        amountSats: 10000,
        preimage: "TOP-SECRET",
        metadata: { secret: "TOP-SECRET" },
        createdAt: NOW,
      },
    ],
    "/invoices": [
      {
        paymentHash: HASH,
        status: "PAID",
        amountSats: 10000,
        description: "Lunch",
        paymentSecret: "TOP-SECRET",
        createdAt: NOW,
      },
    ],
  });
  const snapshot = await client.snapshot();
  assert.equal(snapshot.activity.length, 1);
  assert.equal(snapshot.activity[0].description, "Lunch");
  assert.equal(snapshot.balance.totalSats, 202500);
  assert.equal(snapshot.balance.pendingSats, 2500);
  assert.ok(!JSON.stringify(snapshot).includes("TOP-SECRET"));
});

test("embedded receive recognizes settlement when snapshot reads straddle a paid invoice", async () => {
  const { client } = embeddedFixture({
    "/payments": [
      {
        paymentHash: HASH,
        direction: "INCOMING",
        status: "PENDING",
        amountSats: 9988,
        feeSats: 12,
        createdAt: NOW,
      },
    ],
    "/invoices": [
      {
        paymentHash: HASH,
        status: "PAID",
        amountSats: 10000,
        description: "Lunch",
        createdAt: NOW / 1000,
        expiry: 600,
      },
    ],
  });
  const request = await client.receive(
    await client.quoteReceive({ amountSats: 10000, description: "Lunch" }),
  );
  const snapshot = await client.snapshot();
  const received = snapshot.activity.find(
    (item) =>
      item.paymentHash === request.paymentHash &&
      item.kind === "received" &&
      item.status === "completed",
  );
  assert.ok(received, "the receive screen can match the paid request");
  assert.equal(snapshot.activity.length, 1);
  assert.equal(received.amountSats, 9988);
  assert.equal(received.feeSats, 12);
  assert.equal(received.feeKnown, true);
  assert.equal(received.description, "Lunch");
});

test("invoice merging distinguishes unfulfilled requests without downgrading receipts or promoting outgoing payments", () => {
  for (const [direction, paymentStatus, invoiceStatus, expected, kind] of [
    ["INCOMING", "PENDING", "PENDING", "pending", "request"],
    ["INCOMING", "PENDING", "EXPIRED", "expired", "request"],
    ["INCOMING", "PENDING", "FAILED", "failed", "request"],
    ["INCOMING", "PENDING", "CANCELLED", "failed", "request"],
    ["INCOMING", "FAILED", "PENDING", "pending", "request"],
    ["INCOMING", "COMPLETED", "PENDING", "completed", "received"],
    ["INCOMING", "COMPLETED", "EXPIRED", "completed", "received"],
    ["OUTGOING", "PENDING", "PAID", "pending", "sent"],
    ["OUTGOING", "COMPLETED", "EXPIRED", "completed", "sent"],
  ]) {
    const rows = mergeActivity(
      {
        payments: [
          {
            paymentHash: HASH,
            direction,
            status: paymentStatus,
            amountSats: 10000,
            createdAt: NOW,
          },
        ],
        invoices: [
          {
            paymentHash: HASH,
            status: invoiceStatus,
            amountSats: 10000,
            createdAt: NOW / 1000,
            expiry: 600,
          },
        ],
      },
      NOW,
    );
    assert.equal(rows.length, 1);
    assert.equal(rows[0].status, expected);
    assert.equal(rows[0].kind, kind);
    if (kind === "request") assert.equal(rows[0].title, "Payment request");
  }
});

test("embedded unpaid invoice stays a request with its issued amount and expires without claiming receipt", async () => {
  const { client, setNow } = embeddedFixture({
    "/payments": [
      {
        paymentHash: HASH,
        direction: "INCOMING",
        status: "PENDING",
        amountSats: 9988,
        feeSats: 12,
        createdAt: NOW,
      },
    ],
    "/invoices": [
      {
        paymentHash: HASH,
        status: "PENDING",
        amountSats: 10000,
        description: "Lunch",
        createdAt: NOW / 1000,
        expiry: 600,
      },
    ],
  });
  const request = await client.receive(
    await client.quoteReceive({ amountSats: 10000, description: "Lunch" }),
  );
  for (const [time, status] of [
    [NOW, "pending"],
    [NOW + 600000, "expired"],
  ]) {
    setNow(time);
    const snapshot = await client.snapshot();
    assert.equal(snapshot.activity.length, 1);
    const activity = snapshot.activity[0];
    assert.equal(activity.paymentHash, request.paymentHash);
    assert.equal(activity.kind, "request");
    assert.equal(activity.title, "Payment request");
    assert.equal(activity.status, status);
    assert.equal(activity.amountSats, 10000);
    assert.equal(activity.feeKnown, false);
    assert.equal(activity.description, "Lunch");
  }
});

test("a pending incoming payment without an issued invoice remains an incoming payment", () => {
  const rows = mergeActivity({
    payments: [
      {
        paymentHash: HASH,
        direction: "INCOMING",
        status: "PENDING",
        amountSats: 10000,
        createdAt: NOW,
      },
    ],
  });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].kind, "received");
  assert.equal(rows[0].status, "pending");
  assert.equal(rows[0].amountSats, 10000);
});

test("missing reads do not silently become zero balances or empty history", async () => {
  const { client } = fixture({ "/payments": new Error("disconnected") });
  await assert.rejects(client.snapshot(), { code: "NETWORK_ERROR" });
});

test("primary setup errors survive public records and snapshots as safe actionable diagnostics", async () => {
  const cases = [
    [
      "Failed to connect to 02abc@mint.local:9103: Primary node refused connection at mint.local:9103. Check that it is running and listening on this port.",
      "The primary node refused the connection.",
    ],
    [
      "Failed to connect to 02abc@mint.local:9103: Primary node hostname could not be resolved: mint.local. Check the address and local network.",
      "The primary node's address could not be resolved.",
    ],
    [
      "Failed to connect to 02abc@mint.local:9103: Primary node connection timed out at mint.local:9103. Check the address, port, and network.",
      "The primary node connection timed out.",
    ],
    [
      "Electrum server TLS certificate could not be verified at server.example:9999. Check the server and certificate.",
      "The Bitcoin server's secure connection could not be verified.",
    ],
    [
      "Failed to connect to 02abc@mint.local:9103: Primary node is unreachable at mint.local:9103. Check the network connection.",
      "The primary node is unreachable.",
    ],
    [
      "Failed to connect to 02abc@mint.local:9103: Primary node connection is unavailable at mint.local:9103. Check the address, port, and network.",
      "Primary setup could not complete.",
    ],
    [
      "Bitcoin network mismatch: wrong genesis",
      "The Bitcoin server is on a different network.",
    ],
    [
      "SOCKS proxy connection failed",
      "The private network connection is unavailable.",
    ],
    [
      "Authentication failed: token=TOP-SECRET",
      "The connection could not be authenticated.",
    ],
    [
      "Peer did not negotiate option_zeroconf",
      "The primary node does not support a required wallet feature.",
    ],
  ];
  for (const [setupError, expected] of cases) {
    const failed = {
      ...record,
      lfbw: { ...record.lfbw, setup: "failed", setupError },
    };
    const { client } = fixture({
      "/api/wallets": [failed],
      "/api/wallets/wallet-1": failed,
    });
    const listed = (await client.listWallets())[0];
    const snapshot = await client.snapshot();
    assert.ok(listed.lfbw.setupError.startsWith(expected));
    assert.equal(snapshot.primary.setupError, listed.lfbw.setupError);
    assert.equal(snapshot.wallet.lfbw.setupError, listed.lfbw.setupError);
    assert.ok(!JSON.stringify(snapshot).includes("TOP-SECRET"));
  }
});

test("setup diagnostics never reflect arbitrary payloads and remain available when daemon reads fail", async () => {
  const setupError =
    "Unexpected result: mnemonic=TOP-SECRET password=TOP-SECRET https://user:TOP-SECRET@relay.example/?token=TOP-SECRET\n at private/file.ts:12";
  const failed = {
    ...record,
    lfbw: { ...record.lfbw, setup: "failed", setupError },
  };
  const { client } = fixture({
    "/api/wallets": [failed],
    "/api/wallets/wallet-1": failed,
    "/balance": new Error("daemon stopped"),
  });
  const listed = await client.listWallets();
  assert.match(listed[0].lfbw.setupError, /Check.*retry setup/);
  assert.ok(!JSON.stringify(listed).includes("TOP-SECRET"));
  assert.ok(!JSON.stringify(listed).includes("private/file"));
  await assert.rejects(client.snapshot(), { code: "NETWORK_ERROR" });
  for (const absent of [
    undefined,
    null,
    "",
    "   ",
    { message: "TOP-SECRET" },
  ]) {
    const withoutError = {
      ...record,
      lfbw: { ...record.lfbw, setupError: absent },
    };
    const next = fixture({ "/api/wallets/wallet-1": withoutError }).client;
    const snapshot = await next.snapshot();
    assert.equal(Object.hasOwn(snapshot.primary, "setupError"), false);
    assert.equal(Object.hasOwn(snapshot.wallet.lfbw, "setupError"), false);
  }
});

test("prepare/send picks BIP21 Lightning, caps fee, is single use and no signature secrets escape", async () => {
  const { client, calls } = fixture();
  const review = await client.prepareSend({
    request: `bitcoin:${ADDRESS}?amount=0.0001&lightning=${INVOICE}`,
  });
  assert.equal(review.route, "lightning");
  assert.equal(review.amountSats, 10000);
  // The fixture estimates 7 sats; the review and the cap allow 10 more.
  assert.equal(review.estimatedFeeSats, 7);
  assert.equal(review.feeSats, 17);
  assert.equal(review.totalSats, 10017);
  assert.equal(calls.filter((c) => c.path === "/invoice/pay-safe").length, 0);
  const sent = await client.send(review);
  assert.equal(sent.status, "completed");
  assert.equal(sent.feeSats, 5);
  assert.ok(!JSON.stringify(sent).includes("secret-never-exposed"));
  const payment = calls.find((c) => c.path === "/invoice/pay-safe");
  assert.deepEqual(payment.body, { bolt11: INVOICE, maxFeeSats: 17 });
  assert.equal(payment.headers.Authorization, "Bearer test-token");
  assert.equal(payment.redirect, "error");
  await assert.rejects(client.send(review), { code: "INVALID_REVIEW" });
  await assert.rejects(client.prepareSend({ request: INVOICE }), {
    code: "ALREADY_SUBMITTED",
  });
});

test("a Lightning request written all in capitals is reviewed and paid as the invoice it carries", async () => {
  const { client, calls } = fixture();
  const review = await client.prepareSend({
    request: `BITCOIN:?LIGHTNING=${INVOICE.toUpperCase()}`,
  });
  assert.equal(review.route, "lightning");
  assert.equal(review.amountSats, 10000);
  const sent = await client.send(review);
  assert.equal(sent.status, "completed");
  const payment = calls.find((c) => c.path === "/invoice/pay-safe");
  assert.equal(payment.body.bolt11, INVOICE);
  // The same invoice, bare, is the request already paid.
  await assert.rejects(client.prepareSend({ request: INVOICE }), {
    code: "ALREADY_SUBMITTED",
  });
});

test("amount conflicts and expired invoices never dispatch", async () => {
  const { client, calls } = fixture({
    "/invoice/decode": {
      paymentHash: HASH,
      amountSats: 10000,
      timestamp: NOW / 1000 - 3601,
      expiry: 3600,
    },
  });
  await assert.rejects(
    client.prepareSend({ request: INVOICE, amountSats: 9999 }),
    { code: "AMOUNT_CONFLICT" },
  );
  await assert.rejects(client.prepareSend({ request: INVOICE }), {
    code: "INVOICE_EXPIRED",
  });
  assert.equal(
    calls.some((c) => c.path === "/invoice/pay-safe"),
    false,
  );
});

test("mutation or expiry of review refuses payment, and default BOLT11 expiry is 3600 seconds", async () => {
  const { client, setNow } = fixture({
    "/invoice/decode": {
      paymentHash: HASH,
      amountSats: 10000,
      timestamp: NOW / 1000 - 10,
    },
  });
  const review = await client.prepareSend({ request: INVOICE });
  await assert.rejects(client.send({ ...review, amountSats: 1 }), {
    code: "REVIEW_CHANGED",
  });
  setNow(NOW + 60001);
  await assert.rejects(client.send(review), { code: "QUOTE_EXPIRED" });
});

test("address payments quote and submit one splice-out; settlement remains pending", async () => {
  const { client, calls } = fixture();
  const review = await client.prepareSend({
    request: ADDRESS,
    amountSats: 10000,
  });
  assert.equal(review.route, "bitcoin");
  assert.equal(review.feeSats, 225);
  // Priced at the engine's normal; the fixture names no other target, so
  // every mark takes normal's figure.
  assert.equal(review.feeRate, 2);
  assert.deepEqual(review.feeRates, { fast: 2, normal: 2, slow: 2, minimum: 2 });
  assert.deepEqual(calls.find((c) => c.path === "/channel/splice-quote").body, {
    channelId: "channel-1",
    direction: "out",
    feeratePerkw: 500,
    address: ADDRESS,
  });
  const sent = await client.send(review);
  assert.equal(sent.status, "pending");
  assert.deepEqual(calls.find((c) => c.path === "/channel/splice-out").body, {
    channelId: "channel-1",
    amountSats: 10000,
    feeratePerkw: 500,
    address: ADDRESS,
    requestId: review.id,
    quotedFeeSats: 225,
    description: "",
  });
});

const SPLICE_QUOTE = (c) => c.path === "/channel/splice-quote";
const SPLICE_OUT = (c) => c.path === "/channel/splice-out";

test("an address payment is priced at the fee rate given, reports it with the engine's estimates, and is sent at it", async () => {
  const { client, calls } = fixture({
    "/fees/estimates": { fast: 8, normal: 2, slow: 1, minimum: 1 },
  });
  const review = await client.prepareSend({
    request: ADDRESS,
    amountSats: 10000,
    feeRate: 5,
  });
  assert.equal(review.route, "bitcoin");
  assert.equal(review.feeRate, 5);
  assert.deepEqual(review.feeRates, { fast: 8, normal: 2, slow: 1, minimum: 1 });
  assert.equal(calls.find(SPLICE_QUOTE).body.feeratePerkw, 1250);
  const sent = await client.send(review);
  assert.equal(sent.status, "pending");
  assert.equal(calls.find(SPLICE_OUT).body.feeratePerkw, 1250);
  assert.equal(calls.find(SPLICE_OUT).body.quotedFeeSats, 225);
});

test("a fee rate that is not a whole number from 1 to 400 is refused before the engine is asked, whatever the route", async () => {
  const engine = (c) =>
    ["/fees/estimates", "/channel/splice-quote", "/invoice/decode", "/channels"].includes(c.path);
  for (const feeRate of [0, -1, 1.5, 401, "3", NaN, Infinity]) {
    const { client, calls } = fixture();
    await assert.rejects(
      client.prepareSend({ request: ADDRESS, amountSats: 1000, feeRate }),
      { code: "INVALID_FEE_RATE" },
    );
    await assert.rejects(client.prepareSend({ request: INVOICE, feeRate }), {
      code: "INVALID_FEE_RATE",
    });
    await assert.rejects(client.quoteMax({ request: ADDRESS, feeRate }), {
      code: "INVALID_FEE_RATE",
    });
    assert.equal(calls.some(engine), false, String(feeRate));
  }
  const { client } = fixture();
  assert.equal(MAX_FEE_RATE, 400);
  assert.equal((await client.prepareSend({ request: ADDRESS, amountSats: 1000, feeRate: 400 })).feeRate, 400);
});

test("a fee rate given for a Lightning invoice is ignored: the invoice prices itself", async () => {
  const { client, calls } = fixture();
  const review = await client.prepareSend({ request: INVOICE, feeRate: 50 });
  assert.equal(review.route, "lightning");
  assert.equal(review.feeRate, undefined);
  assert.equal(review.feeRates, undefined);
  assert.equal(calls.some((c) => c.path === "/fees/estimates"), false);
  assert.equal(calls.some(SPLICE_QUOTE), false);
  assert.equal((await client.send(review)).status, "completed");
});

test("one sat per virtual byte is priced at the 253 sat/kw relay floor, chosen or estimated", async () => {
  const chosen = fixture();
  await chosen.client.prepareSend({ request: ADDRESS, amountSats: 10000, feeRate: 1 });
  assert.equal(chosen.calls.find(SPLICE_QUOTE).body.feeratePerkw, 253);
  const estimated = fixture({ "/fees/estimates": { normal: 1 } });
  const review = await estimated.client.prepareSend({ request: ADDRESS, amountSats: 10000 });
  assert.equal(review.feeRate, 1);
  assert.equal(estimated.calls.find(SPLICE_QUOTE).body.feeratePerkw, 253);
});

test("estimates the engine leaves out or mangles take normal's figure, and none passes the splice ceiling", async () => {
  const gaps = fixture({ "/fees/estimates": { normal: 3, fast: "x", slow: 0 } });
  const review = await gaps.client.prepareSend({ request: ADDRESS, amountSats: 10000 });
  assert.deepEqual(review.feeRates, { fast: 3, normal: 3, slow: 3, minimum: 3 });
  assert.equal(gaps.calls.find(SPLICE_QUOTE).body.feeratePerkw, 750);
  const high = fixture({ "/fees/estimates": { normal: 700, fast: 900, slow: 500, minimum: 401 } });
  const capped = await high.client.prepareSend({ request: ADDRESS, amountSats: 10000 });
  assert.equal(capped.feeRate, 400);
  assert.deepEqual(capped.feeRates, { fast: 400, normal: 400, slow: 400, minimum: 400 });
  assert.equal(high.calls.find(SPLICE_QUOTE).body.feeratePerkw, 100000);
  await assert.rejects(
    fixture({ "/fees/estimates": { fast: 8 } }).client.prepareSend({ request: ADDRESS, amountSats: 10000 }),
    { code: "INVALID_AMOUNT" },
  );
});

test("a max address payment at a chosen rate is priced again at that rate as it goes, not at the engine's normal", async () => {
  let moved = false;
  const { client, calls } = fixture({
    "/fees/estimates": () => ({ normal: moved ? 9 : 2 }),
    "/channel/splice-quote": (body) => ({ feeSats: body.feeratePerkw / 5, maxAmountSats: 180000 }),
  });
  const review = await client.prepareSend({ request: ADDRESS, max: true, feeRate: 6 });
  assert.equal(review.feeRate, 6);
  assert.equal(review.feeSats, 300);
  assert.equal(review.amountSats, 180000);
  moved = true;
  const sent = await client.send(review);
  assert.equal(sent.status, "pending");
  assert.deepEqual(calls.filter(SPLICE_QUOTE).map((c) => c.body.feeratePerkw), [1500, 1500]);
  assert.equal(calls.filter((c) => c.path === "/fees/estimates").length, 1);
  assert.equal(calls.find(SPLICE_OUT).body.feeratePerkw, 1500);
  // The same rate rides a max quote, so a max chip matches the review it leads to.
  const quoted = await client.quoteMax({ request: ADDRESS, feeRate: 6 });
  assert.equal(quoted.amountSats, 180000);
  assert.equal(calls.filter(SPLICE_QUOTE).at(-1).body.feeratePerkw, 1500);
});

test("a max address payment at the default rate is still priced again at the engine's current normal", async () => {
  let moved = false;
  const { client, calls } = fixture({
    "/fees/estimates": () => ({ normal: moved ? 1 : 2 }),
  });
  const review = await client.prepareSend({ request: ADDRESS, max: true });
  assert.equal(review.feeRate, 2);
  moved = true;
  assert.equal((await client.send(review)).status, "pending");
  assert.deepEqual(calls.filter(SPLICE_QUOTE).map((c) => c.body.feeratePerkw), [500, 253]);
  assert.equal(calls.find(SPLICE_OUT).body.feeratePerkw, 253);
});

test("the demo prices an address at the rate given, reports its estimates, and sends the rated review", async () => {
  const client = new DemoWalletClient();
  const review = await client.prepareSend({ request: ADDRESS, amountSats: 1000 });
  assert.equal(review.feeSats, 350);
  assert.equal(review.feeRate, 3);
  assert.deepEqual(review.feeRates, { fast: 4, normal: 3, slow: 2, minimum: 1 });
  for (const [feeRate, feeSats] of [[1, 118], [2, 233], [3, 350], [4, 466]]) {
    const rated = await client.prepareSend({ request: ADDRESS, amountSats: 1000, feeRate });
    assert.equal(rated.feeSats, feeSats);
    assert.equal(rated.feeRate, feeRate);
    assert.equal(rated.totalSats, 1000 + feeSats);
  }
  assert.equal((await client.quoteMax({ request: ADDRESS, feeRate: 4 })).amountSats, 284650 - 466);
  await assert.rejects(client.prepareSend({ request: ADDRESS, amountSats: 1000, feeRate: 0 }), {
    code: "INVALID_FEE_RATE",
  });
  const invoice = await client.prepareSend({ request: INVOICE, feeRate: 4 });
  assert.equal(invoice.feeRate, undefined);
  const rated = await client.prepareSend({ request: ADDRESS, amountSats: 1000, feeRate: 4 });
  const sent = await client.send(rated);
  assert.equal(sent.feeSats, 466);
});

test("a lost payment response is uncertain, recorded locally, never retried or paid on another route", async () => {
  const { client, calls } = fixture({
    "/invoice/pay-safe": new Error("connection lost"),
  });
  const review = await client.prepareSend({
    request: `bitcoin:${ADDRESS}?lightning=${INVOICE}`,
  });
  const sent = await client.send(review);
  assert.equal(sent.status, "uncertain");
  assert.equal((await client.snapshot()).activity[0].status, "uncertain");
  await assert.rejects(client.send(review));
  assert.equal(calls.filter((c) => c.path === "/invoice/pay-safe").length, 1);
  assert.equal(
    calls.filter((c) => c.path === "/channel/splice-out" || c.path === "/send")
      .length,
    0,
  );
});

test("a daemon pending result stays pending and duplicate submit stays locked", async () => {
  const { client } = fixture({
    "/invoice/pay-safe": { status: "PENDING", paymentHash: HASH },
  });
  const review = await client.prepareSend({ request: INVOICE });
  assert.equal((await client.send(review)).status, "pending");
  await assert.rejects(client.prepareSend({ request: INVOICE }), {
    code: "ALREADY_SUBMITTED",
  });
});

test("receive reuses inbound capacity and returns unified URI with signed funding envelope", async () => {
  const { client, calls } = fixture();
  const quote = await client.quoteReceive({
    amountSats: 10000,
    description: "Lunch",
  });
  assert.equal(quote.feeSats, 0);
  assert.ok(!calls.some((c) => c.path === "/invoice/create"));
  const request = await client.receive(quote);
  const parsed = parsePayment(request.uri, { network: "mainnet", now: NOW });
  assert.equal(parsed.kind, "onchain");
  assert.equal(parsed.lightning.invoice, INVOICE);
  assert.equal(parsed.funding.amountSats, 10000);
  assert.equal(parsed.message, "Lunch");
  assert.equal(request.expiresAt, NOW + 600000);
  await assert.rejects(client.receive(quote), { code: "INVALID_REVIEW" });
});

test("a receive note's line breaks, tabs and format characters never reach the engine's invoice description", async () => {
  const { client, calls } = fixture();
  // A line break, a tab, a family emoji joined with U+200D and a bidi
  // override: BOLT 1 forbids all of them in a description, and Beignet
  // 0.41.0 refuses to make such an invoice.
  const note = "Lunch\r\nwith\tAlex \u{1F468}\u200D\u{1F469}\u200D\u{1F467}\u202E!";
  const quote = await client.quoteReceive({ amountSats: 10000, description: note });
  assert.equal(quote.description, "Lunch with Alex \u{1F468}\u{1F469}\u{1F467}!");
  const request = await client.receive(quote);
  const created = calls.find((c) => ["/invoice/create", "/jit/invoice", "/receive/invoice"].includes(c.path));
  assert.ok(created, "an invoice was asked for");
  assert.equal(created.body.description, quote.description);
  assert.doesNotMatch(created.body.description, /[\p{C}\u2028\u2029]/u);
  assert.equal(request.description, quote.description);
});

test("a receive note cut at its length limit never ends on half of an emoji", async () => {
  const { client } = fixture();
  const quote = await client.quoteReceive({ amountSats: 10000, description: "a" + "\u{1F600}".repeat(200) });
  assert.ok(quote.description.length <= 256);
  assert.doesNotMatch(quote.description, /\p{Cs}/u);
  assert.equal(quote.description, "a" + "\u{1F600}".repeat(127));
});

test("receive without inbound requires online primary and quoted fee policy is capped with exact ceil rounding", async () => {
  const { client, calls } = fixture({
    "/channels": [],
    "/jit/quote": {
      accepted: true,
      withinCeilings: true,
      flatFeeSat: 10,
      feePpm: 101,
      feeSats: 12,
    },
  });
  await assert.rejects(client.quoteReceive({}), { code: "AMOUNT_REQUIRED" });
  const quote = await client.quoteReceive({ amountSats: 10000 });
  assert.equal(quote.netSats, 9988);
  const request = await client.receive(quote);
  assert.equal(request.feeSats, 12);
  const body = calls.find((c) => c.path === "/jit/invoice").body;
  assert.equal(body.maxFlatFeeSat, 10);
  assert.equal(body.maxFeePpm, 101);
  assert.equal(body.expirySecs, 600);
  const offline = fixture({ "/channels": [], "/peers": [] });
  await assert.rejects(offline.client.quoteReceive({ amountSats: 10000 }), {
    code: "PRIMARY_DOWN",
  });
});

test("receive after a primary switch reuses inbound on the previous primary's channel instead of asking for JIT", async () => {
  // wallet-core #18: the channel with the previous primary stays open and
  // keeps receiving until it is moved, so a receive it can take is a plain
  // invoice, and the receivable figure counts it.
  const NEW_PK = "02" + "11".repeat(32);
  const switched = {
    ...record,
    lfbw: {
      ...record.lfbw,
      primaryPubkey: NEW_PK,
      previousPrimary: { pubkey: PK },
    },
  };
  const { client, calls } = fixture({
    "/api/wallets": [switched],
    "/api/wallets/wallet-1": switched,
    "/channels": [{ ...channel, isOpener: true, remoteReserveSats: 0 }],
    "/peers": [{ pubkey: NEW_PK, state: "connected" }],
  });
  const snapshot = await client.snapshot();
  assert.equal(snapshot.balance.receivableSats, 100000);
  const quote = await client.quoteReceive({ amountSats: 10000 });
  assert.equal(quote.feeSats, 0);
  await client.receive(quote);
  assert.equal(calls.filter((c) => c.path === "/invoice/create").length, 1);
  assert.ok(!calls.some((c) => c.path === "/jit/quote"));
  assert.ok(!calls.some((c) => c.path === "/jit/invoice"));
});

test("receive after a primary switch still plans JIT through the new primary when no channel has the inbound", async () => {
  const NEW_PK = "02" + "11".repeat(32);
  const switched = {
    ...record,
    lfbw: {
      ...record.lfbw,
      primaryPubkey: NEW_PK,
      previousPrimary: { pubkey: PK },
    },
  };
  const { client, calls } = fixture({
    "/api/wallets": [switched],
    "/api/wallets/wallet-1": switched,
    "/channels": [{ ...channel, remoteBalanceSats: 0 }],
    "/peers": [{ pubkey: NEW_PK, state: "connected" }],
    "/jit/quote": {
      accepted: true,
      withinCeilings: true,
      flatFeeSat: 10,
      feePpm: 101,
      feeSats: 12,
    },
  });
  const quote = await client.quoteReceive({ amountSats: 10000 });
  assert.equal(quote.feeSats, 12);
  const jit = calls.find((c) => c.path === "/jit/quote");
  assert.ok(jit);
  assert.equal(new URLSearchParams(jit.query).get("lspPubkey"), NEW_PK);
  assert.ok(!calls.some((c) => c.path === "/invoice/create"));
});

// The channel from wallet-core #51: 120,000 sats on the primary's side, of
// which it must keep 2,400. The wallet opened it, so the primary pays no
// commitment fee and 117,600 is exactly what it can forward.
const reservedChannel = {
  peerPubkey: "02" + "11".repeat(32),
  state: "NORMAL",
  htlcUsable: true,
  remoteBalanceSats: 120000,
  localBalanceSats: 10000,
  remoteReserveSats: 2400,
  remoteReserveWaived: false,
  localReserveWaived: true,
  isOpener: true,
};
const planFor = (wantedSats, channels) =>
  planInvoice({ wantedSats, channels, primaryPubkey: reservedChannel.peerPubkey, setup: "ready" }).kind;

test("the receivable figure and the invoice plan stop at the reserve the primary keeps", () => {
  assert.equal(receivableSats([reservedChannel], reservedChannel.peerPubkey), 117600);
  assert.equal(planFor(90000, [reservedChannel]), "plain");
  assert.equal(planFor(117600, [reservedChannel]), "plain");
  assert.equal(planFor(117601, [reservedChannel]), "jit");
  assert.equal(planFor(120000, [reservedChannel]), "jit");
  assert.equal(planFor(120001, [reservedChannel]), "jit");
  // The primary's waiver is the one that releases this side's reserve.
  const waived = { ...reservedChannel, remoteReserveSats: 0, remoteReserveWaived: true, localReserveWaived: false };
  assert.equal(inboundSats(waived), 120000);
  assert.equal(planFor(120000, [waived]), "plain");
  // A fully reserved channel adds nothing and takes nothing from another.
  const empty = { ...reservedChannel, remoteBalanceSats: 1000 };
  assert.equal(inboundSats(empty), 0);
  assert.equal(receivableSats([reservedChannel, empty], reservedChannel.peerPubkey), 117600);
});

// Reserve waived, so only the funder's fee-spike buffer stands between the
// balance and the limit: (1124 + 2 * 172) weight at twice 1,000 sat/kw plus
// the 660 sats of anchors is 3,596 sats.
const fundedChannel = {
  ...channel,
  remoteBalanceSats: 50000,
  remoteReserveSats: 0,
  remoteReserveWaived: true,
  isOpener: false,
  isAnchor: true,
  feeratePerKw: 1000,
  htlcCount: 0,
};

test("a channel the primary funded keeps its commitment fee out of the receivable figure", () => {
  assert.equal(inboundSats(fundedChannel), 46404);
  assert.equal(planFor(46404, [{ ...fundedChannel, peerPubkey: reservedChannel.peerPubkey }]), "plain");
  assert.equal(planFor(46405, [{ ...fundedChannel, peerPubkey: reservedChannel.peerPubkey }]), "jit");
  assert.equal(inboundSats({ ...fundedChannel, htlcCount: 3 }), 46404 - 3 * 344);
  assert.equal(inboundSats({ ...fundedChannel, isAnchor: false }), 50000 - 2136);
  assert.equal(inboundSats({ ...fundedChannel, isOpener: true }), 50000);
});

test("a channel the wallet funded takes nothing until the wallet can pay for the commitment", () => {
  // 118,000 of 120,000 sats pushed to the primary, 1,200 reserved on each
  // side. One more HTLC at 253 sat/kw on an anchor commitment costs
  // (1124 + 172) * 253 / 1000 + 660 = 987 sats, which the wallet pays.
  const opened = {
    ...reservedChannel,
    capacitySats: 120000,
    remoteBalanceSats: 118000,
    localBalanceSats: 2187,
    remoteReserveSats: 1200,
    localReserveSats: 1200,
    localReserveWaived: false,
    isAnchor: true,
    feeratePerKw: 253,
    htlcCount: 0,
  };
  assert.equal(inboundSats(opened), 116800);
  assert.equal(inboundSats({ ...opened, localBalanceSats: 2186 }), 0);
  assert.equal(planFor(10000, [{ ...opened, localBalanceSats: 2000 }]), "jit");
  // Without the reserve field, the wallet keeps 1% of capacity.
  assert.equal(inboundSats({ ...opened, localReserveSats: undefined }), 116800);
  assert.equal(inboundSats({ ...opened, localReserveSats: undefined, localBalanceSats: 2186 }), 0);
});

test("a small channel counts the reserve the primary keeps, not the lower one the wallet enforces", () => {
  // A 30,000-sat v2 channel the primary opened: the wallet enforces 354 sats,
  // but a primary with a 700-sat dust limit keeps 700. The count takes the
  // 1,062-sat dust ceiling, and the fee at 253 sat/kw is 1,402 sats.
  const small = {
    ...fundedChannel,
    peerPubkey: reservedChannel.peerPubkey,
    capacitySats: 30000,
    remoteBalanceSats: 30000,
    remoteReserveSats: 354,
    remoteReserveWaived: false,
    feeratePerKw: 253,
  };
  assert.equal(inboundSats(small), 27536);
  assert.equal(planFor(27536, [small]), "plain");
  assert.equal(planFor(27537, [small]), "jit");
  // The amount that failed against that primary.
  assert.equal(planFor(27899, [small]), "jit");
  // Up to the 354 sats the wallet enforces, the channel may carry it: JIT
  // first, a plain invoice when the primary cannot fund it or is away.
  const plan = (wantedSats, primaryConnected) =>
    planInvoice({ wantedSats, channels: [small], primaryPubkey: small.peerPubkey, setup: "ready", primaryConnected });
  assert.deepEqual(plan(28244, true), { kind: "jit", fallback: "plain" });
  assert.deepEqual(plan(28244, false), { kind: "plain" });
  assert.deepEqual(plan(28245, true), { kind: "jit" });
  assert.equal(plan(28245, false).code, "PRIMARY_DOWN");
});

test("an engine that reports no inbound limit or reserve falls back to a 1% reserve and a floor-rate fee", () => {
  const older = { ...channel, remoteBalanceSats: 100000, capacitySats: 300000 };
  // 3,000 sats of reserve, and (1124 + 2 * 172) weight at twice 253 sat/kw
  // plus anchors is 1,402 sats, since nothing says the wallet opened it.
  assert.equal(inboundSats(older), 95598);
  assert.equal(inboundSats({ ...older, remoteReserveWaived: true }), 98598);
  // The engine's own limit wins, but never past the primary's balance.
  assert.equal(inboundSats({ ...older, maxReceivableSats: 99000 }), 99000);
  assert.equal(inboundSats({ ...older, maxReceivableSats: 150000 }), 100000);
  assert.equal(inboundSats({ ...older, maxReceivableSats: -1 }), 95598);
});

// Each sized so the fixture invoice's 10,000 sats is exactly the usable limit.
const atLimit = [
  { ...channel, ...reservedChannel, peerPubkey: PK, remoteBalanceSats: 12400 },
  { ...channel, ...reservedChannel, peerPubkey: PK, remoteBalanceSats: 10000, remoteReserveSats: 0, remoteReserveWaived: true, localReserveWaived: false },
  { ...fundedChannel, remoteBalanceSats: 13596 },
  { ...channel, ...reservedChannel, peerPubkey: PK, remoteBalanceSats: 12400, localBalanceSats: 987 },
];
// Each short of 10,000: one sat above the limit, the gross balance with only
// the wallet's own reserve waived, a shortfall that is the fee alone, and a
// wallet that funded the channel but cannot pay for the commitment.
const pastLimit = [
  { ...atLimit[0], remoteBalanceSats: 12399 },
  { ...atLimit[0], remoteBalanceSats: 10000 },
  { ...atLimit[2], remoteBalanceSats: 13595 },
  { ...atLimit[3], localBalanceSats: 986 },
];
const receivePaths = (calls) =>
  calls.filter((c) => ["/jit/quote", "/jit/invoice", "/invoice/create"].includes(c.path)).map((c) => c.path);

test("a receive at the usable limit is a plain invoice, with the primary away too", async () => {
  for (const ch of atLimit) {
    for (const peers of [[{ pubkey: PK, state: "connected" }], []]) {
      const { client, calls } = fixture({ "/channels": [ch], "/peers": peers });
      assert.equal((await client.snapshot()).balance.receivableSats, 10000);
      const quote = await client.quoteReceive({ amountSats: 10000 });
      assert.equal(quote.feeSats, 0);
      await client.receive(quote);
      assert.deepEqual(receivePaths(calls), ["/invoice/create"]);
    }
  }
});

test("a receive past the usable limit asks the primary for JIT, and is refused while it is away", async () => {
  for (const ch of pastLimit) {
    const { client, calls } = fixture({
      "/channels": [ch],
      "/jit/quote": { accepted: true, withinCeilings: true, flatFeeSat: 10, feePpm: 101, feeSats: 12 },
    });
    assert.ok((await client.snapshot()).balance.receivableSats < 10000);
    const quote = await client.quoteReceive({ amountSats: 10000 });
    assert.equal(quote.feeSats, 12);
    await client.receive(quote);
    assert.deepEqual(receivePaths(calls), ["/jit/quote", "/jit/invoice"]);
    const away = fixture({ "/channels": [ch], "/peers": [] });
    await assert.rejects(away.client.quoteReceive({ amountSats: 10000 }), { code: "PRIMARY_DOWN" });
    assert.deepEqual(receivePaths(away.calls), []);
  }
});

test("a receive within the reserve the wallet enforces stays plain when the primary cannot fund it", async () => {
  // A primary with a 700-sat dust limit keeps 700 and forwards exactly
  // 10,000 sats, while the count floors the 354-sat reserve at 1,062.
  const small = { ...atLimit[0], remoteBalanceSats: 10700, remoteReserveSats: 354 };
  const declined = { accepted: false, withinCeilings: true, reason: "Provider funding limit reached" };
  const funded = { accepted: true, withinCeilings: true, flatFeeSat: 10, feePpm: 101, feeSats: 12 };
  for (const [overrides, paths] of [
    [{ "/jit/quote": declined }, ["/jit/quote", "/invoice/create"]],
    [{ "/jit/quote": { ...funded, withinCeilings: false } }, ["/jit/quote", "/invoice/create"]],
    [{ "/peers": [] }, ["/invoice/create"]],
    [{ "/jit/quote": funded }, ["/jit/quote", "/jit/invoice"]],
  ]) {
    const { client, calls } = fixture({ "/channels": [small], ...overrides });
    assert.equal((await client.snapshot()).balance.receivableSats, 9638);
    const quote = await client.quoteReceive({ amountSats: 10000 });
    assert.equal(quote.feeSats, paths.includes("/jit/invoice") ? 12 : 0);
    await client.receive(quote);
    assert.deepEqual(receivePaths(calls), paths);
  }
  // One sat past the enforced reserve, a declined quote is still refused.
  const past = fixture({ "/channels": [{ ...small, remoteBalanceSats: 10353 }], "/jit/quote": declined });
  await assert.rejects(past.client.quoteReceive({ amountSats: 10000 }), { code: "RECEIVE_UNAVAILABLE" });
  assert.deepEqual(receivePaths(past.calls), ["/jit/quote"]);
});

test("embedded JIT quote timeout explains the provider check without creating an invoice or address", async () => {
  const { client, calls } = embeddedFixture({
    "/channels": [],
    "/jit/quote": Object.assign(new Error("internal quote timeout detail"), {
      code: "JIT_TIMEOUT",
      status: 504,
    }),
  });
  await assert.rejects(client.quoteReceive({ amountSats: 10000 }), (error) => {
    assert.equal(error.code, "JIT_TIMEOUT");
    assert.equal(error.status, 504);
    assert.match(error.message, /was connected but did not answer/);
    assert.match(
      error.message,
      /If you run.*check that Liquidity provider is enabled/,
    );
    assert.doesNotMatch(error.message, /internal quote timeout detail/);
    return true;
  });
  assert.ok(calls.every((call) => call.method === "GET"));
  assert.equal(calls.filter((call) => call.path === "/jit/quote").length, 1);
  assert.equal(client._receiveQuotes.size, 0);
});

test("JIT authorization timeout has stage-specific guidance and never replaces another refusal or uncertain result", async () => {
  for (const code of ["JIT_TIMEOUT", "JIT_REFUSED", "RESULT_UNCERTAIN"]) {
    const original = "Original authorization result";
    const { client, calls } = embeddedFixture({
      "/channels": [],
      "/jit/quote": {
        accepted: true,
        withinCeilings: true,
        flatFeeSat: 10,
        feePpm: 101,
        feeSats: 12,
      },
      "/jit/invoice": Object.assign(new Error(original), { code, status: 503 }),
    });
    const quote = await client.quoteReceive({ amountSats: 10000 });
    await assert.rejects(client.receive(quote), (error) => {
      assert.equal(error.code, code);
      assert.equal(error.status, 503);
      if (code === "JIT_TIMEOUT") {
        assert.match(error.message, /no invoice was created/);
        assert.match(error.message, /Review the amount and try again/);
      } else assert.equal(error.message, original);
      return true;
    });
    assert.equal(
      calls.filter((call) => call.path === "/address/new").length,
      1,
    );
    assert.equal(
      calls.filter((call) => call.path === "/jit/invoice").length,
      1,
    );
    assert.ok(
      !calls.some((call) =>
        [
          "/invoice/create",
          "/direct-funding/request",
          "/invoice/decode",
        ].includes(call.path),
      ),
    );
    const authorization = calls.find(
      (call) => call.path === "/jit/invoice",
    ).body;
    assert.equal(authorization.maxFlatFeeSat, 10);
    assert.equal(authorization.maxFeePpm, 101);
    await assert.rejects(client.receive(quote), { code: "INVALID_REVIEW" });
  }
  const declined = embeddedFixture({
    "/channels": [],
    "/jit/quote": {
      accepted: false,
      withinCeilings: true,
      reason: "Provider funding limit reached",
    },
  });
  await assert.rejects(declined.client.quoteReceive({ amountSats: 10000 }), {
    code: "RECEIVE_UNAVAILABLE",
    message: "Provider funding limit reached",
  });
  assert.ok(declined.calls.every((call) => call.method === "GET"));
});

test("only host JIT quote reads outlast the engine's 15-second reply window", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { client } = fixture({ "/channels": [] });
  const fetch = client._fetch;
  let quoteSignal, configSignal;
  client._fetch = (url, options) => {
    const path = new URL(url).pathname;
    if (!path.endsWith("/jit/quote") && path !== "/api/config")
      return fetch(url, options);
    return new Promise((resolve, reject) => {
      options.signal.addEventListener(
        "abort",
        () => reject(new Error("aborted")),
        { once: true },
      );
      if (path.endsWith("/jit/quote")) {
        quoteSignal = options.signal;
        // The engine's timeout plus a little host response latency.
        setTimeout(
          () =>
            resolve(
              result(
                {
                  ok: false,
                  error: {
                    code: "JIT_TIMEOUT",
                    message: "timed out waiting for the LSP JIT quote",
                  },
                },
                504,
              ),
            ),
          16000,
        );
      } else configSignal = options.signal;
    });
  };
  const quote = assert.rejects(client.quoteReceive({ amountSats: 10000 }), {
    code: "JIT_TIMEOUT",
    status: 504,
  });
  for (let i = 0; !quoteSignal && i < 30; i++) await Promise.resolve();
  assert.ok(quoteSignal);
  t.mock.timers.tick(15000);
  assert.equal(quoteSignal.aborted, false);
  t.mock.timers.tick(1000);
  await quote;
  assert.equal(quoteSignal.aborted, false);
  const config = assert.rejects(client.getConfig(), { code: "NETWORK_ERROR" });
  assert.ok(configSignal);
  t.mock.timers.tick(14999);
  assert.equal(configSignal.aborted, false);
  t.mock.timers.tick(1);
  await config;
  assert.equal(configSignal.aborted, true);
});

test("optional direct-funding absence remains visible while returning valid unified ordinary request", async () => {
  const { client } = fixture({
    "/direct-funding/request": {
      response: result({ ok: false, error: { code: "NOT_FOUND" } }, 404),
    },
  });
  const request = await client.receive(
    await client.quoteReceive({ amountSats: 10000 }),
  );
  assert.ok(!request.uri.includes("bgnq="));
  assert.ok(request.uri.includes("lightning="));
  assert.ok(request.warnings.length > 0);
});

test("create matches manager wrapper, enables peer backups and exposes phrase only in creation response", async () => {
  const phrase = new Array(12).fill("fixture-only").join(" ");
  const { client, calls } = fixture({
    "POST /api/wallets": { record, mnemonic: phrase },
    "PATCH /api/wallets/wallet-1": record,
  });
  const created = await client.createWallet({
    name: "New",
    network: "mainnet",
    electrum: { host: "electrum.local", port: 50002, tls: true },
  });
  assert.equal(created.id, record.id);
  assert.equal(created.mnemonic, phrase);
  const body = calls.find(
    (c) => c.path === "/api/wallets" && c.method === "POST",
  ).body;
  assert.equal(body.lfbw.primaryUri, DEFAULT_PRIMARY_URI);
  assert.equal(body.recoveryMode, "peer-storage");
  assert.equal(body.tor, true);
  assert.equal(body.electrum.host, "electrum.local");
  assert.ok(!JSON.stringify(await client.snapshot()).includes(phrase));
  await client.updatePrimary(DEFAULT_PRIMARY_URI);
  assert.equal(
    calls.find((c) => c.method === "PATCH").body.lfbw.primaryUri,
    DEFAULT_PRIMARY_URI,
  );
  assert.equal((await client.getRecoveryPhrase()).split(" ").length, 12);
});

test("committed wallet creation preserves its backup and bounded nonempty warning notices", async () => {
  const phrase = new Array(12).fill("fixture-only").join(" ");
  const warning = "Wallet saved. Reopen it before adding another network.";
  const { client } = fixture({
    "POST /api/wallets": {
      record,
      mnemonic: phrase,
      warnings: [
        `  ${warning}  `,
        "",
        "  ",
        null,
        { message: "Not a string" },
        1,
        "x".repeat(600),
        "Notice three",
        "Notice four",
        "Notice five",
        "Notice six",
      ],
    },
  });
  const created = await client.createWallet();
  assert.equal(created.id, record.id);
  assert.equal(created.mnemonic, phrase);
  assert.deepEqual(created.warnings, [
    warning,
    "x".repeat(512),
    "Notice three",
    "Notice four",
    "Notice five",
  ]);
  assert.equal(client.connection.walletId, record.id);
  assert.ok(!JSON.stringify(await client.snapshot()).includes(warning));
  for (const warnings of [undefined, null, [], "Not an array", [null, " "]]) {
    const next = fixture({
      "POST /api/wallets": { record, mnemonic: phrase, warnings },
    }).client;
    const result = await next.createWallet();
    assert.equal(result.mnemonic, phrase);
    assert.equal(Object.hasOwn(result, "warnings"), false);
  }
});

test("selection changes discard fee reviews", async () => {
  const { client } = fixture();
  const review = await client.prepareSend({ request: INVOICE });
  client.selectWallet("wallet-2");
  await assert.rejects(client.send(review), { code: "INVALID_REVIEW" });
});

test("funding base64 does not require browser globals and rejects noncanonical bits", () => {
  for (const bytes of [[], [1], [1, 2], [1, 2, 3], [255, 254, 253, 252]]) {
    const a = Uint8Array.from(bytes);
    const encoded = base64urlEncode(a);
    if (encoded) assert.deepEqual(base64urlDecode(encoded), a);
  }
  assert.equal(base64urlDecode("AR"), null);
  assert.equal(base64urlDecode("a"), null);
  assert.equal(base64urlDecode("AA="), null);
});

test("preview is isolated per instance and QR cannot receive real funds", async () => {
  const a = new DemoWalletClient();
  const b = new DemoWalletClient();
  const before = (await b.snapshot()).balance.availableSats;
  const review = await a.prepareSend({ request: "demo:coffee" });
  await a.send(review);
  assert.equal((await b.snapshot()).balance.availableSats, before);
  assert.equal(
    (await a.snapshot()).balance.availableSats,
    before - review.totalSats,
  );
  const request = await a.receive(await a.quoteReceive({ amountSats: 1000 }));
  assert.equal(parsePayment(request.uri).kind, "invalid");
  assert.equal(request.demo, true);
});

test("activity expiry and transaction direction preserve semantics and stable identifiers", () => {
  const rows = mergeActivity(
    {
      invoices: [
        {
          paymentHash: HASH,
          amountSats: 10,
          createdAt: NOW - 100000,
          expiry: 30,
          status: "PENDING",
        },
      ],
      transactions: [
        {
          txid: "tx",
          type: "sent",
          valueSats: -200,
          feeSats: 5,
          confirmed: false,
          timestamp: NOW / 1000,
        },
      ],
    },
    NOW,
  );
  assert.equal(rows[0].kind, "sent");
  assert.equal(rows[0].timestamp, NOW);
  assert.equal(rows[1].status, "expired");
});

test("canonical balances count disconnected, restore-held and parked-splice funds once, preserving recovery buckets", async () => {
  const { client } = fixture({
    "/balance": { onchain: 2000, lightning: 30000, splicingSats: 4000 },
    "/info": { pendingCloseBalanceSats: 5000, erroredBalanceSats: 6000 },
    "/liquidity": { sendableSats: 0 },
    "/channels": [
      {
        ...channel,
        state: "NORMAL",
        htlcUsable: false,
        restoreRecencyUnproven: true,
        localBalanceSats: 10000,
      },
      {
        ...channel,
        channelId: "disconnected",
        state: "AWAITING_REESTABLISH",
        htlcUsable: false,
        localBalanceSats: 20000,
      },
      {
        ...channel,
        channelId: "parked",
        state: "SPLICING",
        htlcUsable: false,
        localBalanceSats: 4000,
      },
      {
        ...channel,
        channelId: "opening",
        state: "AWAITING_FUNDING_CONFIRMED",
        htlcUsable: false,
        localBalanceSats: 3000,
        fundingTxid: "observed",
      },
      {
        ...channel,
        channelId: "unbroadcast",
        state: "SENT_FUNDING_CREATED",
        htlcUsable: false,
        localBalanceSats: 2000,
        fundingTxid: "not-observed",
      },
    ],
    "/transactions": [
      {
        txid: "observed",
        type: "sent",
        valueSats: -3000,
        feeSats: 1,
        confirmed: false,
        timestamp: NOW,
      },
    ],
  });
  const snapshot = await client.snapshot();
  assert.equal(snapshot.balance.totalSats, 50000);
  assert.equal(snapshot.balance.availableSats, 0);
  assert.equal(snapshot.balance.pendingSats, 20000);
  assert.deepEqual(snapshot.balance.pending, {
    unconfirmedSats: 2000,
    confirmedSats: 0,
    openingSats: 3000,
    splicingSats: 4000,
    closingSats: 5000,
    erroredSats: 6000,
  });
  assert.ok(snapshot.notes.some((note) => note.includes("recovery attention")));
  assert.ok(
    snapshot.notes.every(
      (note) => !/Lightning|on-chain|channel|splice/.test(note),
    ),
  );
});

test("a disconnected opening stays in the balance where the channel list says it is one (wallet-core #42)", async () => {
  // The engine's Lightning balance counts a disconnected channel by the state
  // it was in before, so an opening is in it no more than when connected.
  const away = (channelId, fundingTxid, preReestablishState) => ({
    ...channel,
    channelId,
    state: "AWAITING_REESTABLISH",
    htlcUsable: false,
    localBalanceSats: 3000,
    fundingTxid,
    ...(preReestablishState ? { preReestablishState } : {}),
  });
  const sent = (txid) => ({
    txid,
    type: "sent",
    valueSats: -3000,
    feeSats: 1,
    confirmed: false,
    timestamp: NOW,
  });
  const { client } = fixture({
    "/balance": { onchain: 2000, lightning: 3000, splicingSats: 0 },
    "/channels": [
      away("opening", "opening-funding", "AWAITING_FUNDING_CONFIRMED"),
      away("open", "open-funding", "NORMAL"),
      away("unknown", "unknown-funding"),
    ],
    "/transactions": [sent("opening-funding"), sent("open-funding"), sent("unknown-funding")],
  });
  const snapshot = await client.snapshot();
  assert.equal(snapshot.balance.pending.openingSats, 3000);
  assert.equal(snapshot.balance.totalSats, 8000);
});

test("two prepared reviews cannot submit the same invoice twice", async () => {
  const { client, calls } = fixture();
  const first = await client.prepareSend({ request: INVOICE });
  const second = await client.prepareSend({ request: INVOICE });
  await client.send(first);
  await assert.rejects(client.send(second), { code: "ALREADY_SUBMITTED" });
  assert.equal(calls.filter((c) => c.path === "/invoice/pay-safe").length, 1);
});

test("wallet identifiers cannot escape their route", () => {
  for (const id of ["..", "../other", ".", "wallet?token=abc", ""])
    assert.throws(
      () =>
        new WalletClient({
          url: "http://localhost:8787",
          token: "test-token",
          walletId: id,
        }),
      { code: "INVALID_WALLET" },
    );
});

test("ambiguous proxy timeout never reports a failed payment", async () => {
  const { client } = fixture({
    "/invoice/pay-safe": {
      response: result(
        { ok: false, error: { code: "TIMEOUT", message: "Proxy timeout" } },
        408,
      ),
    },
  });
  assert.equal(
    (await client.send(await client.prepareSend({ request: INVOICE }))).status,
    "uncertain",
  );
});

test("automatic funding is displayed as an internal transfer while explicit sends stay sent", () => {
  const input = {
    channels: [{ fundingTxid: "funding" }],
    transactions: [
      {
        txid: "funding",
        type: "sent",
        valueSats: -50000,
        feeSats: 150,
        confirmed: true,
        timestamp: NOW,
      },
    ],
  };
  assert.equal(mergeActivity(input)[0].kind, "transfer");
  assert.equal(
    mergeActivity({ ...input, sentTxids: ["funding"] })[0].kind,
    "sent",
  );
});

test("a transaction the engine reports dropped is failed, not pending for good (beignet-umbrel #285)", () => {
  // The losing version of a cooperative close: the other signed version
  // confirmed, so this one never will, and it read as waiting for a block.
  const received = (txid, extra) => ({
    txid,
    type: "received",
    valueSats: 979,
    feeSats: 141,
    confirmed: false,
    timestamp: NOW,
    ...extra,
  });
  const rows = new Map(
    mergeActivity({
      transactions: [
        received("gone", { dropped: true }),
        received("waiting"),
        // A block outranks the flag.
        received("mined", { dropped: true, confirmed: true, height: 100 }),
      ],
    }).map((row) => [row.txid, row]),
  );
  assert.equal(rows.get("gone").status, "failed");
  assert.equal(rows.get("gone").dropped, true);
  assert.equal(rows.get("gone").kind, "received");
  assert.equal(rows.get("gone").amountSats, 979);
  assert.equal(rows.get("waiting").status, "pending");
  assert.equal(rows.get("mined").status, "completed");
  for (const txid of ["waiting", "mined"])
    assert.equal("dropped" in rows.get(txid), false, txid);
});

test("a snapshot shows a dropped receive as failed and leaves a dropped funding out of the opening balance", async () => {
  const { client } = fixture({
    "/balance": { onchain: 2000, lightning: 0, splicingSats: 0 },
    "/channels": [
      {
        ...channel,
        channelId: "opening",
        state: "AWAITING_FUNDING_CONFIRMED",
        htlcUsable: false,
        localBalanceSats: 3000,
        fundingTxid: "dropped-funding",
      },
    ],
    "/transactions": [
      {
        txid: "dropped-funding",
        type: "sent",
        valueSats: -3000,
        feeSats: 1,
        confirmed: false,
        timestamp: NOW,
        dropped: true,
      },
      {
        txid: "dropped-receive",
        type: "received",
        valueSats: 979,
        feeSats: 141,
        confirmed: false,
        timestamp: NOW,
        dropped: true,
      },
    ],
  });
  const snapshot = await client.snapshot();
  assert.equal(snapshot.balance.pending.openingSats, 0);
  assert.equal(snapshot.balance.totalSats, 2000);
  const receive = snapshot.activity.find((row) => row.txid === "dropped-receive");
  assert.equal(receive.status, "failed");
  assert.equal(receive.dropped, true);
  assert.equal(
    snapshot.activity.find((row) => row.txid === "dropped-funding").status,
    "failed",
  );
});

test("durable host submissions survive reconnect and replace local tracking without duplicates", async () => {
  let submissions = [];
  const overrides = {
    "/api/wallets/wallet-1/activity": () => submissions,
    "/channel/splice-out": (body) => {
      submissions = [
        {
          id: `submission:${body.requestId}`,
          kind: "sent",
          title: "Bitcoin payment",
          description: body.description,
          amountSats: body.amountSats,
          feeSats: body.quotedFeeSats,
          status: "pending",
          timestamp: NOW,
          reference: body.requestId,
          address: body.address,
          hiddenSecret: "NEVER-EXPOSE",
        },
      ];
      return { ok: true, requestId: body.requestId, status: "pending" };
    },
  };
  const first = fixture(overrides);
  const review = await first.client.prepareSend({
    request: ADDRESS,
    amountSats: 10000,
  });
  assert.equal((await first.client.send(review)).status, "pending");
  assert.equal((await first.client.snapshot()).activity.length, 1);
  const reconnected = fixture(overrides);
  const snapshot = await reconnected.client.snapshot();
  assert.equal(snapshot.activity.length, 1);
  assert.equal(snapshot.activity[0].id, `submission:${review.id}`);
  assert.equal(snapshot.activity[0].status, "pending");
  assert.ok(!JSON.stringify(snapshot).includes("NEVER-EXPOSE"));
  const txid = "34".repeat(32);
  submissions = [
    { ...submissions[0], status: "completed", reference: txid, txid },
  ];
  overrides["/transactions"] = [
    {
      txid,
      type: "sent",
      valueSats: -10000,
      feeSats: 225,
      confirmed: true,
      timestamp: NOW,
    },
  ];
  const settled = await first.client.snapshot();
  assert.equal(settled.activity.length, 1);
  assert.equal(settled.activity[0].status, "completed");
  assert.equal(settled.activity[0].txid, txid);
});

test("host uncertain splice response stays uncertain and durable record is visible on reconnect", async () => {
  let lastRequest;
  const overrides = {
    "/channel/splice-out": (body) => {
      lastRequest = body;
      return { ok: true, requestId: body.requestId, status: "uncertain" };
    },
    "/api/wallets/wallet-1/activity": () =>
      lastRequest
        ? [
            {
              id: `submission:${lastRequest.requestId}`,
              title: "Payment result unknown",
              amountSats: lastRequest.amountSats,
              feeSats: lastRequest.quotedFeeSats,
              status: "uncertain",
              timestamp: NOW,
              reference: lastRequest.requestId,
            },
          ]
        : [],
  };
  const first = fixture(overrides);
  assert.equal(
    (
      await first.client.send(
        await first.client.prepareSend({ request: ADDRESS, amountSats: 10000 }),
      )
    ).status,
    "uncertain",
  );
  assert.equal(
    (await fixture(overrides).client.snapshot()).activity[0].status,
    "uncertain",
  );
});

test("a missing durable journal read does not silently hide pending sends", async () => {
  const { client } = fixture({
    "/api/wallets/wallet-1/activity": new Error("disconnected"),
  });
  await assert.rejects(client.snapshot(), { code: "NETWORK_ERROR" });
});

test("starting and synchronizing are explicit actions, not mutations from snapshot", async () => {
  const { client, calls } = fixture();
  await client.snapshot();
  assert.ok(
    !calls.some(
      (call) => call.path.endsWith("/start") || call.path === "/wallet/refresh",
    ),
  );
  await client.startWallet();
  await client.refreshWallet();
  assert.equal(
    calls.find((call) => call.path.endsWith("/start")).method,
    "POST",
  );
  assert.equal(
    calls.find((call) => call.path === "/wallet/refresh").method,
    "POST",
  );
  assert.ok(calls.find((call) => call.path === "/wallet/refresh").signal);
  const demo = new DemoWalletClient();
  await demo.startWallet();
  await demo.refreshWallet();
});

test("late payment completion remains scoped to its original wallet after selection changes", async () => {
  let complete;
  const wait = new Promise((resolve) => {
    complete = resolve;
  });
  const { client } = fixture({
    "/invoice/pay-safe": () => wait,
    "/api/wallets/wallet-2": { ...record, id: "wallet-2" },
    "/api/wallets/wallet-2/activity": [],
  });
  const send = client.send(await client.prepareSend({ request: INVOICE }));
  client.selectWallet("wallet-2");
  complete({ status: "COMPLETED", paymentHash: HASH, feeSats: 4 });
  assert.equal((await send).status, "completed");
  assert.equal((await client.snapshot()).activity.length, 0);
  client.selectWallet("wallet-1");
  assert.equal((await client.snapshot()).activity[0].status, "completed");
});

test("unknown daemon fees are marked unavailable and quoted submission fees remain estimates", async () => {
  const rows = mergeActivity({
    payments: [
      {
        paymentHash: HASH,
        amountSats: 10000,
        status: "COMPLETED",
        direction: "INCOMING",
        createdAt: NOW,
      },
    ],
    invoices: [
      {
        paymentHash: "other",
        amountSats: 5000,
        status: "PAID",
        createdAt: NOW,
      },
    ],
  });
  assert.ok(rows.every((row) => row.feeKnown === false));
  const { client } = fixture({
    "/invoice/pay-safe": { status: "COMPLETED", paymentHash: HASH },
  });
  const result = await client.send(
    await client.prepareSend({ request: INVOICE }),
  );
  assert.equal(result.feeEstimated, true);
  assert.equal((await client.snapshot()).activity[0].feeEstimated, true);
  const journal = fixture({
    "/api/wallets/wallet-1/activity": [
      {
        id: "submission:old",
        amountSats: 100,
        feeSats: 0,
        feeKnown: false,
        feeEstimated: true,
        status: "pending",
        timestamp: NOW,
        reference: "old",
      },
    ],
  });
  const old = (await journal.client.snapshot()).activity[0];
  assert.equal(old.feeKnown, false);
  assert.equal(old.feeEstimated, true);
});

test("embedded mode dispatches directly to engine and never invokes host fetch", async () => {
  const { EmbeddedWalletClient } = await import("../src/index.js");
  const engineCalls = [];
  const fixtureClient = fixture();
  let closes = 0;
  const runtime = {
    async request(command) {
      engineCalls.push(command);
      const envelope = await fixtureClient.client._fetch(
        "http://fixture" + command.path,
        {
          method: command.method,
          ...(command.body === undefined
            ? {}
            : { body: JSON.stringify(command.body) }),
        },
      );
      const payload = await envelope.json();
      if (!payload.ok)
        throw Object.assign(new Error(payload.error.message), payload.error);
      return payload.result;
    },
    async close() {
      closes++;
    },
  };
  const client = new EmbeddedWalletClient({ runtime, walletId: "wallet-1" });
  client._now = () => NOW;
  client._fetch = () => {
    throw new Error("HTTP MUST NOT BE USED");
  };
  assert.equal(client.connection.url, "embedded:");
  assert.equal(client.connection.token, "");
  assert.equal(client.demo, false);
  const snapshot = await client.snapshot();
  assert.equal(snapshot.wallet.id, "wallet-1");
  const review = await client.prepareSend({ request: INVOICE });
  assert.equal((await client.send(review)).status, "completed");
  const payment = engineCalls.find((call) =>
    call.path.endsWith("/invoice/pay-safe"),
  );
  assert.equal(payment.body.maxFeeSats, review.feeSats);
  assert.ok(!engineCalls.some((call) => "headers" in call || "token" in call));
  await client.close();
  await client.close();
  assert.equal(closes, 1);
  await assert.rejects(client.snapshot(), { code: "ENGINE_CLOSED" });
});

test("embedded engine error preserves uncertain payment semantics and never falls back to host", async () => {
  const { EmbeddedWalletClient } = await import("../src/index.js");
  const backing = fixture();
  let submits = 0;
  const client = new EmbeddedWalletClient({
    walletId: "wallet-1",
    runtime: {
      async request(command) {
        if (command.path.endsWith("/invoice/pay-safe")) {
          submits++;
          throw new Error("Worker disconnected");
        }
        const response = await backing.client._fetch(
          "http://fixture" + command.path,
          {
            method: command.method,
            ...(command.body === undefined
              ? {}
              : { body: JSON.stringify(command.body) }),
          },
        );
        return (await response.json()).result;
      },
    },
  });
  client._now = () => NOW;
  const review = await client.prepareSend({ request: INVOICE });
  assert.equal((await client.send(review)).status, "uncertain");
  await assert.rejects(client.send(review), { code: "INVALID_REVIEW" });
  assert.equal(submits, 1);
});

test("embedded engine errors retain structured refusal codes across worker RPC", async () => {
  const { EmbeddedWalletClient } = await import("../src/index.js");
  const client = new EmbeddedWalletClient({
    runtime: {
      async request() {
        throw {
          message: "Wallet is locked",
          code: "WALLET_LOCKED",
          status: 423,
        };
      },
    },
  });
  await assert.rejects(client.listWallets(), {
    code: "WALLET_LOCKED",
    status: 423,
  });
  assert.throws(() => new EmbeddedWalletClient({ runtime: {} }), {
    code: "ENGINE_REQUIRED",
  });
});

test("failed embedded durable shutdown remains retryable without unlocking financial commands", async () => {
  const { EmbeddedWalletClient } = await import("../src/index.js");
  let attempts = 0;
  const client = new EmbeddedWalletClient({
    runtime: {
      request: () => [],
      close: async () => {
        attempts++;
        if (attempts === 1) throw new Error("Durable flush unavailable");
      },
    },
  });
  await assert.rejects(client.close(), /Durable flush unavailable/);
  await assert.rejects(client.listWallets(), { code: "ENGINE_CLOSED" });
  await client.close();
  await client.close();
  assert.equal(attempts, 2);
});

test("host and embedded tracking follow exact address receipts through partial, pending and confirmed payment", async () => {
  for (const makeClient of [fixture, embeddedFixture]) {
    const tx1 = "12".repeat(32);
    const tx2 = "34".repeat(32);
    let transactions = [];
    const { client, calls } = makeClient({
      "/receive/onchain": (_body, query) => {
        assert.equal(new URLSearchParams(query).get("address"), ADDRESS);
        return { address: ADDRESS, transactions };
      },
      // The wallet-net amount can include other addresses and fees. Tracking
      // must not use this tempting but unrelated value or its timestamp.
      "/transactions": [
        {
          txid: tx1,
          type: "received",
          address: ADDRESS,
          valueSats: 10000,
          confirmed: true,
          timestamp: NOW,
        },
      ],
    });
    const request = await client.receive(
      await client.quoteReceive({ amountSats: 10000 }),
    );
    const before = calls.length;
    assert.equal((await client.getReceiveStatus(request)).phase, "waiting");
    transactions = [
      { txid: tx1, amountSats: 6000, confirmed: false, height: 0 },
    ];
    let status = await client.getReceiveStatus(request);
    assert.equal(status.phase, "partial");
    assert.equal(status.receivedSats, 6000);
    assert.equal(status.confirmedSats, 0);
    transactions.push({
      txid: tx2,
      amountSats: 4000,
      confirmed: false,
      height: -1,
    });
    status = await client.getReceiveStatus(request);
    assert.equal(status.phase, "pending");
    assert.equal(status.receivedSats, 10000);
    assert.equal(status.pendingSats, 10000);
    assert.equal(status.method, "bitcoin");
    transactions[0] = { ...transactions[0], confirmed: true, height: 102 };
    status = await client.getReceiveStatus(request);
    assert.equal(status.phase, "pending");
    assert.equal(status.confirmedSats, 6000);
    assert.equal(status.pendingSats, 4000);
    transactions[1] = { ...transactions[1], confirmed: true, height: 103 };
    // Duplicate history rows are counted once, including repeated outputs
    // that the engine has already summed into the same transaction amount.
    transactions.push({ ...transactions[1] });
    status = await client.getReceiveStatus(request);
    assert.equal(status.phase, "completed");
    assert.equal(status.receivedSats, 10000);
    assert.equal(status.confirmedSats, 10000);
    assert.equal(status.pendingSats, 0);
    assert.deepEqual(status.txids, [tx1, tx2]);
    assert.equal(status.activityId, `transaction:${tx1}`);
    assert.ok(calls.slice(before).every((call) => call.method === "GET"));
    assert.ok(
      calls
        .slice(before)
        .every((call) =>
          [
            "/payments",
            "/invoices",
            "/receive/requests",
            "/receive/onchain",
            // A request carrying a direct-funding offer also asks whether the
            // offer paid it (wallet-core #38).
            "/direct-funding/received",
            "/channels",
          ].includes(call.path),
        ),
    );
  }
});

test("a request paid by direct funding is pending while the splice locks, completed once it has, and stays completed (wallet-core #38)", async () => {
  const receiptHash = "5e".repeat(32);
  const oldFunding = "aa".repeat(32);
  const splice = "0d".repeat(32);
  const store = memoryStore();
  let received = [];
  let channels = [{ ...channel, fundingTxid: oldFunding }];
  const routes = {
    "/direct-funding/request": {
      request: encodeFundingEnvelope({
        nodeId: PK,
        expiresAt: NOW + 600000,
        amountSats: 10000,
        receiptHash,
      }),
      expiresAt: NOW + 600000,
    },
    "/direct-funding/received": () => received,
    "/channels": () => channels,
  };
  const first = fixture(routes, { store });
  const request = await first.client.receive(
    await first.client.quoteReceive({ amountSats: 10000 }),
  );
  assert.equal((await first.client.getReceiveStatus(request)).phase, "waiting");

  received = [
    {
      receiptHash,
      requestId: "11".repeat(16),
      offerId: "22".repeat(16),
      fundingTxid: splice,
      channelId: "33".repeat(32),
      splice: true,
      amountSat: "10000",
      status: "PAID",
      paidAt: NOW,
      updatedAt: NOW,
    },
  ];
  channels = [{ ...channel, fundingTxid: oldFunding, pendingSpliceTxid: splice }];
  const paidFrom = first.calls.length;
  let status = await first.client.getReceiveStatus(request);
  assert.deepEqual(
    [status.phase, status.method, status.receivedSats, status.pendingSats, status.fundingTxid],
    ["pending", "direct-funding", 10000, 10000, splice],
  );
  let row = (await first.client.snapshot()).activity.find(
    (entry) => entry.paymentHash === request.paymentHash,
  );
  assert.deepEqual([row.kind, row.status, row.amountSats], ["received", "pending", 10000]);
  assert.equal(row.txid, undefined, "the splice is not one of the wallet's own transactions");

  channels = [{ ...channel, fundingTxid: splice, previousFundingTxids: [oldFunding] }];
  status = await first.client.getReceiveStatus(request);
  assert.deepEqual(
    [status.phase, status.confirmedSats, status.pendingSats],
    ["completed", 10000, 0],
  );
  row = (await first.client.snapshot()).activity.find(
    (entry) => entry.paymentHash === request.paymentHash,
  );
  assert.deepEqual(
    [row.kind, row.title, row.status, row.amountSats, row.receiveStatus.method],
    ["received", "Payment received", "completed", 10000, "direct-funding"],
  );
  assert.ok(
    !first.calls.slice(paidFrom).some((c) => c.path === "/receive/onchain"),
    "an address the payment never touched is not asked about",
  );

  // The engine forgets the payment and the channel closes: what the wallet
  // already showed stays, and as what it was.
  const forgetful = {
    ...routes,
    "GET /receive/requests": { requests: first.storedRequests },
    "/direct-funding/received": [],
    "/channels": [],
  };
  for (const relaunch of [
    fixture(forgetful, { store }),
    embeddedFixture(forgetful, { store }),
  ]) {
    const again = (await relaunch.client.snapshot()).activity.find(
      (entry) => entry.paymentHash === request.paymentHash,
    );
    assert.deepEqual(
      [again.kind, again.status, again.amountSats, again.receiveStatus.method],
      ["received", "completed", 10000, "direct-funding"],
    );
    status = await relaunch.client.getReceiveStatus(request);
    assert.deepEqual([status.phase, status.method], ["completed", "direct-funding"]);
  }
});

test("a reverted direct-funding payment, or one to some other request, does not count", async () => {
  const receiptHash = "5e".repeat(32);
  const splice = "0d".repeat(32);
  let received = [];
  const { client } = fixture({
    "/direct-funding/request": {
      request: encodeFundingEnvelope({
        nodeId: PK,
        expiresAt: NOW + 600000,
        amountSats: 10000,
        receiptHash,
      }),
      expiresAt: NOW + 600000,
    },
    "/direct-funding/received": () => received,
    "/channels": [{ ...channel, fundingTxid: splice }],
  });
  const request = await client.receive(
    await client.quoteReceive({ amountSats: 10000 }),
  );
  const paid = {
    receiptHash,
    fundingTxid: splice,
    amountSat: "10000",
    status: "PAID",
  };
  received = [{ ...paid, status: "REVERTED" }];
  assert.equal((await client.getReceiveStatus(request)).phase, "waiting");
  received = [{ ...paid, receiptHash: "77".repeat(32) }];
  assert.equal((await client.getReceiveStatus(request)).phase, "waiting");
  received = [{ ...paid, fundingTxid: "not a txid" }];
  assert.equal((await client.getReceiveStatus(request)).phase, "waiting");
  received = [paid];
  assert.equal((await client.getReceiveStatus(request)).phase, "completed");
});

// A request with a direct-funding offer, and the engine's record of a payment
// against it (wallet-core #38).
const DF_RECEIPT = "5e".repeat(32);
const DF_OLD_FUNDING = "aa".repeat(32);
const DF_SPLICE = "0d".repeat(32);
const dfOffer = (extra = {}) => ({
  request: encodeFundingEnvelope({
    nodeId: PK,
    expiresAt: NOW + 600000,
    amountSats: 10000,
    receiptHash: DF_RECEIPT,
    ...extra,
  }),
  expiresAt: NOW + 600000,
});
const dfPaid = (extra = {}) => ({
  receiptHash: DF_RECEIPT,
  requestId: "11".repeat(16),
  offerId: "22".repeat(16),
  fundingTxid: DF_SPLICE,
  channelId: "33".repeat(32),
  splice: true,
  amountSat: "10000",
  status: "PAID",
  paidAt: NOW,
  updatedAt: NOW,
  ...extra,
});
const dfLocked = [
  { ...channel, fundingTxid: DF_SPLICE, previousFundingTxids: [DF_OLD_FUNDING] },
];

test("a direct-funding payment reverted while pending gives the request back, and its address is watched again", async () => {
  let received = [];
  let channels = [{ ...channel, fundingTxid: DF_OLD_FUNDING }];
  let onchain = { address: ADDRESS, receivedSats: 0, confirmedSats: 0, transactions: [] };
  const f = fixture({
    "/direct-funding/request": dfOffer(),
    "/direct-funding/received": () => received,
    "/channels": () => channels,
    "/receive/onchain": () => onchain,
  });
  const request = await f.client.receive(
    await f.client.quoteReceive({ amountSats: 10000 }),
  );
  const rowOf = async () =>
    (await f.client.snapshot()).activity.find(
      (entry) => entry.paymentHash === request.paymentHash,
    );
  received = [dfPaid()];
  channels = [{ ...channel, fundingTxid: DF_OLD_FUNDING, pendingSpliceTxid: DF_SPLICE }];
  let row = await rowOf();
  assert.deepEqual([row.kind, row.status, row.receiveStatus.method], ["received", "pending", "direct-funding"]);

  received = [dfPaid({ status: "REVERTED" })];
  channels = [{ ...channel, fundingTxid: DF_OLD_FUNDING }];
  f.setNow(NOW + 60000);
  row = await rowOf();
  assert.deepEqual([row.kind, row.title], ["request", "Payment request"]);

  // The payer pays the address instead.
  onchain = {
    address: ADDRESS,
    receivedSats: 10000,
    confirmedSats: 10000,
    transactions: [{ txid: "ee".repeat(32), amountSats: 10000, confirmed: true }],
  };
  f.setNow(NOW + 120000);
  row = await rowOf();
  assert.deepEqual(
    [row.kind, row.status, row.amountSats, row.receiveStatus.method],
    ["received", "completed", 10000, "bitcoin"],
  );
});

test("a direct-funding open is not completed by a disconnect, or a close, before it locks (wallet-core #40)", async () => {
  const opened = (state, extra = {}) => [
    { ...channel, fundingTxid: DF_OLD_FUNDING },
    { ...channel, channelId: "opened", htlcUsable: false, fundingTxid: DF_SPLICE, state, ...extra },
  ];
  let channels = opened("AWAITING_CHANNEL_READY");
  const routes = {
    "/direct-funding/request": dfOffer(),
    "/direct-funding/received": [dfPaid({ splice: false })],
    "/channels": () => channels,
  };
  const f = fixture(routes);
  const request = await f.client.receive(
    await f.client.quoteReceive({ amountSats: 10000 }),
  );
  const seenBy = async (client) => {
    const row = (await client.snapshot()).activity.find(
      (entry) => entry.paymentHash === request.paymentHash,
    );
    const status = await client.getReceiveStatus(request);
    return [row.status, status.phase, status.method];
  };
  const seen = () => seenBy(f.client);
  assert.deepEqual(await seen(), ["pending", "pending", "direct-funding"]);

  // A disconnect, or a restart, puts the channel in AWAITING_REESTABLISH
  // whatever state it was in, which the engine may or may not report. A
  // channel can fail or close before its funding locks too.
  for (const [state, extra] of [
    ["AWAITING_REESTABLISH", { preReestablishState: "AWAITING_CHANNEL_READY" }],
    ["AWAITING_REESTABLISH", {}],
    ["ERRORED", {}],
    ["FORCE_CLOSED", {}],
    ["CLOSED", {}],
  ]) {
    channels = opened(state, extra);
    assert.deepEqual(await seen(), ["pending", "pending", "direct-funding"], state);
  }

  // The peer comes back and the open goes on: nothing above was kept.
  channels = opened("AWAITING_CHANNEL_READY");
  assert.deepEqual(await seen(), ["pending", "pending", "direct-funding"]);

  channels = opened("NORMAL");
  assert.deepEqual(await seen(), ["completed", "completed", "direct-funding"]);
  channels = opened("AWAITING_REESTABLISH");
  assert.deepEqual(await seen(), ["completed", "completed", "direct-funding"]);

  // An app that keeps no ledger, as Chicory does, sees every channel
  // disconnected after a restart. The state the engine reports from before
  // says the open locked, and so does a channel that has spliced since.
  const relaunch = (state) => {
    channels = state;
    return fixture({ ...routes, "GET /receive/requests": { requests: f.storedRequests } });
  };
  for (const restarted of [
    opened("AWAITING_REESTABLISH", { preReestablishState: "NORMAL" }),
    opened("AWAITING_REESTABLISH", { pendingSpliceTxid: "77".repeat(32) }),
  ])
    assert.deepEqual(
      await seenBy(relaunch(restarted).client),
      ["completed", "completed", "direct-funding"],
      JSON.stringify(restarted[1]),
    );
  assert.deepEqual(
    await seenBy(relaunch(opened("AWAITING_REESTABLISH")).client),
    ["pending", "pending", "direct-funding"],
    "an engine that does not say stays pending until the peer is back",
  );
});

test("an engine's record of the lock keeps a direct-funding payment completed through a disconnect or a close (beignet #1899)", async () => {
  // The engine (beignet 0.36.0+) records the fundings a channel locked, kept
  // through close.
  const opened = (state, extra = {}) => [
    { ...channel, fundingTxid: DF_OLD_FUNDING },
    { ...channel, channelId: "opened", htlcUsable: false, fundingTxid: DF_SPLICE, state, ...extra },
  ];
  let channels = opened("AWAITING_CHANNEL_READY");
  let received = [dfPaid({ splice: false })];
  const routes = {
    "/direct-funding/request": dfOffer(),
    "/direct-funding/received": () => received,
    "/channels": () => channels,
  };
  const f = fixture(routes);
  const request = await f.client.receive(
    await f.client.quoteReceive({ amountSats: 10000 }),
  );
  const seenBy = async (client) => {
    const row = (await client.snapshot()).activity.find(
      (entry) => entry.paymentHash === request.paymentHash,
    );
    const status = await client.getReceiveStatus(request);
    return [row.status, status.phase];
  };
  // A lock record for some other funding says nothing about this one.
  channels = opened("AWAITING_CHANNEL_READY", { lockedFundingTxids: ["77".repeat(32)] });
  assert.deepEqual(await seenBy(f.client), ["pending", "pending"]);

  // Each of these read as pending from the state alone (wallet-core #40):
  // with the funding listed as locked, each is completed.
  for (const [state, extra] of [
    ["AWAITING_REESTABLISH", {}],
    ["FORCE_CLOSED", {}],
    ["CLOSED", {}],
    ["ERRORED", {}],
  ]) {
    channels = opened(state, { ...extra, lockedFundingTxids: [DF_SPLICE] });
    const relaunched = fixture({
      ...routes,
      "GET /receive/requests": { requests: f.storedRequests },
    });
    assert.deepEqual(await seenBy(relaunched.client), ["completed", "completed"], state);
  }

  // A funding the channel lists as locked counts even where the channel no
  // longer runs on it and names it nowhere else.
  channels = [
    { ...channel, fundingTxid: DF_OLD_FUNDING },
    { ...channel, channelId: "moved", fundingTxid: "88".repeat(32), state: "CLOSED", lockedFundingTxids: [DF_SPLICE] },
  ];
  const moved = fixture({
    ...routes,
    "GET /receive/requests": { requests: f.storedRequests },
  });
  assert.deepEqual(await seenBy(moved.client), ["completed", "completed"]);

  // The channel is gone from the list. The engine drops a channel only when
  // it voids or abandons it, and a zero-conf open the payer double-spent locks
  // first: its record keeps lockedAt for money that never arrived, so that
  // alone is not a completed payment.
  channels = [{ ...channel, fundingTxid: DF_OLD_FUNDING }];
  received = [dfPaid({ splice: false, lockedAt: NOW })];
  const gone = fixture({
    ...routes,
    "GET /receive/requests": { requests: f.storedRequests },
  });
  assert.deepEqual(await seenBy(gone.client), ["pending", "pending"]);
  // A reverted payment stays out, lockedAt or not.
  received = [dfPaid({ splice: false, status: "REVERTED", lockedAt: NOW })];
  const reverted = fixture({
    ...routes,
    "GET /receive/requests": { requests: f.storedRequests },
  });
  const status = await reverted.client.getReceiveStatus(request);
  assert.notEqual(status.method, "direct-funding");
});

test("a direct-funding splice that locked stays completed across a restart with no ledger (wallet-core #42)", async () => {
  let channels = dfLocked;
  const routes = {
    "/direct-funding/request": dfOffer(),
    "/direct-funding/received": [dfPaid()],
    "/channels": () => channels,
  };
  const f = fixture(routes);
  const request = await f.client.receive(
    await f.client.quoteReceive({ amountSats: 10000 }),
  );
  assert.equal((await f.client.getReceiveStatus(request)).phase, "completed");
  // The splice was adopted, so the channel names the funding it retired.
  channels = [{ ...dfLocked[0], state: "AWAITING_REESTABLISH" }];
  const relaunched = fixture({
    ...routes,
    "GET /receive/requests": { requests: f.storedRequests },
  });
  const status = await relaunched.client.getReceiveStatus(request);
  assert.deepEqual([status.phase, status.method], ["completed", "direct-funding"]);
});

test("a direct-funding receipt survives a failed read, whichever route fails", async () => {
  let received = () => [dfPaid()];
  let channels = () => [{ ...channel, fundingTxid: DF_OLD_FUNDING, pendingSpliceTxid: DF_SPLICE }];
  const f = fixture({
    "/direct-funding/request": dfOffer(),
    "/direct-funding/received": () => received(),
    "/channels": () => channels(),
  });
  const request = await f.client.receive(
    await f.client.quoteReceive({ amountSats: 10000 }),
  );
  assert.equal((await f.client.getReceiveStatus(request)).phase, "pending");
  received = () => new Error("transient");
  assert.equal((await f.client.getReceiveStatus(request)).phase, "pending");
  received = () => [dfPaid()];
  channels = () => new Error("transient");
  assert.equal((await f.client.getReceiveStatus(request)).phase, "pending");

  channels = () => dfLocked;
  assert.equal((await f.client.getReceiveStatus(request)).phase, "completed");
  received = () => new Error("transient");
  assert.equal((await f.client.getReceiveStatus(request)).phase, "completed");
  received = () => [dfPaid()];
  channels = () => new Error("transient");
  assert.equal((await f.client.getReceiveStatus(request)).phase, "completed");

  // The channel then moves on before any refresh saved the receipt.
  channels = () => [{ ...channel, fundingTxid: "bb".repeat(32) }];
  const row = (await f.client.snapshot()).activity.find(
    (entry) => entry.paymentHash === request.paymentHash,
  );
  assert.deepEqual(
    [row.kind, row.status, row.amountSats, row.receiveStatus.method],
    ["received", "completed", 10000, "direct-funding"],
  );
});

test("a request paid both by direct funding and over Lightning keeps both receipts", async () => {
  const store = memoryStore();
  let payments = [];
  let invoices = [];
  const routes = {
    "/direct-funding/request": dfOffer(),
    "/direct-funding/received": [dfPaid()],
    "/channels": dfLocked,
    "/payments": () => payments,
    "/invoices": () => invoices,
  };
  const f = fixture(routes, { store });
  const request = await f.client.receive(
    await f.client.quoteReceive({ amountSats: 10000 }),
  );
  await f.client.snapshot();
  payments = [
    {
      paymentHash: request.paymentHash,
      direction: "INCOMING",
      amountSats: 9990,
      status: "COMPLETED",
      createdAt: NOW,
      completedAt: NOW,
    },
  ];
  invoices = [
    {
      paymentHash: request.paymentHash,
      status: "PAID",
      amountSats: 10000,
      createdAt: NOW,
      expiry: 600,
      bolt11: request.bolt11,
    },
  ];
  const receipts = (activity) =>
    activity
      .filter((row) => row.kind === "received")
      .map((row) => [row.amountSats, row.status, row.receiveStatus?.method ?? null])
      .sort((a, b) => a[0] - b[0]);
  const both = [
    [9990, "completed", "lightning"],
    [10000, "completed", "direct-funding"],
  ];
  assert.deepEqual(receipts((await f.client.snapshot()).activity), both);
  assert.deepEqual(receipts((await f.client.snapshot()).activity), both);

  // And after a relaunch with an engine that forgot the direct funding.
  const relaunch = fixture(
    {
      ...routes,
      "GET /receive/requests": { requests: f.storedRequests },
      "/direct-funding/received": [],
      "/channels": [],
    },
    { store },
  );
  assert.deepEqual(receipts((await relaunch.client.snapshot()).activity), both);
});

test("a direct-funding payment of no known amount is never shown as 0", async () => {
  const OPEN = bech32Encode("lnbc", new Array(111).fill(0));
  const store = memoryStore();
  const f = fixture(
    {
      "/direct-funding/request": dfOffer({ amountSats: null }),
      "/direct-funding/received": [dfPaid({ amountSat: undefined })],
      "/channels": dfLocked,
      "/invoice/decode": () => ({
        paymentHash: HASH,
        amountSats: null,
        description: "",
        timestamp: NOW / 1000,
        expiry: 600,
      }),
      "/invoice/create": { bolt11: OPEN, paymentHash: HASH, amountSats: null, createdAt: NOW, expiry: 600 },
      "/jit/invoice": {
        bolt11: OPEN,
        paymentHash: HASH,
        amountSats: null,
        createdAt: NOW,
        expiry: 600,
        flatFeeSat: 0,
        feePpm: 0,
      },
    },
    { store },
  );
  const request = await f.client.receive(await f.client.quoteReceive({}));
  const row = (await f.client.snapshot()).activity.find(
    (entry) => entry.paymentHash === request.paymentHash,
  );
  assert.equal(row.kind, "request");
  assert.ok(
    !(store.saved["wallet-1"] ?? []).some((entry) => entry.paymentHash === request.paymentHash),
  );
});

test("direct-funding receipts are read only where they can matter", async () => {
  const missing = {
    response: {
      ok: false,
      status: 404,
      json: async () => ({ ok: false, error: { code: "NOT_FOUND", message: "Unknown route" } }),
    },
  };
  const reads = (calls, from) =>
    calls.slice(from).filter((c) => c.path === "/direct-funding/received").length;

  // No saved request carries an offer: the route is never read.
  const plain = fixture({ "/direct-funding/received": () => assert.fail("read") });
  await plain.client.receive(await plain.client.quoteReceive({ amountSats: 10000 }));
  await plain.client.snapshot();
  await plain.client.snapshot();

  // An engine without the route is asked once.
  const old = fixture({ "/direct-funding/request": dfOffer(), "/direct-funding/received": missing });
  const request = await old.client.receive(
    await old.client.quoteReceive({ amountSats: 10000 }),
  );
  assert.equal((await old.client.getReceiveStatus(request)).phase, "waiting");
  const from = old.calls.length;
  await old.client.getReceiveStatus(request);
  await old.client.snapshot();
  assert.equal(reads(old.calls, from), 0);

  // An engine upgraded under an open client is asked again in time.
  old.setNow(NOW + 600001);
  const upgraded = old.calls.length;
  await old.client.getReceiveStatus(request);
  assert.equal(reads(old.calls, upgraded), 1);

  // The channels are read for a request poll only when the engine has a
  // payment for it.
  const current = fixture({ "/direct-funding/request": dfOffer(), "/direct-funding/received": [] });
  const waiting = await current.client.receive(
    await current.client.quoteReceive({ amountSats: 10000 }),
  );
  const before = current.calls.length;
  await current.client.getReceiveStatus(waiting);
  assert.ok(!current.calls.slice(before).some((c) => c.path === "/channels"));

  // A relaunched client reads the route with the rest of its first refresh,
  // not after the saved requests come back.
  let release;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  let registryPending = false;
  let readEarly = false;
  const relaunch = fixture({
    "GET /receive/requests": async () => {
      registryPending = true;
      await gate;
      registryPending = false;
      return { requests: current.storedRequests };
    },
    "/direct-funding/received": () => {
      readEarly = registryPending;
      release();
      return [];
    },
  });
  setTimeout(release, 50);
  await relaunch.client.snapshot();
  assert.ok(readEarly);
});

test("a pending direct-funding payment the engine stops listing stands, and its address is watched again", async () => {
  let received = [dfPaid()];
  let onchain = { address: ADDRESS, receivedSats: 0, confirmedSats: 0, transactions: [] };
  const f = fixture({
    "/direct-funding/request": dfOffer(),
    "/direct-funding/received": () => received,
    "/channels": [{ ...channel, fundingTxid: DF_OLD_FUNDING, pendingSpliceTxid: DF_SPLICE }],
    "/receive/onchain": () => onchain,
  });
  const request = await f.client.receive(
    await f.client.quoteReceive({ amountSats: 10000 }),
  );
  const rowOf = async () =>
    (await f.client.snapshot()).activity.find(
      (entry) => entry.paymentHash === request.paymentHash,
    );
  let row = await rowOf();
  assert.deepEqual([row.status, row.receiveStatus.method], ["pending", "direct-funding"]);

  received = [];
  f.setNow(NOW + 60000);
  const from = f.calls.length;
  row = await rowOf();
  assert.deepEqual([row.kind, row.status, row.receiveStatus.method], ["received", "pending", "direct-funding"]);
  assert.equal((await f.client.getReceiveStatus(request)).method, "direct-funding");
  assert.ok(f.calls.slice(from).some((c) => c.path === "/receive/onchain"));

  onchain = {
    address: ADDRESS,
    receivedSats: 10000,
    confirmedSats: 10000,
    transactions: [{ txid: "ee".repeat(32), amountSats: 10000, confirmed: true }],
  };
  f.setNow(NOW + 120000);
  row = await rowOf();
  assert.deepEqual(
    [row.kind, row.status, row.receiveStatus.method],
    ["received", "completed", "bitcoin"],
  );
});

test("a pending direct-funding payment the engine stops listing stands on a shared address too", async () => {
  let received = [dfPaid()];
  const f = fixture({
    "/direct-funding/request": dfOffer(),
    "/direct-funding/received": () => received,
    "/channels": [{ ...channel, fundingTxid: DF_OLD_FUNDING, pendingSpliceTxid: DF_SPLICE }],
  });
  const base = await f.client.receive(
    await f.client.quoteReceive({ amountSats: 10000 }),
  );
  const shared = { ...base, bitcoinTracking: "ambiguous", createdAt: NOW };
  f.storedRequests.length = 0;
  f.storedRequests.push(shared, {
    ...base,
    uri: base.uri.replace(/bgnq=[^&]+/, `bgnq=${dfOffer({ receiptHash: "99".repeat(32) }).request}`),
    paymentHash: "b2".repeat(32),
    bitcoinTracking: "ambiguous",
    createdAt: NOW,
  });
  await f.client.snapshot();
  assert.equal((await f.client.getReceiveStatus(shared)).phase, "pending");
  received = [];
  const status = await f.client.getReceiveStatus(shared);
  assert.deepEqual([status.phase, status.method], ["pending", "direct-funding"]);
});

test("receive tracking requires exact paid Lightning proof and accepts its net amount after JIT fees", async () => {
  let payments = [
    {
      paymentHash: "ef".repeat(32),
      direction: "INCOMING",
      status: "COMPLETED",
      amountSats: 10000,
      createdAt: NOW,
    },
  ];
  let invoiceStatus = "PENDING";
  const { client } = embeddedFixture({
    "/payments": () => payments,
    "/invoices": () => [
      {
        paymentHash: HASH,
        status: invoiceStatus,
        amountSats: 10000,
        createdAt: NOW / 1000,
        expiry: 600,
      },
    ],
  });
  const request = await client.receive(
    await client.quoteReceive({ amountSats: 10000 }),
  );
  assert.equal(
    (await client.getReceiveStatus(request)).phase,
    "waiting",
    "same amount and time do not match another hash",
  );
  payments = [
    {
      paymentHash: HASH,
      direction: "INCOMING",
      status: "PENDING",
      amountSats: 9988,
      feeSats: 12,
      createdAt: NOW,
    },
  ];
  assert.equal(
    (await client.getReceiveStatus(request)).phase,
    "waiting",
    "a pending invoice is not a receipt",
  );
  invoiceStatus = "PAID";
  const paid = await client.getReceiveStatus(request);
  assert.equal(paid.phase, "completed");
  assert.equal(paid.method, "lightning");
  assert.equal(paid.receivedSats, 9988);
  assert.equal(paid.confirmedSats, 9988);
  assert.equal(paid.pendingSats, 0);
  assert.equal(paid.paymentHash, request.paymentHash);
  assert.deepEqual(paid.txids, []);
  payments[0] = { ...payments[0], direction: "OUTGOING", status: "COMPLETED" };
  assert.equal(
    (await client.getReceiveStatus(request)).phase,
    "waiting",
    "an outgoing payment is not receipt evidence",
  );
});

test("amountless address tracking waits for confirmation and observed replacement can remove pending funds", async () => {
  const txid = "56".repeat(32);
  let transactions = [{ txid, amountSats: 10000, confirmed: false }];
  const { client } = fixture({
    "/receive/onchain": () => ({ address: ADDRESS, transactions }),
  });
  const request = {
    address: ADDRESS,
    paymentHash: HASH,
    amountSats: null,
    demo: false,
  };
  assert.equal((await client.getReceiveStatus(request)).phase, "pending");
  transactions = [];
  assert.equal((await client.getReceiveStatus(request)).phase, "waiting");
  transactions = [{ txid, amountSats: 10000, confirmed: true }];
  assert.equal((await client.getReceiveStatus(request)).phase, "completed");
});

test("settled Lightning tracking returns without querying unavailable Bitcoin tracking", async () => {
  for (const makeClient of [fixture, embeddedFixture]) {
    const { client, calls } = makeClient({
      "/payments": [
        {
          paymentHash: HASH.toUpperCase(),
          direction: "INCOMING",
          status: "PENDING",
          amountSats: 9988,
          feeSats: 12,
          createdAt: NOW,
        },
      ],
      "/invoices": [
        {
          paymentHash: HASH,
          status: "PAID",
          amountSats: 10000,
          createdAt: NOW / 1000,
          expiry: 600,
        },
      ],
      "/receive/onchain": () => {
        throw new Error("Bitcoin server unavailable");
      },
    });
    const status = await client.getReceiveStatus({
      address: ADDRESS,
      paymentHash: HASH,
      amountSats: 10000,
      demo: false,
    });
    assert.equal(status.phase, "completed");
    assert.equal(status.method, "lightning");
    assert.equal(
      status.receivedSats,
      9988,
      "case-normalized hash retains actual receipt amount",
    );
    assert.ok(!calls.some((call) => call.path === "/receive/onchain"));
  }
});

test("missing, malformed or conflicting exact receipt data never becomes waiting or completed", async () => {
  const txid = "78".repeat(32);
  const request = {
    address: ADDRESS,
    paymentHash: HASH,
    amountSats: 10000,
    demo: false,
  };
  for (const response of [
    {},
    { address: "another-address", transactions: [] },
    {
      address: ADDRESS,
      transactions: [{ txid, amountSats: -1, confirmed: true }],
    },
    {
      address: ADDRESS,
      transactions: [{ txid, amountSats: 0.5, confirmed: true }],
    },
    {
      address: ADDRESS,
      transactions: [{ txid, amountSats: 10000, confirmed: "true" }],
    },
    {
      address: ADDRESS,
      transactions: [{ txid: "invalid", amountSats: 10000, confirmed: true }],
    },
    {
      address: ADDRESS,
      transactions: [
        { txid, amountSats: 10000, confirmed: true },
        { txid, amountSats: 10000, confirmed: false },
      ],
    },
    {
      address: ADDRESS,
      transactions: [
        { txid, amountSats: 10000, confirmed: true },
        { txid, amountSats: 20000, confirmed: true },
      ],
    },
  ]) {
    const { client } = fixture({ "/receive/onchain": response });
    await assert.rejects(client.getReceiveStatus(request), {
      code: "INVALID_RESPONSE",
    });
  }
  const { client } = fixture({ "/receive/onchain": new Error("disconnected") });
  await assert.rejects(client.getReceiveStatus(request), {
    code: "NETWORK_ERROR",
  });
});

test("receive tracking discards late results after wallet selection changes", async () => {
  let complete;
  let queried;
  const started = new Promise((resolve) => {
    queried = resolve;
  });
  const response = new Promise((resolve) => {
    complete = resolve;
  });
  const { client } = embeddedFixture({
    "/receive/onchain": () => {
      queried();
      return response;
    },
  });
  const request = {
    address: ADDRESS,
    paymentHash: HASH,
    amountSats: 10000,
    demo: false,
  };
  const pending = client.getReceiveStatus(request);
  await started;
  client.selectWallet("wallet-2");
  complete({
    address: ADDRESS,
    transactions: [
      { txid: "90".repeat(32), amountSats: 10000, confirmed: true },
    ],
  });
  await assert.rejects(pending, { code: "WALLET_CHANGED" });
});

test("preview receive tracking stays isolated and never accepts a real request", async () => {
  const client = new DemoWalletClient();
  const request = await client.receive(
    await client.quoteReceive({ amountSats: 10000 }),
  );
  assert.deepEqual(await client.getReceiveStatus(request), {
    phase: "waiting",
    receivedSats: 0,
    confirmedSats: 0,
    pendingSats: 0,
    txids: [],
  });
  await assert.rejects(
    client.getReceiveStatus({
      address: ADDRESS,
      paymentHash: HASH,
      demo: false,
    }),
    { code: "INVALID_REQUEST" },
  );
});

test("receive saves the original unified request before exposing it and a failed save does not create another invoice", async () => {
  let finish, started;
  const began = new Promise((resolve) => {
    started = resolve;
  });
  const saved = new Promise((resolve) => {
    finish = resolve;
  });
  let original;
  const { client, calls } = fixture({
    "POST /receive/requests": ({ request }) => {
      original = request;
      started();
      return saved;
    },
  });
  const quote = await client.quoteReceive({ amountSats: 10000 });
  let exposed = false;
  const pending = client.receive(quote).then((request) => {
    exposed = true;
    return request;
  });
  await began;
  assert.equal(exposed, false);
  assert.equal(original.paymentHash, HASH);
  assert.ok(original.uri.includes(ADDRESS));
  finish({ request: { ...original, createdAt: NOW } });
  assert.equal((await pending).uri, original.uri);
  assert.equal(
    calls.filter((call) => call.path === "/invoice/create").length,
    1,
  );
  const failure = fixture({
    "POST /receive/requests": new Error("disk unavailable"),
  });
  await assert.rejects(
    failure.client.receive(
      await failure.client.quoteReceive({ amountSats: 10000 }),
    ),
    { code: "REQUEST_SAVE_FAILED" },
  );
  assert.equal(
    failure.calls.filter((call) => call.path === "/invoice/create").length,
    1,
  );
});

test("saved unified requests survive client restart and reconcile exact Bitcoin partial, pending and completed activity without duplicates", async () => {
  const issued = fixture();
  const request = await issued.client.receive(
    await issued.client.quoteReceive({
      amountSats: 10000,
      description: "Lunch",
    }),
  );
  const txid = "11".repeat(32);
  let amountSats = 4000,
    confirmed = false,
    lookups = 0;
  const restored = embeddedFixture({
    "GET /receive/requests": { requests: issued.storedRequests },
    "/payments": [
      {
        paymentHash: HASH,
        direction: "INCOMING",
        status: "PENDING",
        amountSats: 10000,
        createdAt: NOW,
      },
    ],
    "/invoices": [
      {
        paymentHash: HASH,
        bolt11: INVOICE,
        status: "EXPIRED",
        amountSats: 10000,
        createdAt: NOW / 1000 - 1000,
        expiry: 600,
      },
    ],
    "/transactions": () => [
      {
        txid,
        type: "received",
        valueSats: amountSats,
        confirmed,
        timestamp: NOW,
      },
    ],
    "/receive/onchain": () => {
      lookups++;
      return {
        address: ADDRESS,
        transactions: [{ txid, amountSats, confirmed }],
      };
    },
  });
  for (const [amount, settled, phase, status] of [
    [4000, false, "partial", "pending"],
    [10000, false, "pending", "pending"],
    [10000, true, "completed", "completed"],
  ]) {
    amountSats = amount;
    confirmed = settled;
    // The foreground status watcher refreshes the same cache used by Activity.
    await restored.client.getReceiveStatus(request);
    const snapshot = await restored.client.snapshot();
    assert.equal(snapshot.activity.length, 1);
    const row = snapshot.activity[0];
    assert.equal(row.id, `payment:${HASH}`);
    assert.equal(row.kind, "received");
    assert.equal(row.status, status);
    assert.equal(row.amountSats, amount);
    assert.equal(row.receiveStatus.phase, phase);
    assert.equal(row.receiveRequest.uri, request.uri);
    assert.equal(row.receiveRequest.legacy, undefined);
    assert.equal(row.txid, txid);
  }
  const before = lookups;
  await restored.client.snapshot();
  assert.equal(
    lookups,
    before,
    "confirmed observations are cached during normal snapshots",
  );
  const cold = fixture({
    "GET /receive/requests": { requests: issued.storedRequests },
    "/receive/onchain": {
      address: ADDRESS,
      transactions: [{ txid, amountSats: 10000, confirmed: true }],
    },
  });
  assert.equal(
    (await cold.client.snapshot()).activity[0].status,
    "completed",
    "registered request still settles after invoice pruning and client restart",
  );
});

// wallet-core #19: a wallet never shows less than it already knew.
const SENT_HASH = "cd".repeat(32);
const sentPayment = (extra = {}) => ({
  paymentHash: SENT_HASH,
  direction: "OUTGOING",
  status: "COMPLETED",
  amountSats: 90001,
  createdAt: NOW - 60000,
  completedAt: NOW - 59000,
  ...extra,
});
const paidIncoming = {
  paymentHash: HASH,
  direction: "INCOMING",
  status: "COMPLETED",
  amountSats: 10000,
  createdAt: NOW,
  completedAt: NOW + 1000,
};
const paidInvoice = {
  paymentHash: HASH,
  bolt11: INVOICE,
  status: "PAID",
  amountSats: 10000,
  createdAt: NOW / 1000,
  expiry: 600,
};
const expiredInvoice = { ...paidInvoice, status: "EXPIRED" };
function memoryStore() {
  const saved = {};
  const store = {
    saves: 0,
    saved,
    load: (walletId) => saved[walletId],
    save: (walletId, rows) => {
      saved[walletId] = rows;
      store.saves++;
    },
  };
  return store;
}

test("a completed Lightning send stays in Activity after the engine stops listing it, and a later fuller read still updates it", async () => {
  let payments = [sentPayment()];
  const { client } = fixture({ "/payments": () => payments });
  const sent = (await client.snapshot()).activity.find(
    (row) => row.id === `payment:${SENT_HASH}`,
  );
  assert.equal(sent.kind, "sent");
  assert.equal(sent.status, "completed");
  assert.equal(sent.feeKnown, false);
  payments = [];
  const kept = (await client.snapshot()).activity.find(
    (row) => row.id === `payment:${SENT_HASH}`,
  );
  assert.deepEqual(kept, sent);
  // The engine lists the payment again, now with its fee: forward moves flow.
  payments = [sentPayment({ feeSats: 12 })];
  const updated = (await client.snapshot()).activity.find(
    (row) => row.id === `payment:${SENT_HASH}`,
  );
  assert.equal(updated.feeSats, 12);
  assert.equal(updated.feeKnown, true);
  // A read that regresses the payment to pending does not move it back.
  payments = [sentPayment({ status: "PENDING", feeSats: 12 })];
  const held = (await client.snapshot()).activity.find(
    (row) => row.id === `payment:${SENT_HASH}`,
  );
  assert.equal(held.status, "completed");
  assert.equal(held.feeSats, 12);
});

test("a saved request paid over Lightning stays Payment received after the engine forgets the payment, past the status cache and in getReceiveStatus", async () => {
  let payments = [];
  let invoices = [];
  const { client, calls, setNow } = fixture({
    "/payments": () => payments,
    "/invoices": () => invoices,
  });
  const request = await client.receive(
    await client.quoteReceive({ amountSats: 10000, description: "Lunch" }),
  );
  payments = [paidIncoming];
  invoices = [paidInvoice];
  const paid = (await client.snapshot()).activity.find(
    (row) => row.id === `payment:${HASH}`,
  );
  assert.equal(paid.title, "Payment received");
  assert.equal(paid.status, "completed");
  assert.equal(paid.receiveStatus.method, "lightning");
  // The engine prunes the payment and the invoice reads as expired.
  payments = [];
  invoices = [expiredInvoice];
  for (const at of [NOW + 2000, NOW + 301000, NOW + 3600000]) {
    setNow(at);
    const snapshot = await client.snapshot();
    const rows = snapshot.activity.filter((row) => row.paymentHash === HASH);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].kind, "received");
    assert.equal(rows[0].title, "Payment received");
    assert.equal(rows[0].status, "completed");
    assert.equal(rows[0].amountSats, 10000);
    assert.equal(rows[0].receiveRequest.uri, request.uri);
    assert.equal(rows[0].receiveStatus.method, "lightning");
    assert.equal(rows[0].receiveStatusUnavailable, undefined);
  }
  const status = await client.getReceiveStatus(request);
  assert.equal(status.phase, "completed");
  assert.equal(status.method, "lightning");
  assert.equal(status.receivedSats, 10000);
  assert.ok(!calls.some((c) => c.path === "/receive/onchain"));
});

test("a coin that later reaches a Lightning-settled request's address is its own on-chain receive, never a partial payment", async () => {
  let payments = [paidIncoming];
  let invoices = [paidInvoice];
  let transactions = [];
  const txid = "33".repeat(32);
  const { client, calls, setNow } = fixture({
    "/payments": () => payments,
    "/invoices": () => invoices,
    "/transactions": () => transactions,
    "/receive/onchain": {
      address: ADDRESS,
      receivedSats: 4000,
      confirmedSats: 4000,
      transactions: [{ txid, amountSats: 4000, confirmed: true }],
    },
  });
  await client.receive(
    await client.quoteReceive({ amountSats: 10000, description: "Lunch" }),
  );
  await client.snapshot();
  payments = [];
  invoices = [expiredInvoice];
  transactions = [
    {
      txid,
      type: "received",
      valueSats: 4000,
      address: ADDRESS,
      confirmed: true,
      timestamp: NOW + 5000,
    },
  ];
  setNow(NOW + 400000);
  const snapshot = await client.snapshot();
  assert.deepEqual(
    snapshot.activity.map((row) => [row.id, row.title, row.amountSats, row.status]),
    [
      [`transaction:${txid}`, "Bitcoin received", 4000, "completed"],
      [`payment:${HASH}`, "Payment received", 10000, "completed"],
    ],
  );
  assert.ok(
    snapshot.activity.every((row) => row.title !== "Partial payment received"),
  );
  assert.ok(!calls.some((c) => c.path === "/receive/onchain"));
});

test("a relaunch on the same store shows the history the wallet had, in host and embedded mode", async () => {
  const store = memoryStore();
  const first = fixture(
    { "/payments": [sentPayment(), paidIncoming], "/invoices": [paidInvoice] },
    { store },
  );
  const request = await first.client.receive(
    await first.client.quoteReceive({ amountSats: 10000, description: "Lunch" }),
  );
  const before = await first.client.snapshot();
  assert.equal(before.activity.length, 2);
  assert.equal(store.saves, 1);
  assert.ok(store.saved["wallet-1"].every((row) => row.status === "completed"));
  await first.client.snapshot();
  assert.equal(store.saves, 1, "an unchanged ledger is not saved again");
  const forgetful = {
    "GET /receive/requests": { requests: first.storedRequests },
    "/payments": [],
    "/invoices": [expiredInvoice],
  };
  for (const relaunch of [
    fixture(forgetful, { store }),
    embeddedFixture(forgetful, { store }),
  ]) {
    relaunch.setNow?.(NOW + 400000);
    const snapshot = await relaunch.client.snapshot();
    assert.deepEqual(
      snapshot.activity.map((row) => [row.id, row.kind, row.title, row.amountSats, row.status]),
      before.activity.map((row) => [row.id, row.kind, row.title, row.amountSats, row.status]),
    );
    const receipt = snapshot.activity.find((row) => row.id === `payment:${HASH}`);
    assert.equal(receipt.receiveRequest.uri, request.uri);
    assert.equal(receipt.receiveStatusUnavailable, undefined);
    const status = await relaunch.client.getReceiveStatus(request);
    assert.equal(status.phase, "completed");
    assert.equal(status.method, "lightning");
    assert.ok(!relaunch.calls.some((c) => c.path === "/receive/onchain"));
  }
});

test("malformed store rows are ignored and a failing store never fails a snapshot", async () => {
  const valid = {
    id: `payment:${SENT_HASH}`,
    kind: "sent",
    title: "Payment sent",
    description: "",
    amountSats: 500,
    feeSats: 1,
    feeKnown: true,
    feeEstimated: false,
    status: "completed",
    timestamp: NOW - 5000,
    reference: SENT_HASH,
    paymentHash: SENT_HASH,
  };
  const loaded = fixture(
    {},
    {
      store: {
        load: () => [
          null,
          42,
          { id: "x" },
          { ...valid, id: "payment:pending", status: "pending" },
          { ...valid, id: "payment:failed", status: "failed" },
          { ...valid, id: "request:1", kind: "request" },
          { ...valid, id: "payment:bad-amount", amountSats: "abc" },
          { ...valid, id: "payment:no-reference", reference: "" },
          {
            ...valid,
            id: "payment:extra",
            reference: "ef".repeat(32),
            paymentHash: "ef".repeat(32),
            extra: "x",
            receiveStatus: { phase: "nonsense" },
          },
          valid,
        ],
        save: () => {},
      },
    },
  );
  const snapshot = await loaded.client.snapshot();
  assert.deepEqual(
    snapshot.activity.map((row) => row.id).sort(),
    [`payment:${SENT_HASH}`, "payment:extra"],
  );
  const extra = snapshot.activity.find((row) => row.id === "payment:extra");
  assert.equal("extra" in extra, false);
  assert.equal(extra.receiveStatus, undefined);
  const failing = fixture(
    { "/payments": [sentPayment()] },
    {
      store: {
        load: () => {
          throw new Error("no disk");
        },
        save: async () => {
          throw new Error("no disk");
        },
      },
    },
  );
  const rows = (await failing.client.snapshot()).activity;
  assert.equal(rows.length, 1);
  assert.equal(rows[0].id, `payment:${SENT_HASH}`);
  assert.throws(
    () => new WalletClient({ url: "http://127.0.0.1:8787", token: "t" }, { store: {} }),
    { code: "INVALID_PARAMS" },
  );
});

test("a Bitcoin receipt folded into its request stays one completed row after a relaunch whether the lookup fails or succeeds", async () => {
  const store = memoryStore();
  const issued = fixture();
  const request = await issued.client.receive(
    await issued.client.quoteReceive({ amountSats: 10000, description: "Lunch" }),
  );
  const txid = "11".repeat(32);
  const transaction = {
    txid,
    type: "received",
    valueSats: 10000,
    address: ADDRESS,
    confirmed: true,
    timestamp: NOW,
  };
  const settled = embeddedFixture(
    {
      "GET /receive/requests": { requests: issued.storedRequests },
      "/invoices": [expiredInvoice],
      "/transactions": [transaction],
      "/receive/onchain": {
        address: ADDRESS,
        transactions: [{ txid, amountSats: 10000, confirmed: true }],
      },
    },
    { store },
  );
  await settled.client.getReceiveStatus(request);
  const shown = await settled.client.snapshot();
  assert.equal(shown.activity.length, 1);
  assert.equal(shown.activity[0].status, "completed");
  assert.equal(shown.activity[0].txid, txid);
  assert.ok(store.saves >= 1);
  const failing = fixture(
    {
      "GET /receive/requests": { requests: issued.storedRequests },
      "/invoices": [expiredInvoice],
      "/transactions": [transaction],
      "/receive/onchain": new Error("lookup failed"),
    },
    { store },
  );
  const unavailable = await failing.client.snapshot();
  assert.equal(unavailable.activity.length, 1);
  assert.equal(unavailable.activity[0].id, `payment:${HASH}`);
  assert.equal(unavailable.activity[0].status, "completed");
  assert.equal(unavailable.activity[0].amountSats, 10000);
  assert.equal(unavailable.activity[0].receiveStatusUnavailable, true);
  const working = fixture(
    {
      "GET /receive/requests": { requests: issued.storedRequests },
      "/invoices": [expiredInvoice],
      "/transactions": [transaction],
      "/receive/onchain": {
        address: ADDRESS,
        transactions: [{ txid, amountSats: 10000, confirmed: true }],
      },
    },
    { store },
  );
  const fresh = await working.client.snapshot();
  assert.equal(fresh.activity.length, 1);
  assert.equal(fresh.activity[0].id, `payment:${HASH}`);
  assert.equal(fresh.activity[0].status, "completed");
  assert.equal(fresh.activity[0].receiveStatusUnavailable, undefined);
});

test("ledgers stay per wallet, a journal row dedupes a remembered transaction, and a wallet created under a reused id starts empty", async () => {
  const store = memoryStore();
  const txid = "44".repeat(32);
  let transactions = [
    { txid, type: "received", valueSats: 7000, confirmed: true, timestamp: NOW },
  ];
  let journal = [];
  const other = { ...record, id: "wallet-2" };
  const { client } = fixture(
    {
      "/transactions": () => transactions,
      "/api/wallets/wallet-1/activity": () => journal,
      "/api/wallets/wallet-2": other,
      "/api/wallets/wallet-2/activity": [],
      "POST /api/wallets": { record, warnings: [] },
    },
    { store },
  );
  const first = await client.snapshot();
  assert.equal(first.activity[0].id, `transaction:${txid}`);
  transactions = [];
  client.selectWallet("wallet-2");
  assert.equal((await client.snapshot()).activity.length, 0);
  client.selectWallet("wallet-1");
  const back = await client.snapshot();
  assert.equal(back.activity.length, 1);
  assert.equal(back.activity[0].id, `transaction:${txid}`);
  // The host's journal now carries the same transaction under its own id.
  journal = [
    {
      id: "journal-1",
      title: "Bitcoin sent",
      description: "",
      amountSats: 7000,
      feeSats: 100,
      status: "completed",
      timestamp: NOW,
      reference: txid,
      txid,
    },
  ];
  const journaled = await client.snapshot();
  assert.deepEqual(
    journaled.activity.map((row) => row.id),
    ["journal-1"],
  );
  journal = [];
  // Erase and start over: the new wallet under the same id inherits nothing.
  await client.createWallet({ name: "Fresh" });
  assert.deepEqual(store.saved["wallet-1"], []);
  assert.equal((await client.snapshot()).activity.length, 0);
});

test("legacy invoices retain their exact Lightning QR without inventing an address or linking a same-amount Bitcoin payment", async () => {
  const { client } = fixture({
    "/invoices": [
      {
        paymentHash: HASH,
        bolt11: INVOICE,
        status: "PENDING",
        amountSats: 10000,
        createdAt: NOW / 1000,
        expiry: 600,
      },
    ],
    "/transactions": [
      {
        txid: "22".repeat(32),
        type: "received",
        valueSats: 10000,
        address: ADDRESS,
        confirmed: true,
        timestamp: NOW,
      },
    ],
  });
  const snapshot = await client.snapshot();
  assert.equal(snapshot.activity.length, 2);
  const invoice = snapshot.activity.find((row) => row.paymentHash === HASH);
  assert.equal(invoice.kind, "request");
  assert.equal(invoice.status, "pending");
  assert.equal(invoice.receiveRequest.uri, INVOICE);
  assert.equal(invoice.receiveRequest.legacy, true);
  assert.equal(invoice.receiveRequest.address, undefined);
});

test("linking an original URI checks the selected hash and wallet-issued invoice before persisting", async () => {
  const issued = fixture();
  const request = await issued.client.receive(
    await issued.client.quoteReceive({ amountSats: 10000 }),
  );
  const { client, calls } = fixture({
    "/invoices": [{ paymentHash: HASH, bolt11: INVOICE }],
    "/invoice/decode": {
      paymentHash: HASH,
      amountSats: 10000,
      timestamp: NOW / 1000 - 1000,
      expiry: 600,
    },
  });
  await assert.rejects(
    client.importReceiveRequest(request.uri, "33".repeat(32)),
    { code: "REQUEST_MISMATCH" },
  );
  assert.equal(
    calls.filter((call) => call.path === "/receive/requests").length,
    0,
  );
  const imported = await client.importReceiveRequest(request.uri, HASH);
  assert.equal(imported.uri, request.uri);
  assert.equal(imported.paymentHash, HASH);
  assert.ok(
    imported.expiresAt < NOW,
    "archived request linking does not require an unexpired invoice",
  );
  const other = fixture();
  await assert.rejects(other.client.importReceiveRequest(request.uri, HASH), {
    code: "REQUEST_NOT_OWNED",
  });
  assert.ok(!other.calls.some((call) => call.path === "/receive/requests"));
});

test("pending balance says how much is coming back from a closing channel and how much waits on-chain", async () => {
  // wallet-core #17: the LSP force-closed the only channel. The wallet holds
  // its share of the close as pending close and a confirmed deposit; an app
  // must be able to tell the two apart instead of drawing both as deposits
  // waiting under the channel floor.
  const { client } = fixture({
    "/balance": { onchain: 5297, lightning: 0, splicingSats: 0 },
    "/info": { pendingCloseBalanceSats: 5627, erroredBalanceSats: 0 },
    "/liquidity": { sendableSats: 0 },
    "/channels": [],
    "/peers": [],
    "/utxos": [{ height: 100, valueSats: 5297 }],
  });
  const snapshot = await client.snapshot();
  assert.equal(snapshot.balance.totalSats, 10924);
  assert.equal(snapshot.balance.availableSats, 0);
  assert.equal(snapshot.balance.pendingSats, 10924);
  assert.deepEqual(snapshot.balance.pending, {
    unconfirmedSats: 0,
    confirmedSats: 5297,
    openingSats: 0,
    splicingSats: 0,
    closingSats: 5627,
    erroredSats: 0,
  });
  const parts = Object.values(snapshot.balance.pending).reduce(
    (sum, value) => sum + value,
    0,
  );
  assert.equal(parts, snapshot.balance.pendingSats);
});

test("pending balance made only of confirmed deposits below the floor is all confirmed on-chain", async () => {
  const { client } = fixture({
    "/balance": { onchain: 8000, lightning: 0, splicingSats: 0 },
    "/liquidity": { sendableSats: 0 },
    "/channels": [],
    "/peers": [],
    "/utxos": [
      { height: 100, valueSats: 3000 },
      { height: 101, valueSats: 5000 },
    ],
  });
  const snapshot = await client.snapshot();
  assert.equal(snapshot.balance.pendingSats, 8000);
  assert.deepEqual(snapshot.balance.pending, {
    unconfirmedSats: 0,
    confirmedSats: 8000,
    openingSats: 0,
    splicingSats: 0,
    closingSats: 0,
    erroredSats: 0,
  });
  // A UTXO read that disagrees with the balance read never makes the parts
  // sum to something other than the pending figure.
  const skewed = fixture({
    "/balance": { onchain: 1000, lightning: 0, splicingSats: 0 },
    "/liquidity": { sendableSats: 0 },
    "/channels": [],
    "/peers": [],
    "/utxos": [{ height: 0, valueSats: 1500 }],
  });
  const view = await skewed.client.snapshot();
  assert.equal(view.balance.pending.unconfirmedSats, 1000);
  assert.equal(view.balance.pending.confirmedSats, 0);
});

test("receipt lookup failures preserve balances and registered QR metadata without falsely completing requests", async () => {
  const issued = fixture();
  await issued.client.receive(
    await issued.client.quoteReceive({ amountSats: 10000 }),
  );
  const { client } = fixture({
    "GET /receive/requests": { requests: issued.storedRequests },
    "/receive/onchain": new Error("offline"),
  });
  const snapshot = await client.snapshot();
  assert.equal(snapshot.balance.totalSats, 202500);
  assert.equal(snapshot.activity[0].kind, "request");
  assert.equal(snapshot.activity[0].status, "pending");
  assert.equal(snapshot.activity[0].receiveStatusUnavailable, true);
  assert.equal(
    snapshot.activity[0].receiveRequest.uri,
    issued.storedRequests[0].uri,
  );
  assert.ok(
    snapshot.notes.some((note) => note.includes("still being checked")),
  );
});

test("linked receipt activity preserves unlinked batch output value and never removes an outgoing record", async () => {
  const issued = fixture();
  await issued.client.receive(
    await issued.client.quoteReceive({ amountSats: 10000 }),
  );
  const txid = "44".repeat(32);
  for (const [type, value, remaining] of [
    ["received", 15000, 5000],
    ["sent", 15000, 15000],
  ]) {
    const { client } = fixture({
      "GET /receive/requests": { requests: issued.storedRequests },
      "/transactions": [
        { txid, type, valueSats: value, confirmed: true, timestamp: NOW },
      ],
      "/receive/onchain": {
        address: ADDRESS,
        transactions: [{ txid, amountSats: 10000, confirmed: true }],
      },
    });
    const snapshot = await client.snapshot();
    assert.equal(snapshot.activity.length, 2);
    assert.equal(
      snapshot.activity.find((row) => row.id === `transaction:${txid}`)
        .amountSats,
      remaining,
    );
    assert.equal(
      snapshot.activity.find((row) => row.paymentHash === HASH).amountSats,
      10000,
    );
  }
});

test("funding transfer history follows channel readiness without regressing completed history when offline", () => {
  const txid = "55".repeat(32);
  const away = (preReestablishState) => ({
    state: "AWAITING_REESTABLISH",
    ...(preReestablishState ? { preReestablishState } : {}),
  });
  for (const [fields, htlcUsable, expected] of [
    [{ state: "AWAITING_FUNDING_CONFIRMED" }, false, "pending"],
    [{ state: "AWAITING_CHANNEL_READY" }, false, "pending"],
    [{ state: "NORMAL" }, true, "completed"],
    [{ state: "NORMAL" }, false, "completed"],
    [{ state: "CLOSED" }, false, "completed"],
    [{ state: "SPLICING" }, false, "completed"],
    // A disconnect, or a restart, puts a channel in AWAITING_REESTABLISH
    // whatever state it was in, which the engine may report (wallet-core #42).
    [away("AWAITING_CHANNEL_READY"), false, "pending"],
    [away("NORMAL"), false, "completed"],
    // Where it does not, the open reads as before: an app keeping no ledger
    // would otherwise show it pending again after every restart.
    [away(), false, "completed"],
    // A channel that has spliced locked its funding, even beside an earlier
    // state this wallet does not know.
    [{ ...away("A_LATER_STATE"), previousFundingTxids: ["aa".repeat(32)] }, false, "completed"],
    [away("A_LATER_STATE"), false, "completed"],
    // The engine's record of the lock (beignet #1899) answers before the
    // state: a funding it lists is locked even where the state says waiting.
    [{ ...away("AWAITING_CHANNEL_READY"), lockedFundingTxids: [txid] }, false, "completed"],
    [{ state: "AWAITING_CHANNEL_READY", lockedFundingTxids: ["aa".repeat(32)] }, false, "pending"],
  ]) {
    const state = JSON.stringify(fields);
    const rows = mergeActivity({
      channels: [{ fundingTxid: txid, ...fields, htlcUsable }],
      transactions: [
        {
          txid,
          type: "sent",
          valueSats: 10000,
          confirmed: true,
          timestamp: NOW,
        },
      ],
    });
    assert.equal(rows[0].kind, "transfer");
    assert.equal(rows[0].status, expected, state);
  }
});

test("a disconnect does not complete a funding transfer before its channel locks, and one completed stays so (wallet-core #42)", async () => {
  const txid = "55".repeat(32);
  const store = memoryStore();
  let read = { state: "AWAITING_CHANNEL_READY" };
  const away = (preReestablishState) => ({
    state: "AWAITING_REESTABLISH",
    ...(preReestablishState ? { preReestablishState } : {}),
  });
  const routes = {
    "/channels": () => [
      { ...channel, channelId: "opened", htlcUsable: false, fundingTxid: txid, ...read },
    ],
    "/transactions": [
      { txid, type: "sent", valueSats: -10000, confirmed: true, timestamp: NOW },
    ],
  };
  const statusOf = async (client) =>
    (await client.snapshot()).activity.find(
      (row) => row.id === `transaction:${txid}`,
    ).status;
  const first = fixture(routes, { store });
  for (const next of [
    { state: "AWAITING_CHANNEL_READY" },
    away("AWAITING_CHANNEL_READY"),
    { state: "AWAITING_CHANNEL_READY" },
  ]) {
    read = next;
    assert.equal(await statusOf(first.client), "pending", JSON.stringify(read));
  }
  read = away("AWAITING_CHANNEL_READY");
  assert.equal(await statusOf(fixture(routes, { store }).client), "pending", "relaunched");

  read = { state: "NORMAL" };
  assert.equal(await statusOf(first.client), "completed");
  read = away("NORMAL");
  assert.equal(await statusOf(first.client), "completed");
  assert.equal(await statusOf(fixture(routes, { store }).client), "completed", "relaunched");
  // An app that keeps no ledger, as Chicory does, sees every channel
  // disconnected after a restart: the open is still completed, with the
  // earlier state reported or not.
  for (const restarted of [away("NORMAL"), away()]) {
    read = restarted;
    assert.equal(await statusOf(fixture(routes).client), "completed", JSON.stringify(read));
  }
});

test("moving the wallet's own coins into its channel stays a transfer through a splice", () => {
  // The device review: a 70,000 sat open, then a 30,000 sat deposit spliced
  // in. The splice read as sent while it locked, and once it locked the open
  // turned into a 70,000 sat send.
  const open = "70".repeat(32);
  const splice = "30".repeat(32);
  const payment = "d1".repeat(32);
  const transactions = (spliceConfirmed) => [
    {
      txid: open,
      type: "sent",
      valueSats: -70000,
      feeSats: 765,
      confirmed: true,
      timestamp: NOW - 3600000,
    },
    {
      txid: splice,
      type: "sent",
      valueSats: -30000,
      feeSats: 280,
      confirmed: spliceConfirmed,
      timestamp: NOW,
    },
    // A direct funding this wallet paid into someone else's channel.
    {
      txid: payment,
      type: "sent",
      valueSats: -12000,
      feeSats: 300,
      confirmed: true,
      timestamp: NOW - 60000,
    },
  ];
  const byId = (rows) =>
    Object.fromEntries(rows.map((row) => [row.txid, row]));
  for (const spliceConfirmed of [false, true]) {
    const locking = byId(
      mergeActivity({
        channels: [
          {
            ...channel,
            state: "SPLICING",
            fundingTxid: open,
            pendingSpliceTxid: splice,
            pendingSpliceLocalBalanceSats: 99000,
            payThroughSplice: true,
          },
        ],
        transactions: transactions(spliceConfirmed),
      }),
    );
    assert.equal(locking[open].kind, "transfer");
    assert.equal(locking[open].status, "completed");
    assert.equal(locking[splice].kind, "transfer");
    assert.equal(locking[splice].title, "Wallet transfer");
    assert.equal(locking[splice].amountSats, 30000);
    assert.equal(locking[splice].status, "pending", "locking splice");
    assert.equal(locking[payment].kind, "sent");
  }
  const locked = byId(
    mergeActivity({
      channels: [
        {
          ...channel,
          state: "NORMAL",
          fundingTxid: splice,
          previousFundingTxids: [open],
        },
      ],
      transactions: transactions(true),
    }),
  );
  for (const [txid, amountSats] of [
    [open, 70000],
    [splice, 30000],
  ]) {
    assert.equal(locked[txid].kind, "transfer");
    assert.equal(locked[txid].amountSats, amountSats);
    assert.equal(locked[txid].status, "completed");
  }
  assert.equal(locked[payment].kind, "sent");
  // An explicit send is still a send, even into a funding transaction.
  const explicit = byId(
    mergeActivity({
      channels: [
        { ...channel, fundingTxid: splice, previousFundingTxids: [open] },
      ],
      transactions: transactions(true),
      sentTxids: [open],
    }),
  );
  assert.equal(explicit[open].kind, "sent");
  // Malformed history is ignored rather than trusted.
  const malformed = byId(
    mergeActivity({
      channels: [
        {
          ...channel,
          fundingTxid: splice,
          pendingSpliceTxid: 7,
          previousFundingTxids: open,
        },
      ],
      transactions: transactions(true),
    }),
  );
  assert.equal(malformed[open].kind, "sent");
  assert.equal(malformed[splice].kind, "transfer");
});

test("a snapshot shows a spliced channel's earlier funding as a transfer", async () => {
  const open = "70".repeat(32);
  const splice = "30".repeat(32);
  const { client } = fixture({
    "/channels": [
      { ...channel, fundingTxid: splice, previousFundingTxids: [open] },
    ],
    "/transactions": [
      {
        txid: open,
        type: "sent",
        valueSats: -70000,
        feeSats: 765,
        confirmed: true,
        timestamp: NOW - 3600000,
      },
      {
        txid: splice,
        type: "sent",
        valueSats: -30000,
        feeSats: 280,
        confirmed: true,
        timestamp: NOW,
      },
    ],
  });
  const { activity } = await client.snapshot();
  assert.deepEqual(
    activity
      .filter((row) => row.txid)
      .map((row) => [row.txid, row.kind, row.amountSats]),
    [
      [splice, "transfer", 30000],
      [open, "transfer", 70000],
    ],
  );
});

test("a reused registered address invalidates cached Bitcoin attribution while Lightning remains exact", async () => {
  const issued = fixture();
  const original = await issued.client.receive(
    await issued.client.quoteReceive({ amountSats: 10000 }),
  );
  const txid = "66".repeat(32);
  let requests = issued.storedRequests;
  let paid = false,
    reads = 0;
  const { client } = fixture({
    "GET /receive/requests": () => ({ requests }),
    "/invoices": () => [
      {
        paymentHash: HASH,
        bolt11: INVOICE,
        amountSats: 10000,
        createdAt: NOW / 1000,
        expiry: 600,
        status: paid ? "PAID" : "PENDING",
      },
    ],
    "/transactions": [
      {
        txid,
        type: "received",
        valueSats: 10000,
        confirmed: true,
        timestamp: NOW,
      },
    ],
    "/receive/onchain": () => {
      reads++;
      return {
        address: ADDRESS,
        transactions: [{ txid, amountSats: 10000, confirmed: true }],
      };
    },
  });
  assert.equal((await client.getReceiveStatus(original)).phase, "completed");
  requests = [
    { ...requests[0], bitcoinTracking: "ambiguous" },
    {
      ...requests[0],
      id: "request-two",
      paymentHash: "77".repeat(32),
      bitcoinTracking: "ambiguous",
    },
  ];
  await assert.rejects(client.getReceiveStatus(original), {
    code: "AMBIGUOUS_RECEIVE_ADDRESS",
  });
  let snapshot = await client.snapshot();
  assert.equal(reads, 1, "ambiguous addresses are not queried or attributed");
  assert.equal(
    snapshot.activity.filter((row) => row.kind === "request").length,
    2,
  );
  assert.equal(
    snapshot.activity.find((row) => row.paymentHash === HASH)
      .receiveStatusUnavailable,
    true,
  );
  assert.equal(
    snapshot.activity.find((row) => row.paymentHash === HASH).receiveRequest
      .bitcoinTracking,
    "ambiguous",
  );
  assert.ok(snapshot.activity.some((row) => row.id === `transaction:${txid}`));
  paid = true;
  assert.equal((await client.getReceiveStatus(original)).method, "lightning");
  snapshot = await client.snapshot();
  assert.equal(
    snapshot.activity.find((row) => row.paymentHash === HASH).status,
    "completed",
  );
  assert.equal(reads, 1);
});

test("snapshot request lookup work is bounded and rotates unchecked requests without hiding metadata", async () => {
  const issued = fixture();
  const first = await issued.client.receive(
    await issued.client.quoteReceive({ amountSats: 10000 }),
  );
  const requests = Array.from({ length: 5 }, (_, i) => ({
    ...first,
    id: `request-${i}`,
    paymentHash: `${i + 1}`.repeat(64),
    createdAt: NOW + i,
    address: bech32Encode("bc", [
      0,
      ...convertBits(new Array(20).fill(i + 10), 8, 5, true),
    ]),
  }));
  let queries = 0;
  const { client } = fixture({
    "GET /receive/requests": { requests },
    "/receive/onchain": (_body, query) => {
      queries++;
      return {
        address: new URLSearchParams(query).get("address"),
        transactions: [],
      };
    },
  });
  assert.equal((await client.snapshot()).activity.length, 5);
  assert.equal(queries, 2);
  await client.snapshot();
  assert.equal(queries, 4);
  await client.snapshot();
  assert.equal(queries, 5);
  await client.snapshot();
  assert.equal(queries, 5);
});

test("one unavailable receive lookup does not mark another completed request unavailable", async () => {
  const issued = fixture();
  const first = await issued.client.receive(
    await issued.client.quoteReceive({ amountSats: 10000 }),
  );
  const second = {
    ...first,
    id: "second-request",
    paymentHash: "88".repeat(32),
    address: bech32Encode("bc", [
      0,
      ...convertBits(new Array(20).fill(8), 8, 5, true),
    ]),
  };
  const { client } = fixture({
    "GET /receive/requests": { requests: [first, second] },
    "/receive/onchain": (_body, query) => {
      const address = new URLSearchParams(query).get("address");
      if (address === first.address)
        throw new Error("first request lookup unavailable");
      return {
        address,
        transactions: [
          { txid: "99".repeat(32), amountSats: 10000, confirmed: true },
        ],
      };
    },
  });
  await client.getReceiveStatus(second);
  const snapshot = await client.snapshot();
  assert.equal(
    snapshot.activity.find((row) => row.paymentHash === first.paymentHash)
      .receiveStatusUnavailable,
    true,
  );
  const completed = snapshot.activity.find(
    (row) => row.paymentHash === second.paymentHash,
  );
  assert.equal(completed.status, "completed");
  assert.equal(completed.receiveStatusUnavailable, undefined);
});

test("only a typed address gap limit creates and persists a Lightning-only request without Bitcoin lookups", async () => {
  for (const makeClient of [fixture, embeddedFixture]) {
    let paid = false;
    const registered = [];
    const { client, calls } = makeClient({
      "/address/new": {
        response: result(
          {
            ok: false,
            error: {
              code: "RECEIVE_ADDRESS_LIMIT",
              message: "Unused receive address limit reached",
            },
          },
          409,
        ),
      },
      "POST /receive/requests": ({ request }) => {
        const canonical = {
          ...request,
          address: null,
          bitcoinTracking: "lightning-only",
          createdAt: NOW,
        };
        registered.push(canonical);
        return { request: canonical };
      },
      "/invoices": () => [
        {
          paymentHash: HASH,
          bolt11: INVOICE,
          amountSats: 10000,
          status: paid ? "PAID" : "PENDING",
          createdAt: NOW / 1000,
          expiry: 600,
        },
      ],
      "/direct-funding/request": () => {
        throw new Error(
          "Must not mint Bitcoin funding on Lightning-only request",
        );
      },
      "/receive/onchain": () => {
        throw new Error("Must not query Bitcoin for Lightning-only request");
      },
    });
    const request = await client.receive(
      await client.quoteReceive({ amountSats: 10000 }),
    );
    assert.equal(request.uri, INVOICE);
    assert.equal(request.address, undefined);
    assert.equal(request.bitcoinTracking, "lightning-only");
    assert.ok(
      request.warnings.some((warning) => warning.includes("accepts Lightning")),
    );
    assert.equal(
      calls.filter((call) => call.path === "/invoice/create").length,
      1,
    );
    assert.equal(
      calls.filter((call) => call.path === "/direct-funding/request").length,
      0,
    );
    assert.equal(registered.length, 1);
    const before = calls.length;
    assert.equal((await client.getReceiveStatus(request)).phase, "waiting");
    paid = true;
    assert.equal((await client.getReceiveStatus(request)).phase, "completed");
    assert.ok(
      calls
        .slice(before)
        .every((call) => ["/payments", "/invoices"].includes(call.path)),
    );
    const cold = makeClient({
      "GET /receive/requests": { requests: registered },
      "/invoices": [],
      "/receive/onchain": () => {
        throw new Error("No Bitcoin tracking after restart");
      },
    });
    const snapshot = await cold.client.snapshot();
    assert.equal(snapshot.activity.length, 1);
    assert.equal(snapshot.activity[0].kind, "request");
    assert.equal(snapshot.activity[0].receiveRequest.address, undefined);
    assert.equal(snapshot.activity[0].receiveRequest.uri, INVOICE);
    assert.equal(
      snapshot.activity[0].receiveRequest.bitcoinTracking,
      "lightning-only",
    );
    assert.equal(snapshot.activity[0].receiveStatusUnavailable, undefined);
    assert.ok(!cold.calls.some((call) => call.path === "/receive/onchain"));
  }
});

test("other address failures cannot silently become Lightning-only requests", async () => {
  for (const code of [
    "ADDRESS_FAILED",
    "DISCONNECTED",
    "RESULT_UNCERTAIN",
    "INVALID_PARAMS",
  ]) {
    const { client, calls } = embeddedFixture({
      "/address/new": {
        response: result(
          {
            ok: false,
            error: { code, message: "Address operation did not complete" },
          },
          503,
        ),
      },
    });
    await assert.rejects(
      client.receive(await client.quoteReceive({ amountSats: 10000 })),
      { code },
    );
    assert.ok(
      !calls.some((call) =>
        [
          "/invoice/create",
          "/jit/invoice",
          "/direct-funding/request",
          "/receive/requests",
        ].includes(call.path),
      ),
    );
  }
  const invalid = fixture({ "/address/new": { address: "invalid-address" } });
  await assert.rejects(
    invalid.client.receive(
      await invalid.client.quoteReceive({ amountSats: 10000 }),
    ),
    { code: "INVALID_RESPONSE" },
  );
  assert.ok(!invalid.calls.some((call) => call.path === "/invoice/create"));
});

test("Lightning-only gap fallback preserves JIT authorization caps and fee-change refusal", async () => {
  for (const changed of [false, true]) {
    const { client, calls } = embeddedFixture({
      "/channels": [],
      "/address/new": {
        response: result(
          {
            ok: false,
            error: { code: "RECEIVE_ADDRESS_LIMIT", message: "Gap reached" },
          },
          409,
        ),
      },
      "/jit/quote": {
        accepted: true,
        withinCeilings: true,
        flatFeeSat: 10,
        feePpm: 101,
        feeSats: 12,
      },
      "/jit/invoice": {
        bolt11: INVOICE,
        paymentHash: HASH,
        amountSats: 10000,
        flatFeeSat: changed ? 100 : 10,
        feePpm: 101,
      },
    });
    const quote = await client.quoteReceive({ amountSats: 10000 });
    if (changed)
      await assert.rejects(client.receive(quote), { code: "FEE_CHANGED" });
    else {
      const request = await client.receive(quote);
      assert.equal(request.feeSats, 12);
      assert.equal(request.bitcoinTracking, "lightning-only");
    }
    const authorized = calls.find((call) => call.path === "/jit/invoice");
    assert.equal(authorized.body.maxFlatFeeSat, 10);
    assert.equal(authorized.body.maxFeePpm, 101);
    assert.ok(!calls.some((call) => call.path === "/direct-funding/request"));
    if (changed)
      assert.ok(!calls.some((call) => call.path === "/receive/requests"));
  }
});

test("a channel whose funding has not confirmed is explained, not presented as settled", async () => {
  // A trusted zero-conf channel reports NORMAL from the moment it opens, so no
  // channel state marks it as arriving. Without the funding check the wallet
  // showed 200,000 sats as ordinary spendable balance with nothing to say the
  // channel itself was still only a mempool promise.
  const { client } = embeddedFixture({
    "/channels": [{ ...channel, fundingConfirmed: false }],
  });
  const snapshot = await client.snapshot();
  const note = snapshot.notes.find((n) => n.includes("has not confirmed yet"));
  assert.ok(note, "expected a note about the unconfirmed funding");
  assert.match(note, /200,000 sats are in a transfer/);
  assert.match(note, /You can send now/);
  assert.match(note, /Bitcoin address payments complete after confirmation/);
  // The funds are genuinely spendable over Lightning, so the sendable figure is
  // deliberately unchanged. Understating it would block payments that work.
  assert.equal(snapshot.balance.availableSats, 190000);
});

test("a confirmed channel says nothing, and an unknown one does not guess", async () => {
  for (const fundingConfirmed of [true, undefined]) {
    const { client } = embeddedFixture({
      "/channels": [{ ...channel, ...(fundingConfirmed === undefined ? {} : { fundingConfirmed }) }],
    });
    const snapshot = await client.snapshot();
    // A chain lookup that failed reports nothing rather than "unconfirmed": it
    // must not turn into a claim about someone's money.
    assert.ok(!snapshot.notes.some((n) => n.includes("has not confirmed yet")));
  }
});

test("usable unconfirmed channel funding permits ordinary and max Bitcoin sends", async () => {
  for (const fundingConfirmed of [false, true, undefined]) {
    const { client, calls } = embeddedFixture({
      "/api/config": { engineVersion: "0.27.0-portable" },
      "/channels": [{ ...channel, fundingConfirmed }],
    });
    const maximum = await client.quoteMax({ request: ADDRESS });
    assert.equal(maximum.amountSats, 180000);
    assert.equal(client._sendReviews.size, 0);
    for (const input of [{ amountSats: 2000 }, { max: true }]) {
      const review = await client.prepareSend({ request: ADDRESS, ...input });
      assert.equal(review.route, "bitcoin");
      assert.equal(review.amountSats, input.max ? maximum.amountSats : 2000);
      assert.equal(review.warnings.some(note => note.includes("funding is unconfirmed")), fundingConfirmed === false);
      const sent = await client.send(review);
      assert.equal(sent.status, "pending");
    }
    assert.equal(calls.filter(c => c.path === "/channel/splice-out").length, 2);
    const lightning = await client.prepareSend({ request: INVOICE });
    assert.equal(lightning.route, "lightning");
  }
});

test("only qualified engines send against explicitly unconfirmed channel funding", async () => {
  for (const engineVersion of [undefined, "", "0.16.0", "0.26.0-portable", "0.27.0-rc.1", "invalid"]) {
    const { client, calls } = fixture({
      "/api/config": { engineVersion },
      "/channels": [{ ...channel, fundingConfirmed: false }],
    });
    await assert.rejects(client.quoteMax({ request: ADDRESS }), { code: "FUNDING_UNCONFIRMED" });
    await assert.rejects(client.prepareSend({ request: ADDRESS, amountSats: 2000 }), { code: "FUNDING_UNCONFIRMED" });
    assert.ok(!calls.some(c => c.path === "/channel/splice-quote" || c.path === "/channel/splice-out"));
  }
  for (const engineVersion of ["0.27.0", "0.27.0-portable", "0.28.0", "1.0.0"]) {
    const { client } = fixture({
      "/api/config": { engineVersion },
      "/channels": [{ ...channel, fundingConfirmed: false }],
    });
    assert.equal((await client.quoteMax({ request: ADDRESS })).amountSats, 180000);
  }
});

test("unconfirmed funding does not bypass home channel usability", async () => {
  for (const state of ["AWAITING_FUNDING_CONFIRMED", "AWAITING_REESTABLISH", "NORMAL"]) {
    const { client, calls } = embeddedFixture({
      "/channels": [{ ...channel, state, htlcUsable: false, fundingConfirmed: false }],
    });
    await assert.rejects(client.quoteMax({ request: ADDRESS }), { code: "NO_CHANNEL" });
    await assert.rejects(client.prepareSend({ request: ADDRESS, amountSats: 2000 }), { code: "NO_CHANNEL" });
    assert.ok(!calls.some(c => c.path === "/channel/splice-quote" || c.path === "/channel/splice-out"));
  }
});

test("a payment within the total but above what can be sent explains what is arriving", async () => {
  // The fixture holds 202,500 sats in total (200,000 Lightning, 2,000 arriving
  // on-chain, 500 in a splice) but can only send 180,000 out to an address.
  // For a payment 2,000 over that, "Not enough funds" would be wrong: the
  // money is there, it is just moving.
  const { client } = embeddedFixture();
  await assert.rejects(
    client.prepareSend({ request: ADDRESS, amountSats: 182000 }),
    (error) => {
      assert.equal(error.code, "INSUFFICIENT_FUNDS");
      assert.match(error.message, /2,000 sats more than you can send/);
      assert.match(error.message, /2,000 sats arriving on-chain/);
      assert.match(error.message, /500 sats rejoin your balance/);
      assert.match(error.message, /request stays here to try again/);
      return true;
    },
  );

  // Above the total there is nothing to wait for, so the plain refusal stands.
  const { client: other } = embeddedFixture();
  await assert.rejects(
    other.prepareSend({ request: ADDRESS, amountSats: 900000 }),
    (error) => {
      assert.equal(error.code, "INSUFFICIENT_FUNDS");
      assert.match(error.message, /available balance is too low/);
      assert.doesNotMatch(error.message, /arriving on-chain/);
      return true;
    },
  );
});

test("a shortfall that nothing arriving covers gets the plain refusal", async () => {
  // Total includes the channel reserve, which is never sendable. With nothing
  // arriving, a payment inside that gap used to be told "0 sats on their way
  // into your channel" and that it could try again.
  const { client } = embeddedFixture({
    "/balance": { onchain: 0, lightning: 10500, splicingSats: 0 },
    "/liquidity": { sendableSats: 9500 },
    "/utxos": [],
  });
  await assert.rejects(client.prepareSend({ request: INVOICE }), (error) => {
    assert.equal(error.code, "INSUFFICIENT_FUNDS");
    assert.match(error.message, /You can send up to 9,500 sats over Lightning/);
    assert.doesNotMatch(error.message, /on their way|try again/);
    return true;
  });

  // Something is arriving, but less than the payment is short: the reserve
  // and the splice fee make up the rest, and waiting does not make the
  // payment possible.
  const { client: partly } = embeddedFixture();
  await assert.rejects(
    partly.prepareSend({ request: ADDRESS, amountSats: 195000 }),
    (error) => {
      assert.equal(error.code, "INSUFFICIENT_FUNDS");
      assert.match(error.message, /available balance is too low/);
      assert.doesNotMatch(error.message, /arriving on-chain|try again/);
      return true;
    },
  );
});

test("an explanation that cannot be built never changes the refusal itself", async () => {
  const { client } = embeddedFixture({
    "/utxos": new Error("utxo read failed"),
  });
  await assert.rejects(
    client.prepareSend({ request: ADDRESS, amountSats: 195000 }),
    { code: "INSUFFICIENT_FUNDS" },
  );
});

test("the JIT opening fee is requested as a skim and any other collection mode is refused", async () => {
  // Beignet 0.15.0 added `hop` mode, where the sender pays the opening fee as a
  // routing fee instead of it being deducted. quoteReceive priced a deduction
  // and reported netSats on that basis, so a hop invoice is not the request the
  // user reviewed. An older daemon reports no mode at all, which can only be skim.
  for (const feeMode of [undefined, "skim", "hop"]) {
    const { client, calls } = embeddedFixture({
      "/channels": [],
      "/jit/quote": {
        accepted: true,
        withinCeilings: true,
        flatFeeSat: 10,
        feePpm: 101,
        feeSats: 12,
      },
      "/jit/invoice": {
        bolt11: INVOICE,
        paymentHash: HASH,
        amountSats: 10000,
        flatFeeSat: 10,
        feePpm: 101,
        ...(feeMode === undefined ? {} : { feeMode }),
      },
    });
    const quote = await client.quoteReceive({ amountSats: 10000 });
    assert.equal(quote.feeSats, 12);
    assert.equal(quote.netSats, 9988);
    if (feeMode === "hop") {
      await assert.rejects(client.receive(quote), {
        code: "FEE_MODE_CHANGED",
      });
      // A request whose terms were not the reviewed ones is never registered
      // for sharing, exactly as a changed fee amount is not.
      assert.ok(!calls.some((call) => call.path === "/receive/requests"));
    } else {
      const request = await client.receive(quote);
      assert.equal(request.feeSats, 12);
    }
    // The mode we accept is named on the wire rather than inherited from a
    // daemon-side default that could change under us.
    const authorized = calls.find((call) => call.path === "/jit/invoice");
    assert.equal(authorized.body.feeMode, "skim");
  }
});

test("a missing Bitcoin address is accepted only for an explicit Lightning-only request", async () => {
  for (const request of [
    { uri: INVOICE, paymentHash: HASH, amountSats: 10000, demo: false },
    {
      uri: INVOICE,
      paymentHash: HASH,
      amountSats: 10000,
      demo: false,
      address: ADDRESS,
      bitcoinTracking: "lightning-only",
    },
  ]) {
    await assert.rejects(fixture().client.getReceiveStatus(request), {
      code: "INVALID_REQUEST",
    });
  }
});

test("an expired Lightning-only request still recognizes exact settlement and retains archived metadata", async () => {
  let paid = false;
  const { client, setNow, calls } = fixture({
    "/address/new": {
      response: result(
        {
          ok: false,
          error: { code: "RECEIVE_ADDRESS_LIMIT", message: "Gap reached" },
        },
        409,
      ),
    },
    "/invoices": () => [
      {
        paymentHash: HASH,
        bolt11: INVOICE,
        amountSats: 10000,
        createdAt: NOW / 1000,
        expiry: 600,
        status: paid ? "PAID" : "EXPIRED",
      },
    ],
  });
  const request = await client.receive(
    await client.quoteReceive({ amountSats: 10000 }),
  );
  setNow(request.expiresAt + 1);
  assert.equal((await client.getReceiveStatus(request)).phase, "waiting");
  paid = true;
  const status = await client.getReceiveStatus(request);
  assert.equal(status.phase, "completed");
  assert.equal(status.paymentHash, request.paymentHash);
  const row = (await client.snapshot()).activity.find(
    (item) => item.paymentHash === HASH,
  );
  assert.equal(row.status, "completed");
  assert.equal(row.receiveRequest.uri, request.uri);
  assert.equal(row.receiveRequest.expiresAt, request.expiresAt);
  assert.ok(!calls.some((call) => call.path === "/receive/onchain"));
});

test("the arriving-funds note speaks in the wallet's own terms, never the manager's controls", () => {
  const status = {
    canSend: 1000,
    total: 60000,
    unconfirmed: 0,
    confirmedOnchain: 50000,
    feeWait: { feeSats: 3000, amountSats: 50000 },
    pending: 50000,
    pendingChannels: [],
  };
  const note = arrivingFundsNote(5000, status);
  assert.match(note, /waiting for a lower network fee/);
  assert.doesNotMatch(note, /Overview|Move now anyway/);
  // The floor the copy quotes is the constant the manager enforces.
  const small = arrivingFundsNote(5000, {
    ...status,
    feeWait: null,
    confirmedOnchain: CHANNELIZE_FLOOR_SATS - 1,
  });
  assert.match(small, new RegExp(CHANNELIZE_FLOOR_SATS.toLocaleString("en-US")));
});

test("the arriving-funds note only speaks when what is arriving covers the shortfall", () => {
  // 1,000 sats of the 100,000 total are the channel reserve.
  const status = {
    canSend: 99000,
    total: 100000,
    unconfirmed: 0,
    confirmedOnchain: 0,
    feeWait: null,
    pending: 0,
    pendingChannels: [],
  };
  assert.equal(arrivingFundsNote(99500, status), null);
  const arriving = { ...status, total: 100300, unconfirmed: 300, pending: 300 };
  assert.equal(arrivingFundsNote(99500, arriving), null);
  const note = arrivingFundsNote(99200, arriving);
  assert.match(note, /200 sats more than you can send/);
  assert.match(note, /300 sats arriving on-chain/);
});

test("an existing recovery phrase is sent once for a restore and checked for shape first", async () => {
  const phrase = new Array(24).fill("fixture-only").join(" ");
  const { client, calls } = fixture({
    "POST /api/wallets": { record, mnemonic: phrase },
  });
  const created = await client.createWallet({
    name: "Restored",
    network: "mainnet",
    mnemonic: `  ${phrase.toUpperCase()}  `,
  });
  assert.equal(created.id, record.id);
  const body = calls.find(
    (c) => c.path === "/api/wallets" && c.method === "POST",
  ).body;
  assert.equal(body.mnemonic, phrase);
  await assert.rejects(
    client.createWallet({ network: "mainnet", mnemonic: "only five words here now" }),
    (error) => error.code === "INVALID_MNEMONIC",
  );
  // No phrase means the engine generates one, as before.
  const { calls: plain, client: fresh } = fixture({
    "POST /api/wallets": { record, mnemonic: phrase },
  });
  await fresh.createWallet({ network: "mainnet" });
  assert.equal(
    "mnemonic" in plain.find((c) => c.path === "/api/wallets").body,
    false,
  );
});

test("a stranger's funding and a splice revert are explained in the wallet's notes", async () => {
  const withLfbw = (extra) => ({
    ...record,
    lfbw: { ...record.lfbw, ...extra },
  });
  let { client } = fixture({
    "/api/wallets/wallet-1": withLfbw({ unpairedFunding: { at: NOW - 1000 } }),
  });
  let snapshot = await client.snapshot();
  assert.ok(snapshot.wallet.lfbw.unpairedFunding);
  assert.ok(
    snapshot.notes.some((n) => n.includes("locks after three confirmations")),
    snapshot.notes.join(" | "),
  );
  ({ client } = fixture({
    "/api/wallets/wallet-1": withLfbw({
      lastSplice: { state: "conflicted", spliceTxid: "aa", conflictTxid: "bb", at: NOW },
    }),
  }));
  snapshot = await client.snapshot();
  assert.equal(snapshot.wallet.lfbw.lastSplice.state, "conflicted");
  assert.ok(snapshot.notes.some((n) => n.includes("being restored")));
  ({ client } = fixture({
    "/api/wallets/wallet-1": withLfbw({
      lastSplice: { state: "reverted", spliceTxid: "aa", conflictTxid: "bb", at: NOW - 1000 },
    }),
  }));
  snapshot = await client.snapshot();
  assert.ok(snapshot.notes.some((n) => n.includes("was restored")));
  // An old revert is no longer news.
  ({ client } = fixture({
    "/api/wallets/wallet-1": withLfbw({
      lastSplice: { state: "reverted", spliceTxid: "aa", conflictTxid: "bb", at: NOW - 2 * 60 * 60 * 1000 },
    }),
  }));
  snapshot = await client.snapshot();
  assert.ok(!snapshot.notes.some((n) => n.includes("restored")));
  // An unknown state never reaches the record.
  ({ client } = fixture({
    "/api/wallets/wallet-1": withLfbw({ lastSplice: { state: "weird", at: NOW } }),
  }));
  snapshot = await client.snapshot();
  assert.equal(snapshot.wallet.lfbw.lastSplice, undefined);
});

// ── Direct funding from this wallet ──────────────────────────────────────────

const FUNDING_URI = () =>
  `bitcoin:${ADDRESS}?amount=0.0001&bgnq=${encodeFundingEnvelope({
    nodeId: PK,
    expiresAt: NOW + 600000,
    amountSats: 10000,
  })}`;
const CONFIRMED_COIN = [{ height: 800000, valueSats: 30000 }];

test("a request with a direct-funding envelope is paid as direct funding when a confirmed coin covers it", async () => {
  const { client, calls } = embeddedFixture({
    "/utxos": CONFIRMED_COIN,
    "/direct-funding/send": {
      offerId: "of".repeat(16),
      status: "SIGNED_PENDING",
      fundingTxid: "ef".repeat(32),
      amountSat: 10000,
    },
  });
  const review = await client.prepareSend({ request: FUNDING_URI() });
  assert.equal(review.route, "bitcoin");
  assert.equal(review.method, "direct-funding");
  assert.equal(review.feeSats, 1000);
  assert.equal(review.feeLabel, "Maximum network fee");
  assert.ok(review.warnings.some((w) => w.includes("direct funding")));
  assert.ok(!calls.some((c) => c.path === "/channel/splice-quote"));
  const sent = await client.send(review);
  assert.equal(sent.status, "pending");
  assert.equal(sent.txid, "ef".repeat(32));
  assert.equal(sent.feeEstimated, true);
  const call = calls.find((c) => c.path === "/direct-funding/send");
  assert.equal(call.body.amountSats, 10000);
  assert.equal(call.body.feeHeadroomSats, 1000);
  assert.equal(call.body.requestId, review.id);
  assert.ok(typeof call.body.request === "string");
  assert.ok(!calls.some((c) => c.path === "/channel/splice-out"));
  // The same request cannot be sent twice.
  await assert.rejects(client.send(review));
  const row = (await client.snapshot()).activity.find(
    (a) => a.id === `submission:${review.id}`,
  );
  assert.equal(row.status, "pending");
  assert.equal(row.title, "Direct funding sent");
});

test("a fee rate given for a direct-funding payment is ignored: its fee is the fixed ceiling", async () => {
  const { client, calls } = embeddedFixture({
    "/utxos": CONFIRMED_COIN,
    "/direct-funding/send": {
      offerId: "of".repeat(16),
      status: "SIGNED_PENDING",
      fundingTxid: "ef".repeat(32),
      amountSat: 10000,
    },
  });
  const review = await client.prepareSend({ request: FUNDING_URI(), feeRate: 50 });
  assert.equal(review.method, "direct-funding");
  assert.equal(review.feeSats, 1000);
  assert.equal(review.feeRate, undefined);
  assert.equal(review.feeRates, undefined);
  assert.ok(!calls.some((c) => c.path === "/channel/splice-quote"));
  assert.equal((await client.send(review)).status, "pending");
});

test("without a covering confirmed coin the same request pays the address by splice-out", async () => {
  const { client, calls } = embeddedFixture();
  const review = await client.prepareSend({ request: FUNDING_URI() });
  assert.equal(review.route, "bitcoin");
  assert.equal(review.method, undefined);
  assert.equal(review.feeSats, 225);
  assert.ok(review.warnings.some((w) => w.includes("Paying the address instead")));
  assert.ok(calls.some((c) => c.path === "/channel/splice-quote"));
  // A coin that covers the amount but not the fee ceiling is not enough.
  const { client: thin } = embeddedFixture({
    "/utxos": [{ height: 800000, valueSats: 10500 }],
  });
  const tight = await thin.prepareSend({ request: FUNDING_URI() });
  assert.equal(tight.method, undefined);
});

test("a settled direct funding is completed, a failed one is failed, and neither is followed by a splice-out", async () => {
  const { client, calls } = embeddedFixture({
    "/utxos": CONFIRMED_COIN,
    "/direct-funding/send": {
      offerId: "aa".repeat(16),
      status: "CONFIRMED",
      fundingTxid: "ef".repeat(32),
    },
  });
  const done = await client.send(await client.prepareSend({ request: FUNDING_URI() }));
  assert.equal(done.status, "completed");
  assert.equal(done.txid, "ef".repeat(32));
  const { client: failing, calls: failingCalls } = embeddedFixture({
    "/utxos": CONFIRMED_COIN,
    "/direct-funding/send": {
      offerId: "bb".repeat(16),
      status: "FAILED",
      caveat: "The receiver never broadcast the funding.",
    },
  });
  const failed = await failing.send(
    await failing.prepareSend({ request: FUNDING_URI() }),
  );
  assert.equal(failed.status, "failed");
  assert.match(failed.message, /did not complete/);
  assert.match(failed.message, /never broadcast/);
  assert.ok(!calls.concat(failingCalls).some((c) => c.path === "/channel/splice-out"));
});

test("a pre-witness refusal spends nothing, and the next review pays the address", async () => {
  for (const answer of [
    { offerId: "cc".repeat(16), status: "OFFERED" },
    Object.assign(new Error("offer declined: too many concurrent funding sessions"), {
      code: "OFFER_DECLINED",
    }),
  ]) {
    const { client, calls } = embeddedFixture({
      "/utxos": CONFIRMED_COIN,
      "/direct-funding/send": answer,
    });
    const review = await client.prepareSend({ request: FUNDING_URI() });
    assert.equal(review.method, "direct-funding");
    const sent = await client.send(review);
    assert.equal(sent.status, "failed");
    assert.match(sent.message, /Nothing was sent/);
    assert.match(sent.message, /Review again to pay the address/);
    assert.ok(!calls.some((c) => c.path === "/channel/splice-out"));
    // The refusal is certain, so the request is not offered as a direct
    // funding again: the next review is the ordinary address payment.
    const again = await client.prepareSend({ request: FUNDING_URI() });
    assert.equal(again.method, undefined);
    assert.equal(again.feeSats, 225);
    assert.ok(!again.warnings.some((w) => w.includes("accepts direct funding")));
    const paid = await client.send(again);
    assert.equal(paid.status, "pending");
    assert.equal(calls.filter((c) => c.path === "/direct-funding/send").length, 1);
    assert.equal(calls.filter((c) => c.path === "/channel/splice-out").length, 1);
  }
});

test("a lost host connection during a direct funding stays uncertain and is never retried", async () => {
  const { client, calls } = fixture({
    "/utxos": CONFIRMED_COIN,
    "/direct-funding/send": new Error("connection lost"),
  });
  const review = await client.prepareSend({ request: FUNDING_URI() });
  const sent = await client.send(review);
  assert.equal(sent.status, "uncertain");
  assert.ok(!calls.some((c) => c.path === "/channel/splice-out"));
  await assert.rejects(client.send(review));
  // Still locked: the same envelope is not re-offered while its outcome is unknown.
  await assert.rejects(
    client.send(await client.prepareSend({ request: FUNDING_URI() })),
    { code: "ALREADY_SUBMITTED" },
  );
});

test("the wallet's last channelize decision and last offer answer pass through sanitized", async () => {
  const withLfbw = (extra) => ({ ...record, lfbw: { ...record.lfbw, ...extra } });
  const { client } = fixture({
    "/api/wallets/wallet-1": withLfbw({
      lastChannelize: {
        action: "failed",
        at: NOW - 1000,
        error: "peer lacks option_splice",
        code: "SPLICING_NOT_NEGOTIATED",
        retryAt: NOW + 119000,
        body: { channelId: "never-exposed" },
      },
      lastOffer: { state: "declined", reason: "no liquidity peer", at: NOW - 500 },
    }),
  });
  const snapshot = await client.snapshot();
  assert.deepEqual(snapshot.wallet.lfbw.lastChannelize, {
    action: "failed",
    at: NOW - 1000,
    error: "peer lacks option_splice",
    code: "SPLICING_NOT_NEGOTIATED",
    retryAt: NOW + 119000,
  });
  assert.deepEqual(snapshot.wallet.lfbw.lastOffer, {
    state: "declined",
    reason: "no liquidity peer",
    at: NOW - 500,
  });
  const { client: odd } = fixture({
    "/api/wallets/wallet-1": withLfbw({
      lastChannelize: { action: "explode", at: NOW },
      lastOffer: { state: "weird", at: NOW },
    }),
  });
  const plain = await odd.snapshot();
  assert.equal("lastChannelize" in plain.wallet.lfbw, false);
  assert.equal("lastOffer" in plain.wallet.lfbw, false);
});

test("confirmed on-chain funds say what the wallet is doing with them", async () => {
  const withLfbw = (extra) => ({ ...record, lfbw: { ...record.lfbw, ...extra } });
  const confirmed = {
    "/balance": { onchain: 30000, lightning: 200000, splicingSats: 0 },
    "/utxos": [{ height: 800000, valueSats: 30000 }],
  };
  let { client } = fixture({
    ...confirmed,
    "/api/wallets/wallet-1": withLfbw({
      lastChannelize: { action: "failed", at: NOW - 1000, error: "peer disconnected" },
    }),
  });
  let notes = (await client.snapshot()).notes;
  let note = notes.find((n) => n.startsWith("30,000 sats confirmed"));
  assert.ok(note, notes.join(" | "));
  assert.match(note, /Moving them failed\. peer disconnected\. Retrying\./);
  assert.ok(!notes.some((n) => /Moving them now|Automatic setup/.test(n)));
  ({ client } = fixture({
    ...confirmed,
    "/api/wallets/wallet-1": withLfbw({
      lastChannelize: { action: "failed", at: NOW - 10 * 60 * 1000, error: "peer disconnected" },
    }),
  }));
  note = (await client.snapshot()).notes.find((n) => n.startsWith("30,000 sats confirmed"));
  assert.match(note, /Refresh to try again/);
  ({ client } = fixture({
    ...confirmed,
    "/api/wallets/wallet-1": withLfbw({
      lastChannelize: { action: "wait", reason: "splicing", at: NOW - 1000 },
    }),
  }));
  note = (await client.snapshot()).notes.find((n) => n.startsWith("30,000 sats confirmed"));
  assert.match(note, /once the current transfer confirms/);
  ({ client } = fixture({
    ...confirmed,
    "/api/wallets/wallet-1": withLfbw({
      lastChannelize: { action: "splice-in", amountSats: 28000, at: NOW - 1000 },
    }),
  }));
  note = (await client.snapshot()).notes.find((n) => n.startsWith("30,000 sats confirmed"));
  assert.match(note, /Moving them now/);
  ({ client } = fixture(confirmed));
  note = (await client.snapshot()).notes.find((n) => n.startsWith("30,000 sats confirmed"));
  assert.match(note, /Moving them now/);
  // Below the floor the wait is the rule, whatever the last decision said.
  ({ client } = fixture({
    "/balance": { onchain: 20000, lightning: 200000, splicingSats: 0 },
    "/utxos": [{ height: 800000, valueSats: 20000 }],
  }));
  note = (await client.snapshot()).notes.find((n) => n.startsWith("20,000 sats confirmed"));
  assert.match(note, /move at 25,000 sats/);
});

test("a wait on confirmed funds is never described as a move", async () => {
  const withLfbw = (extra) => ({ ...record, lfbw: { ...record.lfbw, ...extra } });
  const wait = (reason) =>
    withLfbw({ lastChannelize: { action: "wait", reason, at: NOW - 1000 } });
  // A deposit still unconfirmed holds every move back.
  let { client } = fixture({
    "/balance": { onchain: 32000, lightning: 200000, splicingSats: 0 },
    "/utxos": [
      { height: 800000, valueSats: 30000 },
      { height: 0, valueSats: 2000 },
    ],
    "/api/wallets/wallet-1": wait("unconfirmed"),
  });
  let notes = (await client.snapshot()).notes;
  let note = notes.find((n) => n.startsWith("30,000 sats confirmed"));
  assert.match(note, /once the arriving sats confirm/);
  assert.ok(!notes.some((n) => /Moving them now/.test(n)), notes.join(" | "));
  // The page's own figures read the decision the same way.
  const page = lfbwStatus({
    rec: wait("unconfirmed"),
    balance: { onchain: 32000, lightning: 200000, splicingSats: 0 },
    channels: [channel],
    utxos: [
      { height: 800000, valueSats: 30000 },
      { height: 0, valueSats: 2000 },
    ],
  });
  assert.ok(
    page.notes.includes("30,000 sats confirmed. They move once the arriving sats confirm."),
    page.notes.join(" | "),
  );
  // Once that deposit has confirmed, the wait is over.
  const confirmed = {
    "/balance": { onchain: 30000, lightning: 200000, splicingSats: 0 },
    "/utxos": [{ height: 800000, valueSats: 30000 }],
  };
  ({ client } = fixture({ ...confirmed, "/api/wallets/wallet-1": wait("unconfirmed") }));
  note = (await client.snapshot()).notes.find((n) => n.startsWith("30,000 sats confirmed"));
  assert.match(note, /Moving them now/);
  // The fee leaves too little to move: nothing moves until it drops.
  ({ client } = fixture({ ...confirmed, "/api/wallets/wallet-1": wait("quote-too-small") }));
  note = (await client.snapshot()).notes.find((n) => n.startsWith("30,000 sats confirmed"));
  assert.match(note, /Waiting for a lower network fee/);
  // Once the money has moved, a decision left on the record says nothing.
  for (const lastChannelize of [
    { action: "wait", reason: "quote-too-small", at: NOW - 1000 },
    { action: "splice-in", amountSats: 28000, at: NOW - 1000 },
  ]) {
    ({ client } = fixture({
      "/balance": { onchain: 0, lightning: 228000, splicingSats: 0 },
      "/utxos": [],
      "/api/wallets/wallet-1": withLfbw({ lastChannelize }),
    }));
    notes = (await client.snapshot()).notes;
    assert.ok(!notes.some((n) => /sats confirmed/.test(n)), notes.join(" | "));
  }
});

test("diagnostics gather the engine's figures in one read and never carry secrets", async () => {
  const { client } = fixture({
    "/info": { blockHeight: 800123, pendingCloseBalanceSats: 0, erroredBalanceSats: 0 },
    "/health": { electrumConnected: true },
    "/graph/info": { nodeCount: 5244, channelCount: 27537, lastSyncAt: 1790000000000 },
    "/direct-funding/config": {
      lspPubkey: PK,
      lspHost: "relay.example",
      lspPort: 9102,
      allowSplice: true,
      allowUnpairedSplice: true,
      unpairedSpliceDepth: 3,
      minAmountSat: 5000,
    },
  });
  const d = await client.diagnostics();
  assert.equal(d.blockHeight, 800123);
  assert.equal(d.electrumConnected, true);
  assert.equal(d.primaryConnected, true);
  assert.equal(d.sendableSats, 190000);
  assert.equal(d.channels[0].withPrimary, true);
  assert.equal(d.channels[0].state, "NORMAL");
  assert.equal(d.directFunding.allowUnpairedSplice, true);
  assert.equal(d.utxos[0].valueSats, 2000);
  assert.deepEqual(d.graph, { nodes: 5244, channels: 27537, lastSyncAt: 1790000000000 });
  assert.equal(JSON.stringify(d).includes("fixture-word"), false);
  // A read that fails leaves its field null rather than failing the whole picture.
  const { client: partial } = fixture({ "/direct-funding/config": new Error("no") });
  assert.equal((await partial.diagnostics()).directFunding, null);
  assert.equal((await partial.diagnostics()).graph, null, "an engine without /graph/info");
  assert.deepEqual(Object.keys(await new DemoWalletClient().diagnostics()).sort(), ["checkedAt", "demo"]);
});

test("a unified request with an invoice and an envelope goes over Lightning when it can, else by direct funding", async () => {
  const unified = () =>
    `bitcoin:${ADDRESS}?amount=0.0001&lightning=${INVOICE}&bgnq=${encodeFundingEnvelope({
      nodeId: PK,
      expiresAt: NOW + 600000,
      amountSats: 10000,
    })}`;
  // Enough Lightning: the invoice is the payment, the coin stays put.
  const { client: lightning, calls } = embeddedFixture({ "/utxos": CONFIRMED_COIN });
  const overLightning = await lightning.prepareSend({ request: unified() });
  assert.equal(overLightning.route, "lightning");
  assert.equal(overLightning.method, undefined);
  assert.ok(!calls.some((c) => c.path === "/direct-funding/send"));
  // No Lightning to send with: the coin funds the recipient's channel.
  const { client: fresh, calls: freshCalls } = embeddedFixture({
    "/utxos": CONFIRMED_COIN,
    "/liquidity": { sendableSats: 0 },
    "/payment/estimate": new Error("Unable to estimate payment"),
    "/direct-funding/send": { offerId: "dd".repeat(16), status: "SIGNED_PENDING", fundingTxid: "ef".repeat(32) },
  });
  const direct = await fresh.prepareSend({ request: unified() });
  assert.equal(direct.route, "bitcoin");
  assert.equal(direct.method, "direct-funding");
  assert.equal((await fresh.send(direct)).status, "pending");
  assert.ok(!freshCalls.some((c) => c.path === "/payment/estimate"));
  // No coin and no Lightning: the Lightning refusal stands, unchanged.
  const { client: broke } = embeddedFixture({
    "/liquidity": { sendableSats: 0 },
    "/payment/estimate": new Error("Unable to estimate payment"),
  });
  await assert.rejects(broke.prepareSend({ request: unified() }));
});

test("embedded receiving prepares an offline invoice and preserves its coverage after saving", async () => {
  const terms = { available:true, peer:PK, amountSats:10000, feeSats:0, terms:{feeBaseMsat:0,feePpm:0}, expiresAt:NOW+60000 };
  const {client,calls}=embeddedFixture({
    "/api/config":{offlineReceiveAvailable:true},
    "/receive/quote":terms,
    "/receive/invoice":{bolt11:INVOICE,paymentHash:HASH,offlineReceive:true},
  });
  const quote=await client.quoteReceive({amountSats:10000,mode:"offline"});
  const request=await client.receive(quote);
  assert.equal(request.offlineReceive,true);
  const create=calls.find(c=>c.path==="/receive/invoice");
  assert.deepEqual(create.body.quote,terms);assert.equal(create.body.requestId,quote.id);
  assert.equal(create.body.peer, PK);
  assert.equal(new URLSearchParams(calls.find(c => c.path === "/receive/quote").query).get("peer"), PK);
  assert.ok(!calls.some(c=>["/invoice/create","/jit/invoice","/direct-funding/request"].includes(c.path)));
});
test("unsupported offline provider never silently downgrades to an online-only invoice",async()=>{
  const {client,calls}=embeddedFixture({"/api/config":{offlineReceiveAvailable:true},"/receive/quote":Object.assign(Error("Your node did not answer the receive request."),{code:"RECEIVE_UNAVAILABLE"})});
  await assert.rejects(client.quoteReceive({amountSats:10000,mode:"offline"}),{code:"RECEIVE_UNAVAILABLE"});
  assert.ok(!calls.some(c=>["/invoice/create","/jit/invoice","/address/new"].includes(c.path)));
  await assert.rejects(client.quoteReceive({mode:"offline"}),{code:"AMOUNT_REQUIRED"});
});
test("embedded receiving defaults to JIT with no channel and never asks the offline lane", async () => {
  const { client, calls } = embeddedFixture({
    "/api/config": { offlineReceiveAvailable: true },
    "/channels": [],
    "/jit/quote": {
      accepted: true,
      withinCeilings: true,
      flatFeeSat: 10,
      feePpm: 101,
      feeSats: 12,
    },
  });
  const quote = await client.quoteReceive({ amountSats: 10000 });
  assert.equal(quote.netSats, 9988);
  const request = await client.receive(quote);
  assert.equal(request.offlineReceive, undefined);
  assert.equal(request.feeSats, 12);
  assert.equal(calls.find((call) => call.path === "/jit/invoice").body.feeMode, "skim");
  assert.equal(
    calls.filter((call) => call.path === "/direct-funding/request").length,
    1,
  );
  assert.ok(
    !calls.some((call) =>
      ["/api/config", "/receive/quote", "/receive/invoice", "/invoice/create"].includes(call.path),
    ),
  );
});
test("embedded receiving defaults to a plain invoice over existing inbound", async () => {
  const { client, calls } = embeddedFixture({
    "/api/config": { offlineReceiveAvailable: true },
  });
  const quote = await client.quoteReceive({ amountSats: 10000 });
  assert.equal(quote.feeSats, 0);
  const request = await client.receive(quote);
  assert.equal(request.offlineReceive, undefined);
  assert.equal(calls.filter((call) => call.path === "/invoice/create").length, 1);
  assert.ok(
    !calls.some((call) =>
      ["/api/config", "/receive/quote", "/receive/invoice", "/jit/quote", "/jit/invoice"].includes(call.path),
    ),
  );
});

test("explicit unified receive uses JIT and direct funding despite advertised offline support", async () => {
  const { client, calls } = embeddedFixture({
    "/api/config": { offlineReceiveAvailable: true },
    "/channels": [],
    "/jit/quote": {
      accepted: true,
      withinCeilings: true,
      flatFeeSat: 10,
      feePpm: 101,
      feeSats: 12,
    },
  });
  const quote = await client.quoteReceive({
    amountSats: 10000,
    mode: "unified",
  });
  assert.equal(quote.netSats, 9988);
  assert.ok(calls.every((call) => call.method === "GET"));
  await assert.rejects(client.receive({ ...quote, mode: "offline" }), {
    code: "REVIEW_CHANGED",
  });
  const request = await client.receive(quote);
  const parsed = parsePayment(request.uri, { network: "mainnet", now: NOW });
  assert.equal(parsed.kind, "onchain");
  assert.equal(parsed.address, ADDRESS);
  assert.equal(parsed.lightning.invoice, INVOICE);
  assert.equal(parsed.funding.amountSats, 10000);
  assert.equal(request.feeSats, 12);
  assert.equal(request.offlineReceive, undefined);
  const body = calls.find((call) => call.path === "/jit/invoice").body;
  assert.equal(body.feeMode, "skim");
  assert.equal(body.maxFlatFeeSat, 10);
  assert.equal(body.maxFeePpm, 101);
  assert.equal(
    calls.filter((call) => call.path === "/direct-funding/request").length,
    1,
  );
  assert.ok(
    !calls.some((call) =>
      ["/receive/quote", "/receive/invoice", "/invoice/create"].includes(call.path),
    ),
  );
  await assert.rejects(client.receive(quote), { code: "INVALID_REVIEW" });
});

test("explicit unified receive reuses inbound capacity and includes direct funding", async () => {
  const { client, calls } = embeddedFixture({
    "/api/config": { offlineReceiveAvailable: true },
  });
  const quote = await client.quoteReceive({
    amountSats: 10000,
    mode: "unified",
  });
  assert.equal(quote.feeSats, 0);
  const request = await client.receive(quote);
  const parsed = parsePayment(request.uri, { network: "mainnet", now: NOW });
  assert.equal(parsed.kind, "onchain");
  assert.equal(parsed.lightning.invoice, INVOICE);
  assert.equal(parsed.funding.amountSats, 10000);
  assert.equal(request.offlineReceive, undefined);
  assert.equal(calls.filter((call) => call.path === "/invoice/create").length, 1);
  assert.equal(
    calls.filter((call) => call.path === "/direct-funding/request").length,
    1,
  );
  assert.ok(
    !calls.some((call) =>
      ["/receive/quote", "/receive/invoice", "/jit/quote", "/jit/invoice"].includes(call.path),
    ),
  );
});

test("invalid receive modes fail before any network request", async () => {
  for (const make of [fixture, embeddedFixture]) {
    const { client, calls } = make();
    for (const mode of ["auto", "", null, false, 1, {}]) {
      await assert.rejects(client.quoteReceive({ amountSats: 10000, mode }), {
        code: "INVALID_PARAMS",
      });
    }
    assert.equal(calls.length, 0);
    assert.equal(client._receiveQuotes.size, 0);
  }
  await assert.rejects(
    new DemoWalletClient().quoteReceive({ amountSats: 10000, mode: "auto" }),
    { code: "INVALID_PARAMS" },
  );
});

test("explicit offline receive requires advertised support without falling back", async () => {
  for (const make of [fixture, embeddedFixture]) {
    for (const advertised of [undefined, false, "true"]) {
      const { client, calls } = make({
        "/api/config": { offlineReceiveAvailable: advertised },
      });
      await assert.rejects(
        client.quoteReceive({ amountSats: 10000, mode: "offline" }),
        { code: "RECEIVE_UNAVAILABLE" },
      );
      assert.ok(calls.every((call) => call.method === "GET"));
      assert.ok(
        !calls.some((call) => ["/receive/quote", "/jit/quote"].includes(call.path)),
      );
      assert.equal(client._receiveQuotes.size, 0);
    }
  }
  await assert.rejects(
    new DemoWalletClient().quoteReceive({ amountSats: 10000, mode: "offline" }),
    { code: "RECEIVE_UNAVAILABLE" },
  );
});

test("explicit offline receive retains its reservation when advertised", async () => {
  const terms = {
    available: true,
    peer: PK,
    amountSats: 10000,
    feeSats: 0,
    terms: { feeBaseMsat: 0, feePpm: 0 },
    expiresAt: NOW + 60000,
  };
  for (const make of [fixture, embeddedFixture]) {
    const { client, calls } = make({
      "/api/config": { offlineReceiveAvailable: true },
      "/receive/quote": terms,
      "/receive/invoice": {
        bolt11: INVOICE,
        paymentHash: HASH,
        offlineReceive: true,
      },
    });
    const quote = await client.quoteReceive({ amountSats: 10000, mode: "offline" });
    const request = await client.receive(quote);
    assert.equal(request.offlineReceive, true);
    const create = calls.find((call) => call.path === "/receive/invoice");
    assert.deepEqual(create.body.quote, terms);
    assert.equal(create.body.requestId, quote.id);
    assert.ok(
      !calls.some((call) =>
        ["/invoice/create", "/jit/invoice", "/direct-funding/request"].includes(call.path),
      ),
    );
  }
});

test("channel recovery import requires an explicit phrase and supported browser engine", async () => {
  const mnemonic = new Array(12).fill("fixture-only").join(" ");
  const { client, calls } = embeddedFixture({
    "/api/config": { recoveryAutoApplyAvailable: true },
    "POST /api/wallets": { record, mnemonic },
  });
  const created = await client.createWallet({ mnemonic, recoveryAutoApply: true });
  assert.equal(created.id, record.id);
  const creations = calls.filter(c => c.path === "/api/wallets" && c.method === "POST");
  assert.equal(creations.length, 1);
  assert.equal(creations[0].body.recoveryAutoApply, true);
  assert.equal(creations[0].body.mnemonic, mnemonic);
  assert.equal(creations[0].body.recoveryMode, "peer-storage");
  assert.equal(calls[0].path, "/api/config");
  for (const make of [fixture, embeddedFixture]) {
    const unsupported = make({ "/api/config": { recoveryAvailable: true } });
    await assert.rejects(unsupported.client.createWallet({ mnemonic, recoveryAutoApply: true }), { code: "RECOVERY_UNAVAILABLE" });
    assert.ok(unsupported.calls.every(c => c.method === "GET"));
  }
});

test("invalid or empty import phrases never fall through to fresh wallet creation", async () => {
  const { client, calls } = embeddedFixture();
  for (const mnemonic of ["", "   ", null, 42, [], "too few words"]) {
    await assert.rejects(client.createWallet({ mnemonic }), { code: "INVALID_MNEMONIC" });
  }
  await assert.rejects(client.createWallet({ recoveryAutoApply: true }), { code: "INVALID_MNEMONIC" });
  await assert.rejects(client.createWallet({ recoveryAutoApply: "true" }), { code: "INVALID_PARAMS" });
  assert.equal(calls.length, 0);
  const demo = new DemoWalletClient();
  await assert.rejects(demo.createWallet({ mnemonic: "fixture phrase" }), { code: "DEMO_ONLY" });
});

test("ordinary wallet creation never opts into automatic capsule import", async () => {
  const { client, calls } = embeddedFixture({ "POST /api/wallets": { record } });
  await client.createWallet();
  const create = calls.find(c => c.path === "/api/wallets");
  assert.equal("recoveryAutoApply" in create.body, false);
  assert.equal("mnemonic" in create.body, false);
});

const recoveryFixture = () => ({
  mode: "peer-storage", state: "running", importPending: false, importComplete: true,
  autoApply: { enabled: true, phase: "idle", lastReason: null },
  capsules: { candidates: 1, best: { channelCount: 1, secretCapsule: "not-for-ui" } },
  guardians: [{ auth: "not-for-ui" }],
  node: { channels: [{ channelId: HASH, status: "restore_recency_unproven", restoreRecencyUnproven: true, secret: "not-for-ui" }] },
});

test("recovery progress preserves restrictions across reopen and excludes private backup data", async () => {
  const { client, calls } = embeddedFixture({ "/recovery/status": recoveryFixture() });
  assert.deepEqual(await client.getRecoveryStatus(), {
    mode: "peer-storage", state: "running", importPending: false, importComplete: true,
    autoApply: { enabled: true, phase: "idle", lastReason: null },
    capsuleCount: 1, backupChannelCount: 1,
    channels: [{ channelId: HASH, status: "restore_recency_unproven", restoreRecencyUnproven: true, fundingUnidentified: false }],
  });
  assert.ok(calls.every(c => c.method === "GET"));
  const demo = await new DemoWalletClient().getRecoveryStatus();
  assert.equal(demo.state, "disabled");
  assert.equal(demo.importComplete, false);
});

test("incomplete recovery status never appears successfully restored", async () => {
  for (const bad of [null, {}, { ...recoveryFixture(), autoApply: {} },
    { ...recoveryFixture(), node: { channels: [{ channelId: "bad", status: "ready" }] } }]) {
    const { client } = embeddedFixture({ "/recovery/status": () => bad });
    await assert.rejects(client.getRecoveryStatus(), { code: "INVALID_RESPONSE" });
  }
});

test("recovery progress rejects an answer from a previously selected wallet", async () => {
  const { client } = embeddedFixture({ "/recovery/status": () => {
    client.selectWallet("another-wallet");
    return recoveryFixture();
  } });
  await assert.rejects(client.getRecoveryStatus(), { code: "WALLET_CHANGED" });
});

test("the snapshot carries how much an offline receive can take only when the engine says", async () => {
  const { client } = embeddedFixture({ "/receive/offline": { maxSats: 30000 } });
  assert.equal((await client.snapshot()).balance.offlineReceivableSats, 30000);
  const { client: none } = embeddedFixture({ "/receive/offline": { maxSats: 0 } });
  assert.equal((await none.snapshot()).balance.offlineReceivableSats, 0);
  // A host's daemon has no such route: unknown, not 0.
  const { client: host } = fixture();
  assert.equal("offlineReceivableSats" in (await host.snapshot()).balance, false);
  const { client: odd } = embeddedFixture({ "/receive/offline": { maxSats: -1 } });
  assert.equal("offlineReceivableSats" in (await odd.snapshot()).balance, false);
});

test("a host's direct-funding answer to an offline quote is refused before the review", async () => {
  const { client, calls } = fixture({
    "/api/config": { offlineReceiveAvailable: true },
    "/receive/quote": { available: true, mode: "direct-funding", peer: PK, amountSats: 10000, feeSats: 0, minAmountSat: 5000, expiresAt: NOW + 60000 },
  });
  await assert.rejects(client.quoteReceive({ amountSats: 10000, mode: "offline" }), {
    code: "RECEIVE_UNAVAILABLE",
    message: /No channel can hold an offline receive right now/,
  });
  assert.ok(!calls.some((c) => ["/receive/invoice", "/invoice/create", "/jit/invoice"].includes(c.path)));
});

test("a Lightning send checks what can be sent before asking for a route", async () => {
  // A primary that is away leaves the channel unable to send, which is not a
  // low balance and must not read as one.
  const { client: away, calls: awayCalls } = embeddedFixture({
    "/liquidity": { sendableSats: 0 },
    "/peers": [],
  });
  await assert.rejects(away.prepareSend({ request: INVOICE }), {
    code: "PRIMARY_DOWN",
    message: /primary node needs to reconnect/,
  });
  assert.ok(!awayCalls.some((c) => c.path === "/payment/estimate"));
  // Connected but short: the balance refusal, before any estimate.
  const { client: short, calls: shortCalls } = embeddedFixture({
    "/liquidity": { sendableSats: 5000 },
  });
  await assert.rejects(short.prepareSend({ request: INVOICE }), {
    code: "INSUFFICIENT_FUNDS",
  });
  assert.ok(!shortCalls.some((c) => c.path === "/payment/estimate"));
  // Enough for the amount but not the fee: refused after the estimate.
  const { client: fee } = embeddedFixture({
    "/liquidity": { sendableSats: 10003 },
  });
  await assert.rejects(fee.prepareSend({ request: INVOICE }), {
    code: "INSUFFICIENT_FUNDS",
  });
  // The engine's own reason for a missing route reaches the caller unchanged.
  const reason = Object.assign(
    new Error("No route found. The recipient is not in this wallet's map of the Lightning network."),
    { code: "NO_ROUTE" },
  );
  const { client: noRoute } = embeddedFixture({ "/payment/estimate": reason });
  await assert.rejects(noRoute.prepareSend({ request: INVOICE }), {
    code: "NO_ROUTE",
    message: /not in this wallet's map/,
  });
});

test("the Lightning fee cap never falls below the route the estimate priced", async () => {
  // The engine floors the estimate to whole sats and enforces the cap in
  // msat: a 1,024 msat route estimated as 1 sat was refused at a 1,000 msat
  // cap with "Route fee exceeds maximum". The cap now has headroom.
  const { client, calls } = embeddedFixture({
    "/payment/estimate": { estimatedFeeSats: 1 },
  });
  const review = await client.prepareSend({ request: INVOICE });
  assert.equal(review.estimatedFeeSats, 1);
  assert.equal(review.feeSats, 1 + LIGHTNING_FEE_HEADROOM_SATS);
  assert.equal(review.feeLabel, "Maximum routing fee");
  await client.send(review);
  const payment = calls.find((c) => c.path === "/invoice/pay-safe");
  assert.ok(payment.body.maxFeeSats * 1000 >= 1024, "the priced route fits under the cap");
  // Bitcoin sends carry no estimate field: their fee is the network fee.
  const onchain = await embeddedFixture().client.prepareSend({ request: ADDRESS, amountSats: 2000 });
  assert.equal("estimatedFeeSats" in onchain, false);
});

test("concurrent ACTIVE and DRAINING reservations preserve authoritative ordinary capacity", async () => {
  for (const state of ["ACTIVE", "DRAINING"]) {
    const { client } = embeddedFixture({
      "/balance": { onchain: 0, lightning: 200000, splicingSats: 0 },
      "/liquidity": { sendableSats: 190000 },
      "/channels": [{ ...channel, remoteBalanceSats: 80000, isOpener: true, remoteReserveSats: 0, ffor: {
        state, concurrent: true, concurrentVersion: 2, reservedInboundSats: 20000, unresolvedSlots: 1,
      } }],
      "/receive/offline": { maxSats: 0, available: true, reason: null },
    });
    const snapshot = await client.snapshot();
    assert.equal(snapshot.balance.totalSats, 200000);
    assert.equal(snapshot.balance.availableSats, 190000);
    assert.equal(snapshot.balance.receivableSats, 80000);
    assert.equal(snapshot.balance.pendingSats, 0);
    assert.equal(snapshot.balance.offlineReceivableSats, 0);
    assert.equal(snapshot.balance.reservedInboundSats, 20000);
    assert.equal(snapshot.balance.unresolvedOfflineSlots, 1);
    assert.equal(snapshot.offlineReservations[0].state, state);
    assert.equal(snapshot.primary.offlineReceiveAvailable, true);
  }
});
test("public wallet records preserve per-primary availability and refusal reasons", async () => {
  for (const available of [true, false, null]) {
    const rec = { ...record, lfbw: { ...record.lfbw, offlineReceiveAvailable: available, offlineReceiveReason: available === false ? 'Settlement disabled' : null } };
    const { client } = embeddedFixture({ "/api/wallets": [rec], "/api/wallets/wallet-1": rec });
    const [wallet] = await client.listWallets();
    assert.equal(wallet.lfbw.offlineReceiveAvailable, available);
    assert.equal(wallet.lfbw.offlineReceiveReason, rec.lfbw.offlineReceiveReason);
    assert.equal((await client.snapshot()).primary.offlineReceiveAvailable, available);
  }
  const { client } = embeddedFixture();
  const snapshot = await client.snapshot();
  assert.equal('reservedInboundSats' in snapshot.balance, false);
  assert.equal('offlineReceiveAvailable' in snapshot.primary, false);
});
test("an interrupted offline receive refreshes under its original request ID and concurrent profile", async () => {
  let attempts = 0;
  const terms = { available: true, peer: PK, amountSats: 10000, feeSats: 0, concurrentVersion: 2,
    terms: { feeBaseMsat: 0, feePpm: 0, concurrentVersion: 2 }, expiresAt: NOW + 60000 };
  const { client, calls } = embeddedFixture({
    "/api/config": { offlineReceiveAvailable: true },
    "/receive/quote": terms,
    "/receive/invoice": () => {
      if (++attempts === 1) throw Object.assign(Error('Payment round pending'), { code: 'RECEIVE_PENDING' });
      return { bolt11: INVOICE, paymentHash: HASH, offlineReceive: true, concurrentVersion: 2 };
    },
  });
  const quote = await client.quoteReceive({ amountSats: 10000, mode: 'offline' });
  await assert.rejects(client.receive(quote), { code: 'RECEIVE_PENDING' });
  const refreshed = await client.quoteReceive({ amountSats: 10000, mode: 'offline', requestId: quote.id });
  assert.equal(refreshed.id, quote.id);
  assert.equal(refreshed.concurrentVersion, 2);
  assert.equal((await client.receive(refreshed)).offlineReceive, true);
  assert.ok(calls.filter(c => c.path === '/receive/quote').every(c => c.query.includes(`requestId=${quote.id}`)));
  assert.ok(calls.filter(c => c.path === '/receive/invoice').every(c => c.body.requestId === quote.id));
  assert.ok(!calls.some(c => ['/invoice/create', '/jit/invoice', '/direct-funding/request'].includes(c.path)));
});


test("offline registration retries keep the original request after a lost acknowledgement", async () => {
  for (const persisted of [true, false]) {
    let saved;
    let attempted;
    let saves = 0;
    const { client, calls } = embeddedFixture({
      "/api/config": { offlineReceiveAvailable: true },
      "/receive/quote": { available: true, peer: PK, amountSats: 10000, concurrentVersion: 2, expiresAt: NOW + 60000 },
      "/receive/invoice": { bolt11: INVOICE, paymentHash: HASH, offlineReceive: true },
      "GET /receive/requests": () => ({ requests: saved ? [saved] : [] }),
      "POST /receive/requests": ({ request }) => {
        if (++saves === 1) {
          attempted = { ...request, createdAt: NOW };
          if (persisted) saved = attempted;
          throw Error("Connection lost");
        }
        const { createdAt, ...original } = attempted;
        assert.deepEqual(request, original);
        saved = { ...request, createdAt: NOW };
        return { request: saved };
      },
    });
    // The entire accepted request ID range must round-trip through storage.
    const quote = await client.quoteReceive({ amountSats: 10000, description: "Same invoice", mode: "offline", requestId: "r".repeat(160) });
    await assert.rejects(client.receive(quote), { code: "REQUEST_SAVE_FAILED" });
    await assert.rejects(client.quoteReceive({ amountSats: 10000, description: "Changed", mode: "offline", requestId: quote.id }), { code: "INVALID_REVIEW" });
    const refreshed = await client.quoteReceive({ amountSats: 10000, description: "Same invoice", mode: "offline", requestId: quote.id });
    const recovered = await client.receive(refreshed);
    assert.equal(recovered.id, quote.id);
    assert.equal(recovered.uri, attempted.uri);
    assert.equal(calls.filter(c => c.path === "/address/new").length, 1);
    assert.equal(calls.filter(c => c.path === "/receive/invoice").length, 2);
    assert.ok(calls.filter(c => c.path === "/receive/invoice").every(c => c.body.peer === PK));
  }
});


test("offline registration recovery refuses expired or closing invoices", async () => {
  for (const persisted of [true, false]) {
    for (const expired of [true, false]) {
      let saved;
      let closing = false;
      const { client, setNow } = embeddedFixture({
        "/api/config": { offlineReceiveAvailable: true },
        "/receive/quote": { available: true, peer: PK, amountSats: 10000, concurrentVersion: 2, expiresAt: NOW + 3600000 },
        "/receive/invoice": () => {
          if (closing) throw Object.assign(Error("The reservation is closing"), { code: "RECEIVE_UNAVAILABLE" });
          return { bolt11: INVOICE, paymentHash: HASH, offlineReceive: true };
        },
        "GET /receive/requests": () => ({ requests: saved ? [saved] : [] }),
        "POST /receive/requests": ({ request }) => {
          if (persisted) saved = { ...request, createdAt: NOW };
          throw Error("Connection lost");
        },
      });
      const quote = await client.quoteReceive({ amountSats: 10000, mode: "offline" });
      await assert.rejects(client.receive(quote), { code: "REQUEST_SAVE_FAILED" });
      if (expired) setNow(NOW + 3600001);
      else closing = true;
      const refreshed = await client.quoteReceive({ amountSats: 10000, mode: "offline", requestId: quote.id });
      await assert.rejects(client.receive(refreshed), { code: expired ? "INVOICE_EXPIRED" : "RECEIVE_UNAVAILABLE" });
    }
  }
});

test('primary diagnostics identify Iroh paths and a selected Tor fallback', async () => {
 const iro = `${PK}@iroh:${'b'.repeat(64)}`;
 const rec = { ...record, lfbw: { ...record.lfbw, primaryUri: iro, primaryFallbackUri: DEFAULT_PRIMARY_URI } };
 for (const path of ['direct', 'relay']) {
  const { client } = fixture({ '/api/wallets/wallet-1': rec, '/peers': [{ pubkey: PK, state: 'connected', transport: 'iroh', iroh: { path, rttMs: 42 } }] });
  const report = await client.diagnostics();
  assert.equal(report.primaryTransport, `iroh-${path}`);
  assert.equal(report.primaryRttMs, 42);
 }
 const { client } = fixture({ '/api/wallets/wallet-1': rec, '/peers': [{ pubkey: PK, state: 'connected', transport: 'tcp', host: 'b'.repeat(64) }] });
 assert.equal((await client.diagnostics()).primaryTransport, 'tor');
});

test('primary diagnostics name a Porch link as a WebSocket connection to the relay', async () => {
 const porch = `${PK}@wss://relay.example/v1/p/${'k'.repeat(32)}`;
 const rec = { ...record, lfbw: { ...record.lfbw, primaryUri: porch } };
 const { client } = fixture({ '/api/wallets/wallet-1': rec, '/peers': [{ pubkey: PK, state: 'connected', transport: 'ws', host: 'relay.example', port: 443 }] });
 const report = await client.diagnostics();
 assert.equal(report.primaryTransport, 'ws');
 assert.equal(report.primaryConnected, true);
});


test("primary update persists and clears same-key Iroh fallback before sending configuration", async () => {
  const uri = `${PK}@iroh:${"b".repeat(64)}`;
  const { client, calls } = fixture({ "PATCH /api/wallets/wallet-1": record });
  await client.updatePrimary(uri, DEFAULT_PRIMARY_URI);
  assert.equal(
    calls.find((c) => c.method === "PATCH").body.lfbw.primaryFallbackUri,
    DEFAULT_PRIMARY_URI
  );
  assert.equal(calls.find((c) => c.method === "PATCH").body.tor, true);
  await client.updatePrimary(uri);
  assert.equal(
    calls.filter((c) => c.method === "PATCH").at(-1).body.lfbw
      .primaryFallbackUri,
    null
  );
  const before = calls.length;
  await assert.rejects(
    client.updatePrimary(
      uri,
      DEFAULT_PRIMARY_URI.replace(PK, "03" + "c".repeat(64))
    ),
    { code: "INVALID_PRIMARY" }
  );
  assert.equal(calls.length, before);
});

const OPEN_INVOICE = bech32Encode("lnbc", new Array(111).fill(0));
function maxFixture(overrides = {}, options = {}) {
  let budget = "190000001";
  const state = fixture({
    "/liquidity": () => ({ sendableSats: 195000, maxSendableSats: Number(BigInt(budget) / 1000n) }),
    "/channels": () => [{ ...channel, localBalanceSats: Number(BigInt(budget) / 1000n), localReserveWaived: true, isOpener: false }],
    "/invoice/decode": { paymentHash: HASH, amountSats: null, timestamp: NOW / 1000 - 60, expiry: 3600 },
    "/invoice/pay-all/quote": ({ maxFeeMsat }) => ({
      debitMsat: budget, maxFeeMsat, minRecipientMsat: (BigInt(budget) - BigInt(maxFeeMsat)).toString(),
      routeFound: true, remainderMsat: "0", searchExhausted: false,
    }),
    "/invoice/pay-all": ({ debitMsat, maxFeeMsat }) => ({
      paymentHash: HASH, status: "COMPLETED", amountSats: Number(BigInt(debitMsat) / 1000n),
      payAll: { debitMsat, maxFeeMsat, deliveredMsat: (BigInt(debitMsat) - 1701n).toString(), feeMsat: "1701", remainderMsat: "0" },
    }),
    ...overrides,
  }, options);
  return { ...state, setBudget(value) { budget = value; } };
}

test("send max quote holds no review; prepare freezes msat bounds and sends no later receipt", async () => {
  const { client, calls, setBudget } = maxFixture();
  const quote = await client.quoteMax({ request: OPEN_INVOICE });
  assert.deepEqual(quote, { amountSats: 188100, keptSats: 0, keptReason: "none" });
  assert.equal(client._sendReviews.size, 0);
  const review = await client.prepareSend({ request: OPEN_INVOICE, max: true });
  assert.equal(review.max, true);
  assert.equal(review.debitMsat, "190000001");
  assert.equal(review.maxFeeMsat, "1900000");
  assert.equal(review.debitSats, 190001);
  assert.equal(review.totalSats, 190001);
  assert.equal(review.minRecipientSats, 188100);
  assert.equal(review.maxFeeSats, 1900);
  setBudget("210000999");
  const sent = await client.send(review);
  assert.equal(sent.status, "completed");
  assert.equal(sent.amountSats, 189998);
  assert.equal(sent.feeSats, 2);
  assert.equal(sent.feeEstimated, false);
  assert.deepEqual(sent.payAll, { debitMsat: "190000001", maxFeeMsat: "1900000", deliveredMsat: "189998300", feeMsat: "1701", remainderMsat: "0" });
  assert.deepEqual(calls.find((call) => call.path === "/invoice/pay-all").body, {
    bolt11: OPEN_INVOICE, debitMsat: "190000001", maxFeeMsat: "1900000",
  });
  assert.equal(calls.some((call) => call.path === "/payment/estimate" || call.path === "/invoice/pay-safe"), false);
});

test("send max exact figures survive a restart and an older payment read", async () => {
  let saved = [];
  const store = { load: () => saved, save: (_id, rows) => { saved = structuredClone(rows); } };
  const first = maxFixture({}, { store });
  first.setBudget("9007199254740993");
  const review = await first.client.prepareSend({ request: OPEN_INVOICE, max: true });
  const sent = await first.client.send(review);
  assert.equal(sent.payAll.debitMsat, "9007199254740993");
  assert.equal(sent.payAll.deliveredMsat, "9007199254739292");
  assert.equal(saved.length, 1, "the result is durable before send returns");
  assert.deepEqual(saved[0].payAll, sent.payAll);
  const next = maxFixture({ "/payments": [{ paymentHash: HASH, direction: "OUTGOING", status: "COMPLETED", amountSats: 9007199254740, createdAt: NOW / 1000 }] }, { store });
  const snapshot = await next.client.snapshot();
  const rows = snapshot.activity.filter((row) => row.paymentHash === HASH);
  assert.equal(rows.length, 1);
  assert.deepEqual(rows[0].payAll, sent.payAll);
  assert.equal(rows[0].amountSats, sent.amountSats);
  assert.equal(rows[0].feeSats, sent.feeSats);
  const reread = maxFixture({}, { store });
  const pruned = (await reread.client.snapshot()).activity.filter((row) => row.paymentHash === HASH);
  assert.equal(pruned.length, 1);
  assert.deepEqual(pruned[0].payAll, sent.payAll);
});

test("send max rejects fixed requests and conflicting amount entry", async () => {
  const { client } = maxFixture();
  for (const request of [INVOICE, `bitcoin:${ADDRESS}?amount=0.0001`, `bitcoin:${ADDRESS}?lightning=${INVOICE}`]) {
    await assert.rejects(client.prepareSend({ request, max: true }), { code: "MAX_FIXED_AMOUNT" });
    await assert.rejects(client.quoteMax({ request }), { code: "MAX_FIXED_AMOUNT" });
  }
  await assert.rejects(client.prepareSend({ request: OPEN_INVOICE, max: true, amountSats: 50 }), { code: "AMOUNT_CONFLICT" });
  const mismatched = maxFixture({ "/invoice/decode": { paymentHash: HASH, amountSats: 50 } });
  await assert.rejects(mismatched.client.quoteMax({ request: OPEN_INVOICE }), { code: "MAX_FIXED_AMOUNT" });
});

test("send max refuses a named remainder and missing routes without holding reviews", async () => {
  for (const remainder of ["1", "0"]) {
    const { client, calls } = maxFixture({ "/invoice/pay-all/quote": ({ maxFeeMsat }) => ({
      debitMsat: "190000001", maxFeeMsat, minRecipientMsat: (190000001n - BigInt(maxFeeMsat)).toString(),
      remainderMsat: remainder, routeFound: false,
    }) });
    await assert.rejects(client.quoteMax({ request: OPEN_INVOICE }), { code: remainder === "1" ? "PAY_ALL_REMAINDER" : "NO_ROUTE" });
    assert.equal(client._sendReviews.size, 0);
    assert.equal(calls.some((call) => call.path === "/invoice/pay-all"), false);
  }
});

test("send max rejects malformed exact amounts and changed quote caps", async () => {
  for (const value of [190000001, "1e6", "-1", "190000001.0", "2100000000000000001"]) {
    const { client } = maxFixture({ "/invoice/pay-all/quote": { debitMsat: value } });
    await assert.rejects(client.quoteMax({ request: OPEN_INVOICE }), { code: "INVALID_RESPONSE" });
  }
  const { client } = maxFixture({ "/invoice/pay-all/quote": {
    debitMsat: "190000001", maxFeeMsat: "1900001", minRecipientMsat: "188100000", remainderMsat: "0", routeFound: true,
  } });
  await assert.rejects(client.quoteMax({ request: OPEN_INVOICE }), { code: "INVALID_RESPONSE" });
});

test("send max maps a shrunken engine budget to an expired review and allows a fresh quote", async () => {
  const { client, calls } = maxFixture({ "/invoice/pay-all": {
    response: result({ ok: false, error: { code: "PAY_ALL_REVIEW_EXPIRED", message: "budget shrank" } }, 409),
  } });
  const review = await client.prepareSend({ request: OPEN_INVOICE, max: true });
  await assert.rejects(client.send(review), { code: "QUOTE_EXPIRED" });
  await assert.rejects(client.send(review), { code: "INVALID_REVIEW" });
  await client.prepareSend({ request: OPEN_INVOICE, max: true });
  assert.equal(calls.filter((call) => call.path === "/invoice/pay-all").length, 1);
});

test("send max uncertain responses keep the payment locked and never retry", async () => {
  for (const answer of [new Error("timeout"), { status: "COMPLETED", paymentHash: HASH }]) {
    const { client, calls } = maxFixture({ "/invoice/pay-all": answer });
    const review = await client.prepareSend({ request: OPEN_INVOICE, max: true });
    assert.equal((await client.send(review)).status, "uncertain");
    await assert.rejects(client.prepareSend({ request: OPEN_INVOICE, max: true }), { code: "ALREADY_SUBMITTED" });
    assert.equal(calls.filter((call) => call.path === "/invoice/pay-all").length, 1);
  }
});

test("send max address quotes include each destination and retain the post-splice floor", async () => {
  const taproot = bech32Encode("bc", [1, ...convertBits(new Array(32).fill(7), 8, 5, true)], "bech32m");
  for (const address of [ADDRESS, taproot]) {
    const { client, calls } = fixture();
    const chip = await client.quoteMax({ request: address });
    assert.deepEqual(chip, { amountSats: 180000, keptSats: 19775, keptReason: "reserve" });
    assert.equal(client._sendReviews.size, 0);
    const review = await client.prepareSend({ request: address, max: true });
    assert.equal(review.amountSats, 180000);
    const sent = await client.send(review);
    assert.equal(sent.status, "pending");
    assert.equal(calls.filter((call) => call.path === "/channel/splice-quote").every((call) => call.body.address === address), true);
    assert.equal(calls.find((call) => call.path === "/channel/splice-out").body.amountSats, 180000);
  }
});

test("send max address refuses a smaller balance or higher fee before dispatch", async () => {
  for (const moved of [{ feeSats: 225, maxAmountSats: 179999 }, { feeSats: 226, maxAmountSats: 180000 }]) {
    let changed = false;
    const { client, calls } = fixture({ "/channel/splice-quote": () => changed ? moved : { feeSats: 225, maxAmountSats: 180000 } });
    const review = await client.prepareSend({ request: ADDRESS, max: true });
    changed = true;
    await assert.rejects(client.send(review), { code: "QUOTE_EXPIRED" });
    assert.equal(calls.some((call) => call.path === "/channel/splice-out"), false);
  }
});

test("send max explains opener cost and legacy reserves, and requires a connected primary", async () => {
  for (const [waived, reason] of [[true, "commitment-cost"], [false, "reserve"]]) {
    const { client } = maxFixture({ "/channels": [{ ...channel, localBalanceSats: 191402, localReserveWaived: waived, isOpener: true }] });
    const review = await client.prepareSend({ request: OPEN_INVOICE, max: true });
    assert.equal(review.keptSats, 1402);
    assert.equal(review.keptReason, reason);
  }
  const { client } = maxFixture({ "/peers": [] });
  await assert.rejects(client.quoteMax({ request: OPEN_INVOICE }), { code: "PRIMARY_DOWN" });
  await assert.rejects(client.quoteMax({ request: ADDRESS }), { code: "PRIMARY_DOWN" });
});

test("ordinary send includes fee headroom in its shortfall and uses the exact ceiling", async () => {
  const { client, calls } = fixture({ "/liquidity": { sendableSats: 20000, maxSendableSats: 10016 } });
  await assert.rejects(client.prepareSend({ request: INVOICE }), { code: "INSUFFICIENT_FUNDS" });
  assert.equal(calls.some((call) => call.path === "/invoice/pay-safe"), false);
  assert.equal(client._sendReviews.size, 0);
});

test("send max demo has review-free quotes, three bounds, exact results and no balance overrun", async () => {
  const client = new DemoWalletClient();
  const quote = await client.quoteMax({ request: "demo" });
  assert.ok(quote.amountSats > 0);
  assert.equal(client._sendReviews.size, 0);
  const review = await client.prepareSend({ request: "demo", max: true });
  const other = await client.prepareSend({ request: "demo", max: true });
  assert.equal(review.minRecipientSats, quote.amountSats);
  const sent = await client.send(review);
  assert.equal(sent.status, "completed");
  assert.ok(sent.amountSats >= review.minRecipientSats);
  assert.equal(BigInt(sent.payAll.deliveredMsat) + BigInt(sent.payAll.feeMsat), BigInt(review.debitMsat));
  await assert.rejects(client.send(other), { code: "QUOTE_EXPIRED" });
});

test("send max retries reuse the persisted debit and cap after a receipt and restart", async () => {
  let prior = null;
  const overrides = {
    "/payment": () => prior ?? { response: result({ ok: false, error: { code: "NOT_FOUND" } }, 404) },
    "/invoice/pay-all/quote": ({ maxFeeMsat }) => {
      if (prior) assert.equal(maxFeeMsat, prior.payAll.maxFeeMsat);
      const debitMsat = prior?.payAll.debitMsat ?? "190000001";
      return { debitMsat, maxFeeMsat, minRecipientMsat: (BigInt(debitMsat) - BigInt(maxFeeMsat)).toString(), remainderMsat: "0", routeFound: true };
    },
    "/invoice/pay-all": ({ debitMsat, maxFeeMsat }) => {
      prior = { status: "FAILED", paymentHash: HASH, payAll: {
        debitMsat, maxFeeMsat, deliveredMsat: (BigInt(debitMsat) - 1701n).toString(), feeMsat: "1701", remainderMsat: "0",
      } };
      return prior;
    },
  };
  const first = maxFixture(overrides);
  const review = await first.client.prepareSend({ request: OPEN_INVOICE, max: true });
  const failed = await first.client.send(review);
  assert.equal(failed.status, "failed");
  assert.equal(failed.feeEstimated, true);
  first.setBudget("210000999");
  const retry = await first.client.prepareSend({ request: OPEN_INVOICE, max: true });
  assert.equal(retry.debitMsat, review.debitMsat);
  assert.equal(retry.maxFeeMsat, review.maxFeeMsat);
  const restarted = maxFixture(overrides);
  restarted.setBudget("230000999");
  const restored = await restarted.client.prepareSend({ request: OPEN_INVOICE, max: true });
  assert.equal(restored.debitMsat, review.debitMsat);
  assert.equal(restored.maxFeeMsat, review.maxFeeMsat);
});

test("send max pending attempts retain exact planned amounts without calling their fees measured", async () => {
  const payAll = { debitMsat: "190000001", maxFeeMsat: "1900000", deliveredMsat: "189998300", feeMsat: "1701", remainderMsat: "0" };
  for (const status of ["PENDING", "FAILED", "COMPLETED"]) {
    const [row] = mergeActivity({ payments: [{ paymentHash: HASH, status, direction: "OUTGOING", payAll }] }, NOW);
    assert.equal(row.feeEstimated, status !== "COMPLETED");
    assert.deepEqual(row.payAll, payAll);
  }
  const { client } = maxFixture({ "/invoice/pay-all": { paymentHash: HASH, status: "PENDING", payAll } });
  const sent = await client.send(await client.prepareSend({ request: OPEN_INVOICE, max: true }));
  assert.equal(sent.status, "pending");
  assert.equal(sent.feeEstimated, true);
  await assert.rejects(client.quoteMax({ request: OPEN_INVOICE }), { code: "ALREADY_SUBMITTED" });
});

test("send max serializes durable saves so an older snapshot cannot erase its payment", async () => {
  let release;
  let started;
  let writes = 0;
  let saved = [];
  const gate = new Promise((resolve) => { release = resolve; });
  const began = new Promise((resolve) => { started = resolve; });
  const store = {
    load: () => [],
    async save(_id, rows) {
      writes++;
      if (writes === 1) { started(); await gate; }
      saved = structuredClone(rows);
    },
  };
  const { client } = maxFixture({ "/payments": [{ paymentHash: "fe".repeat(32), direction: "INCOMING", status: "COMPLETED", amountSats: 500, createdAt: NOW / 1000 }] }, { store });
  const oldSnapshot = client.snapshot();
  await began;
  const review = await client.prepareSend({ request: OPEN_INVOICE, max: true });
  const send = client.send(review);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(writes, 1, "the newer save waits for the older save");
  release();
  await oldSnapshot;
  const sent = await send;
  assert.equal(saved.length, 2);
  assert.deepEqual(saved.find((row) => row.paymentHash === HASH).payAll, sent.payAll);
  await client.snapshot();
  assert.equal(saved.filter((row) => row.paymentHash === HASH).length, 1);
});

test("send max exact history survives an older overlapping completed snapshot", async () => {
  const payAll = { debitMsat: "190000001", maxFeeMsat: "1900000", deliveredMsat: "189998300", feeMsat: "1701", remainderMsat: "0" };
  let payment = { paymentHash: HASH, status: "COMPLETED", direction: "OUTGOING", amountSats: 190000, createdAt: NOW / 1000 };
  let saved = [];
  const store = { load: () => [], save: (_id, rows) => { saved = structuredClone(rows); } };
  const { client } = maxFixture({ "/payments": () => [structuredClone(payment)] }, { store });
  let release;
  let paused;
  const gate = new Promise((resolve) => { release = resolve; });
  const began = new Promise((resolve) => { paused = resolve; });
  const reconcile = client._reconcileReceiveActivity.bind(client);
  let first = true;
  client._reconcileReceiveActivity = async (input) => {
    if (first) { first = false; paused(); await gate; }
    return reconcile(input);
  };
  const older = client.snapshot();
  await began;
  payment = { ...payment, payAll };
  await client.snapshot();
  release();
  const returned = await older;
  assert.deepEqual(returned.activity.find((row) => row.paymentHash === HASH).payAll, payAll);
  assert.equal(saved.length, 1);
  assert.deepEqual(saved[0].payAll, payAll);
  assert.equal(saved[0].amountSats, 189998);
});

test("send max retained commitment cost stays in total and out of available balance", async () => {
  const { client } = fixture({
    "/balance": { lightning: 1402, onchain: 0, splicingSats: 0 },
    "/liquidity": { maxSendableSats: 0, sendableSats: 1402 },
    "/channels": [{ ...channel, localBalanceSats: 1402, isOpener: true, localReserveWaived: true }],
    "/utxos": [],
  });
  const { balance } = await client.snapshot();
  assert.equal(balance.totalSats, 1402);
  assert.equal(balance.availableSats, 0);
  assert.equal(balance.pendingSats, 0);
});

function drainFixture(overrides = {}, options = {}) {
  let progress;
  const base = (requestId, address) => ({ requestId, address, revision: 1, phase: 'review',
    amountSats: 11200, feeSats: 800, debitSats: 12000, reviewedDebitSats: 12000,
    closeAmountSats: 9500, closeFeeSats: 500, sweepAmountSats: 1700, sweepFeeSats: 300,
    feeEstimated: true, txids: [], createdAt: NOW, expiresAt: NOW + 120000 });
  const f = fixture({
    '/api/config': { drainAvailable: true },
    '/drain/quote': ({requestId, address}) => (progress = base(requestId, address)),
    '/drain/send': ({requestId}) => {
      assert.equal(requestId, progress.requestId);
      progress = {...progress, revision: progress.revision + 1, phase: 'pending', feeEstimated: false, startedAt: NOW,
        txids: ['cd'.repeat(32), 'ef'.repeat(32)]};
      return progress;
    },
    '/drain': () => progress,
    '/drain/cancel': () => (progress = {...progress, revision: progress.revision + 1, phase: 'cancelled'}),
    ...overrides,
  }, options);
  return { ...f, base, get progress() { return progress; }, set progress(next) { progress = next; } };
}

const offlineChannelId = 'aa'.repeat(32);
const forceDetails = {channelId: offlineChannelId, delayBlocks: 144, confirmationHeight: 0, claimConfirmed: false};
const forceInput = {address: ADDRESS, forceCloseChannelId: offlineChannelId};

test('only one explicitly eligible channel offers a manual force close', async () => {
  const home = {...channel, channelId: offlineChannelId, forceCloseAvailable: true};
  for (const channels of [[channel], [home, home], [{...home, channelId: 'unknown'}]]) {
    assert.equal((await drainFixture({'/channels': channels}).client.snapshot()).forceCloseChannelId, undefined);
  }
  const f = drainFixture({'/channels': [home]});
  assert.equal((await f.client.snapshot()).forceCloseChannelId, offlineChannelId);
  const review = await f.client.prepareDrain({address: ADDRESS});
  await f.client.send(review);
  for (const call of f.calls.filter(c => c.path.startsWith('/drain/')))
    assert.equal(Object.hasOwn(call.body, 'forceCloseChannelId'), false);
});

test('force close binds the channel to review and send and restores all four transactions', async () => {
  let saved = [];
  const store = {load: () => saved, save: (_id, rows) => {saved = structuredClone(rows);}};
  const f = drainFixture({
    '/drain/quote': ({requestId, address, forceCloseChannelId}) => {
      assert.equal(forceCloseChannelId, offlineChannelId);
      return f.progress = {...f.base(requestId, address), forceClose: forceDetails};
    },
    '/drain/send': body => {
      assert.deepEqual(body, {requestId: f.progress.requestId, forceCloseChannelId: offlineChannelId});
      return f.progress = {...f.progress, revision: 2, phase: 'pending',
        forceClose: {...forceDetails, confirmationHeight: 80, claimConfirmed: true},
        txids: ['aa', 'bb', 'cc', 'dd'].map(byte => byte.repeat(32))};
    }
  }, {store});
  const review = await f.client.prepareDrain(forceInput);
  assert.deepEqual(review.drain.forceClose, forceDetails);
  assert.match(review.warnings[0], /irreversible/);
  const sent = await f.client.send(review);
  assert.equal(sent.drain.txids.length, 4);
  const next = drainFixture({}, {store});
  const restored = (await next.client.snapshot()).activity.find(row => row.drain);
  assert.deepEqual(restored.drain.forceClose, f.progress.forceClose);
  assert.deepEqual(restored.drain.txids, f.progress.txids);
  f.progress = {...f.progress, revision: 3, forceClose: {...forceDetails, delayBlocks: 18}};
  await assert.rejects(f.client.getDrain(review.id), {code: 'INVALID_RESPONSE'});
});

test('a quote cannot switch the requested close mode, channel or delay', async () => {
  for (const forceClose of [undefined, {...forceDetails, channelId: 'bb'.repeat(32)},
    {...forceDetails, channelId: [offlineChannelId]}, {...forceDetails, delayBlocks: 0},
    {...forceDetails, delayBlocks: 65536}, {...forceDetails, claimConfirmed: 'false'}, forceDetails]) {
    const f = drainFixture({'/drain/quote': ({requestId, address}) => ({...f.base(requestId, address), forceClose})});
    await assert.rejects(f.client.prepareDrain(forceClose === forceDetails ? {address: ADDRESS} : forceInput));
    assert.equal(f.calls.some(call => call.path === '/drain/send'), false);
  }
});

test('a lost force close reply cannot be resolved with a cooperative response', async () => {
  let saved = [];
  const store = {load: () => saved, save: (_id, rows) => {saved = structuredClone(rows);}};
  const f = drainFixture({
    '/drain/quote': ({requestId, address}) => (f.progress = {...f.base(requestId, address), forceClose: forceDetails}),
    '/drain/send': new Error('offline'),
    '/drain': () => ({...f.progress, phase: 'closing', forceClose: undefined})
  }, {store});
  const review = await f.client.prepareDrain(forceInput);
  assert.equal((await f.client.send(review)).status, 'uncertain');
  const next = drainFixture({'/drain': () => ({...f.progress, phase: 'closing', forceClose: undefined})}, {store});
  const restored = (await next.client.snapshot()).activity.find(row => row.drain);
  assert.equal(restored.status, 'uncertain');
  assert.deepEqual(restored.drain.forceClose, forceDetails);
  assert.equal(next.calls.some(call => call.path === '/drain/send'), false);
});

test('drain review binds both components and a destination without starting the drain', async () => {
  const f = drainFixture();
  const before = (await f.client.snapshot()).balance;
  const review = await f.client.prepareDrain({address: `bitcoin:${ADDRESS}`});
  assert.equal(review.method, 'drain');
  assert.equal(review.destination, ADDRESS);
  assert.equal(review.amountSats, 11200);
  assert.equal(review.feeSats, 800);
  assert.equal(review.totalSats, 12000);
  assert.deepEqual((await f.client.snapshot()).balance, before);
  assert.deepEqual(f.calls.filter(c => c.path.startsWith('/drain')).map(c => c.path), ['/drain/quote']);
  assert.equal(review.drain.closeAmountSats, 9500);
  assert.equal(review.drain.sweepAmountSats, 1700);
});

test('drain refuses fixed amounts, Lightning and wrong-network addresses before quote', async () => {
  const f = drainFixture();
  for (const address of [`bitcoin:${ADDRESS}?amount=0.001`, INVOICE,
    bech32Encode('bcrt', [0, ...convertBits(new Array(20).fill(7), 8, 5, true)])]) {
    await assert.rejects(f.client.prepareDrain({address}));
  }
  assert.equal(f.calls.some(c => c.path === '/drain/quote'), false);
  const old = drainFixture({'/api/config': {}});
  await assert.rejects(old.client.prepareDrain({address: ADDRESS}), {code: 'DRAIN_UNAVAILABLE'});
});

test('drain rejects changed, expired and already-used reviews', async () => {
  const f = drainFixture();
  const review = await f.client.prepareDrain({address: ADDRESS});
  await assert.rejects(f.client.send({...review, destination: ADDRESS + 'x'}), {code: 'REVIEW_CHANGED'});
  f.setNow(NOW + 120001);
  await assert.rejects(f.client.send(review), {code: 'QUOTE_EXPIRED'});
  assert.equal(f.calls.some(c => c.path === '/drain/send'), false);
  f.setNow(NOW);
  const sent = await f.client.send(review);
  assert.equal(sent.status, 'pending');
  await assert.rejects(f.client.send(review), {code: 'INVALID_REVIEW'});
  assert.equal(f.calls.filter(c => c.path === '/drain/send').length, 1);
});

test('drain rejects another quote identity and inconsistent component amounts', async () => {
  for (const patch of [{requestId: 'another-drain-001'}, {sweepAmountSats: 1701}]) {
    const f = drainFixture({'/drain/quote': ({requestId, address}) => ({...f.base(requestId, address), ...patch})});
    await assert.rejects(f.client.prepareDrain({address: ADDRESS}));
    assert.equal(f.calls.some(c => c.path === '/drain/send'), false);
  }
});

test('drain resolves a lost submit reply by identity without submitting again', async () => {
  const f = drainFixture({'/drain/send': () => {
    f.progress = {...f.progress, phase: 'closing', startedAt: NOW};
    throw new Error('reply lost');
  }});
  const review = await f.client.prepareDrain({address: ADDRESS});
  const result = await f.client.send(review);
  assert.equal(result.status, 'pending');
  assert.equal(result.drain.phase, 'closing');
  assert.equal(f.calls.filter(c => c.path === '/drain/send').length, 1);
  assert.equal(f.calls.filter(c => c.path === '/drain').length, 1);
});

test('drain unknown outcome survives restart and reconciles without a second submit', async () => {
  let saved = [];
  const store = {load: () => saved, save: (_id, rows) => {saved = structuredClone(rows);}};
  const f = drainFixture({'/drain/send': new Error('disconnected'), '/drain': new Error('disconnected')}, {store});
  const review = await f.client.prepareDrain({address: ADDRESS});
  assert.equal((await f.client.send(review)).status, 'uncertain');
  assert.equal(saved.length, 1);
  assert.equal(saved[0].status, 'uncertain');
  const next = drainFixture({'/drain': () => ({...f.progress, phase: 'closing'})}, {store});
  const snapshot = await next.client.snapshot();
  assert.equal(snapshot.activity.filter(row => row.drain).length, 1);
  assert.equal(snapshot.activity.find(row => row.drain).status, 'pending');
  assert.equal(next.calls.some(c => c.path === '/drain/send'), false);
});

test('drain cancellation updates the durable row and consumes the review', async () => {
  let saved = [];
  const store = {load: () => saved, save: (_id, rows) => {saved = structuredClone(rows);}};
  const f = drainFixture({'/drain/send': () => (f.progress = {...f.progress, phase: 'preparing'})}, {store});
  const review = await f.client.prepareDrain({address: ADDRESS});
  await f.client.send(review);
  const cancelled = await f.client.cancelDrain(review.id);
  assert.equal(cancelled.phase, 'cancelled');
  assert.equal(saved[0].status, 'failed');
  const restarted = drainFixture({}, {store});
  assert.equal((await restarted.client.snapshot()).activity.find(row => row.drain).status, 'failed');
  await assert.rejects(f.client.send(review), {code: 'INVALID_REVIEW'});
});

test('drain keeps both txids in one durable send across pruning and a shallow reorg', async () => {
  let saved = [], journal = [];
  const txids = ['cd'.repeat(32), 'ef'.repeat(32)];
  const store = {load: () => saved, save: (_id, rows) => {saved = structuredClone(rows);}};
  const overrides = {
    '/transactions': txids.map((txid, i) => ({txid, type: 'sent', valueSats: i ? 1700 : 9500, feeSats: i ? 300 : 500, confirmed: true, timestamp: NOW})),
    '/api/wallets/wallet-1/activity': () => journal,
  };
  const f = drainFixture(overrides, {store});
  await f.client.snapshot(); // Both engine leg rows were visible before the coordinator returned.
  const review = await f.client.prepareDrain({address: ADDRESS});
  await f.client.send(review);
  journal = [{id: `drain:${review.id}`, title: 'Wallet emptied', amountSats: 11200, feeSats: 800,
    status: 'completed', timestamp: NOW, reference: review.id, txid: txids[0], address: ADDRESS,
    drain: {...f.progress, revision: 3, phase: 'completed'}}];
  let snapshot = await f.client.snapshot();
  assert.equal(snapshot.activity.length, 1);
  assert.deepEqual(snapshot.activity[0].drain.txids, txids);
  assert.equal(saved.length, 1);
  journal = [{...journal[0], status: 'pending', drain: {...journal[0].drain, revision: 4, phase: 'pending'}}];
  snapshot = await f.client.snapshot();
  assert.equal(snapshot.activity.length, 1);
  assert.equal(snapshot.activity[0].status, 'pending');
  journal = [];
  const next = drainFixture(overrides, {store});
  snapshot = await next.client.snapshot();
  assert.equal(snapshot.activity.length, 1);
  assert.equal(snapshot.activity[0].status, 'pending');
  assert.deepEqual(snapshot.activity[0].drain.txids, txids);
});

test('drain records actual component fees and leaves balance reporting to the engine', async () => {
  const f = drainFixture({'/drain/send': () => ({...f.progress, phase: 'pending',
    amountSats: 11300, feeSats: 700, closeAmountSats: 9600, closeFeeSats: 400})});
  const review = await f.client.prepareDrain({address: ADDRESS});
  const before = (await f.client.snapshot()).balance;
  const result = await f.client.send(review);
  assert.equal(result.amountSats, 11300);
  assert.equal(result.feeSats, 700);
  assert.equal(result.drain.reviewedDebitSats, 12000);
  assert.deepEqual((await f.client.snapshot()).balance, before);
});

test('drain lookup after a lost reply stays tied to the submitted wallet', async () => {
  let finish, savedWallet;
  const f = drainFixture({'/drain/send': () => new Promise((_resolve, reject) => {finish = reject;})},
    {store: {load: () => [], save: (walletId) => {savedWallet = walletId;}}});
  const urls = [];
  const fetch = f.client._fetch;
  f.client._fetch = (url, options) => { urls.push(url); return fetch(url, options); };
  const review = await f.client.prepareDrain({address: ADDRESS});
  const pending = f.client.send(review);
  await new Promise(resolve => setImmediate(resolve));
  f.client.selectWallet('wallet-2');
  f.progress = {...f.progress, phase: 'closing'};
  finish(new Error('lost reply'));
  await assert.rejects(pending, {code: 'WALLET_CHANGED'});
  assert.equal(savedWallet, 'wallet-1');
  assert.ok(urls.find(url => url.includes('/wallets/wallet-1/api/drain?')));
  assert.equal(urls.some(url => url.includes('/wallets/wallet-2/api/drain')), false);
});

test('demo drain uses the same review and pending activity contract', async () => {
  const client = new DemoWalletClient();
  assert.equal((await client.getConfig()).drainAvailable, true);
  const review = await client.prepareDrain({address: ADDRESS});
  const sent = await client.send(review);
  assert.equal(sent.drain.txids.length, 2);
  assert.equal(sent.status, 'pending');
  const snapshot = await client.snapshot();
  assert.equal(snapshot.balance.totalSats, 0);
  assert.equal(snapshot.activity.filter(row => row.drain).length, 1);
  assert.deepEqual(await client.getDrain(review.id), sent.drain);
  await assert.rejects(client.cancelDrain(review.id), {code: 'DRAIN_ALREADY_COMMITTED'});
});

test('drain stays uncertain when a lost submit reply is followed by the old review state', async () => {
  let saved = [];
  const f = drainFixture({'/drain/send': new Error('reply lost')},
    {store: {load: () => [], save: (_id, rows) => {saved = structuredClone(rows);}}});
  const review = await f.client.prepareDrain({address: ADDRESS});
  const outcome = await f.client.send(review);
  assert.equal(outcome.status, 'uncertain');
  assert.equal(saved[0].status, 'uncertain');
  assert.equal(saved[0].title, 'Emptying wallet');
  f.progress = {...f.progress, revision: 2, phase: 'closing'};
  assert.equal((await f.client.snapshot()).activity.find(row => row.drain).status, 'pending');
});

test('drain revisions prevent an older snapshot from losing completed facts or a txid', async () => {
  let saved = [], journal = [];
  const f = drainFixture({'/api/wallets/wallet-1/activity': () => structuredClone(journal)},
    {store: {load: () => saved, save: (_id, rows) => {saved = structuredClone(rows);}}});
  const review = await f.client.prepareDrain({address: ADDRESS});
  const first = {...f.progress, revision: 2, phase: 'closing', txids: ['cd'.repeat(32)]};
  const row = progress => ({id: `drain:${review.id}`, title: 'Emptying wallet', amountSats: progress.amountSats,
    feeSats: progress.feeSats, status: progress.phase === 'completed' ? 'completed' : 'pending',
    timestamp: NOW, reference: review.id, txid: progress.txids[0], drain: progress});
  journal = [row(first)];
  let release, entered;
  const held = new Promise(resolve => {entered = resolve;});
  const reconcile = f.client._reconcileReceiveActivity.bind(f.client);
  let once = true;
  f.client._reconcileReceiveActivity = async args => {
    if (once) {once = false; entered(); await new Promise(resolve => {release = resolve;});}
    return reconcile(args);
  };
  const older = f.client.snapshot();
  await held;
  const latest = {...first, revision: 3, phase: 'completed', txids: ['cd'.repeat(32), 'ef'.repeat(32)]};
  journal = [row(latest)];
  assert.equal((await f.client.snapshot()).activity[0].status, 'completed');
  release();
  const late = await older;
  assert.equal(late.activity[0].status, 'completed');
  assert.deepEqual(late.activity[0].drain.txids, latest.txids);
  assert.equal(saved[0].status, 'completed');
  assert.deepEqual(saved[0].drain.txids, latest.txids);
  journal = [row({...latest, revision: 4, phase: 'pending'})];
  assert.equal((await f.client.snapshot()).activity[0].status, 'pending');
});

test('drain deduplicates an overlapping snapshot against the final durable ledger', async () => {
  const txids = ['cd'.repeat(32), 'ef'.repeat(32)];
  const f = drainFixture({'/transactions': txids.map((txid, i) => ({txid, type: 'sent',
    valueSats: i ? 1700 : 9500, feeSats: i ? 300 : 500, confirmed: true, timestamp: NOW}))});
  const review = await f.client.prepareDrain({address: ADDRESS});
  let release, entered;
  const held = new Promise(resolve => {entered = resolve;});
  const reconcile = f.client._reconcileReceiveActivity.bind(f.client);
  f.client._reconcileReceiveActivity = async args => {
    entered(); await new Promise(resolve => {release = resolve;}); return reconcile(args);
  };
  const reading = f.client.snapshot();
  await held;
  await f.client.send(review);
  release();
  const snapshot = await reading;
  assert.equal(snapshot.activity.length, 1);
  assert.deepEqual(snapshot.activity[0].drain.txids, txids);
});

// ── Ranked primaries (coreyphillips/beignet#1924) ────────────────────────
const PK2 = "03" + "77".repeat(32);
const URI2 = `${PK2}@second.example:9736`;
const channel2 = {
  channelId: "channel-2",
  peerPubkey: PK2,
  htlcUsable: true,
  state: "NORMAL",
  localBalanceSats: 300000,
  remoteBalanceSats: 50000,
};
const ranked = {
  ...record,
  lfbw: {
    ...record.lfbw,
    primaries: [
      { pubkey: PK, uri: DEFAULT_PRIMARY_URI, trusted: true, setup: "ready", connected: true },
      { pubkey: PK2, uri: URI2, trusted: false, setup: "ready", connected: true },
    ],
    primariesThresholdSat: null,
    receiveTarget: PK,
    retainedPeers: [],
  },
};
const enginePolicy = (receiveTarget = PK, fillThresholdSat = null) => ({
  fillThresholdSat,
  primaries: [
    { pubkey: PK, rank: 1, host: "ulyeemszaigzrvpjcjcby4ehibrvsuqi5sq4dmmew2urk2nse5f7spid.onion", port: 9102, uri: null, thresholdSat: fillThresholdSat, balanceSat: 200000, channelCount: 1, belowThreshold: true, isReceiveTarget: receiveTarget === PK, selectionOrder: receiveTarget === PK ? 1 : 2 },
    { pubkey: PK2, rank: 2, host: "second.example", port: 9736, uri: null, thresholdSat: fillThresholdSat, balanceSat: 300000, channelCount: 1, belowThreshold: true, isReceiveTarget: receiveTarget === PK2, selectionOrder: receiveTarget === PK2 ? 1 : 2 },
  ],
  receiveTarget,
});
const rankedOverrides = (extra = {}) => ({
  "/api/wallets": [ranked],
  "/api/wallets/wallet-1": ranked,
  "/api/config": { defaultNetwork: "mainnet", defaultElectrum: null, supportedNetworks: ["mainnet", "regtest"], lfbwAvailable: true, primariesAvailable: true, channelSendAvailable: true },
  "/primaries": enginePolicy(),
  "POST /primaries/add": () => enginePolicy(),
  "POST /primaries/remove": () => enginePolicy(),
  "POST /primaries/reorder": () => enginePolicy(),
  "POST /primaries/threshold": () => enginePolicy(),
  "/channels": [channel, channel2],
  "/peers": [{ pubkey: PK, state: "connected" }, { pubkey: PK2, state: "ready" }],
  "/liquidity": { sendableSats: 490000 },
  ...extra,
});

test("a one-primary engine is driven exactly as before: no primaries or channel-send route is ever asked and the peer is still named", async () => {
  for (const makeClient of [fixture, embeddedFixture]) {
    const { client, calls } = makeClient({
      "/jit/quote": { accepted: true, withinCeilings: true, flatFeeSat: 10, feePpm: 101, feeSats: 12 },
      "/receive/quote": { available: true, peer: PK, amountSats: 10000, feeSats: 0, terms: { feeBaseMsat: 0, feePpm: 0 }, expiresAt: NOW + 60000 },
      "/receive/invoice": { bolt11: INVOICE, paymentHash: HASH, offlineReceive: true, requestId: "req" },
    });
    const snapshot = await client.snapshot();
    assert.equal("primaries" in snapshot, false);
    assert.equal(snapshot.primary.uri, DEFAULT_PRIMARY_URI);
    const [wallet] = await client.listWallets();
    assert.deepEqual(JSON.parse(JSON.stringify(wallet)), {
      id: "wallet-1", name: "My wallet", network: "mainnet", status: "running",
      lfbw: { enabled: true, primaryUri: DEFAULT_PRIMARY_URI, primaryPubkey: PK, setup: "ready" },
    });
    const quote = await client.quoteReceive({ amountSats: 10000 });
    assert.equal("peer" in quote, false, "a plain invoice names no peer");
    await client.receive(quote);
    const review = await client.prepareSend({ request: ADDRESS, amountSats: 5000 });
    assert.equal("channelSend" in review, false);
    await client.send(review);
    const { client: jitClient, calls: jitCalls } = makeClient({
      "/channels": [],
      "/jit/quote": { accepted: true, withinCeilings: true, flatFeeSat: 10, feePpm: 101, feeSats: 12 },
    });
    const jit = await jitClient.quoteReceive({ amountSats: 10000 });
    assert.equal(jit.peer, PK, "the one primary is the peer a JIT quote names");
    await jitClient.receive(jit);
    assert.equal(new URLSearchParams(jitCalls.find((c) => c.path === "/jit/quote").query).get("lspPubkey"), PK);
    assert.equal(jitCalls.find((c) => c.path === "/jit/invoice").body.lspPubkey, PK);
    for (const list of [calls, jitCalls])
      assert.equal(list.some((c) => c.path.startsWith("/primaries") || c.path.startsWith("/channel-send")), false);
    await assert.rejects(client.listPrimaries(), { code: "PRIMARIES_UNAVAILABLE" });
    await assert.rejects(client.addPrimary({ uri: URI2 }), { code: "PRIMARIES_UNAVAILABLE" });
    assert.equal(calls.some((c) => c.path.startsWith("/primaries")), false);
  }
});

test("the ranked policy is the engine's list with the record's facts and the peers' connections, the same over both adapters", async () => {
  const seen = [];
  for (const makeClient of [fixture, embeddedFixture]) {
    const { client } = makeClient(rankedOverrides({
      "/receive/offline": { maxSats: 90000, available: true, reason: null, peers: [{ pubkey: PK, maxSats: 90000, available: true, reason: null }, { pubkey: PK2, maxSats: 0, available: false, reason: "Settlement off" }] },
      "/peers": [{ pubkey: PK2, state: "connected" }],
    }));
    const policy = await client.listPrimaries();
    assert.deepEqual(policy.primaries.map((p) => [p.pubkey, p.rank, p.connected, p.setup, p.trusted, p.balanceSat, p.isReceiveTarget, p.selectionOrder, p.offlineReceiveAvailable]), [
      [PK, 1, false, "ready", true, 200000, true, 1, true],
      [PK2, 2, true, "ready", false, 300000, false, 2, false],
    ]);
    assert.equal(policy.primaries[1].uri, URI2);
    assert.equal(policy.primaries[1].offlineReceiveReason, "Settlement off");
    assert.equal(policy.thresholdSat, null);
    assert.equal(policy.receiveTarget, PK);
    const snapshot = await client.snapshot();
    assert.equal(snapshot.primary.uri, DEFAULT_PRIMARY_URI, "primary stays rank 1");
    assert.equal(snapshot.primary.connected, false);
    assert.equal(snapshot.primariesReceiveTarget, PK);
    assert.equal(snapshot.primariesThresholdSat, null);
    assert.equal(snapshot.wallet.lfbw.primaries.length, 2);
    assert.deepEqual(snapshot.wallet.lfbw.retainedPeers, []);
    seen.push(JSON.stringify(snapshot.primaries));
  }
  assert.equal(seen[0], seen[1]);
});

test("a stopped engine lists the record's mirror with nothing connected, and a host whose record keeps no mirror still reads the engine's list", async () => {
  const { client } = embeddedFixture(rankedOverrides({
    "/peers": new Error("stopped"),
    "/primaries": { response: result({ ok: false, error: { code: "WALLET_STOPPED", message: "Start your wallet first" } }, 409) },
  }));
  const policy = await client.listPrimaries();
  assert.deepEqual(policy.primaries.map((p) => [p.pubkey, p.connected, p.balanceSat, p.isReceiveTarget]), [[PK, false, 0, true], [PK2, false, 0, false]]);
  const { client: host } = fixture({
    "/api/config": { defaultNetwork: "mainnet", defaultElectrum: null, supportedNetworks: ["mainnet"], lfbwAvailable: true, primariesAvailable: true },
    "/primaries": enginePolicy(PK2),
    "/peers": [{ pubkey: PK2, state: "connected" }],
  });
  const listed = await host.listPrimaries();
  assert.deepEqual(listed.primaries.map((p) => [p.pubkey, p.connected, p.setup, p.isReceiveTarget]), [[PK, false, "pending", false], [PK2, true, "ready", true]]);
  assert.equal(listed.primaries[1].uri, URI2.replace("second.example:9736", "second.example:9736"));
  assert.equal("primaries" in (await host.snapshot()), false, "a record without the mirror reads as one primary");
});

test("policy writes carry the daemon's bodies, refuse malformed input before any request, and discard held quotes and reviews", async () => {
  for (const makeClient of [fixture, embeddedFixture]) {
    const { client, calls } = makeClient(rankedOverrides());
    const irohKey = "02" + "cc".repeat(32);
    const iroh = `${irohKey}@iroh:${"c".repeat(64)}`;
    const onion = `${irohKey}@${"c".repeat(56)}.onion:9735`;
    const porchKey = "03" + "ee".repeat(32);
    const porch = `${porchKey}@wss://relay.example/v1/p/${"k".repeat(32)}`;
    const review = await client.prepareSend({ request: ADDRESS, amountSats: 5000 });
    await client.addPrimary({ uri: URI2.replace(PK2, "02" + "dd".repeat(32)), rank: 1 });
    await client.addPrimary({ uri: iroh, fallbackUri: onion });
    await client.addPrimary({ uri: porch.replace("wss://relay.example", "WSS://Relay.Example:443"), rank: 2 });
    await client.removePrimary(PK2.toUpperCase());
    await client.reorderPrimaries([PK2, PK]);
    await client.setPrimariesThreshold(250000);
    await client.setPrimariesThreshold(null);
    assert.deepEqual(calls.filter((c) => c.path.startsWith("/primaries/")).map((c) => [c.path, c.body]), [
      ["/primaries/add", { pubkey: "02" + "dd".repeat(32), host: "second.example", port: 9736, trusted: true, rank: 1 }],
      ["/primaries/add", { pubkey: irohKey, uri: iroh, fallbackUri: onion, trusted: true }],
      // A Porch link goes as its URI: host and port alone would lose the route.
      ["/primaries/add", { pubkey: porchKey, uri: porch, trusted: true, rank: 2 }],
      ["/primaries/remove", { pubkey: PK2 }],
      ["/primaries/reorder", { order: [PK2, PK] }],
      ["/primaries/threshold", { fillThresholdSat: 250000 }],
      ["/primaries/threshold", { fillThresholdSat: null }],
    ]);
    await assert.rejects(client.send(review), { code: "INVALID_REVIEW" }, "a review priced against the old list is gone");
    const before = calls.length;
    for (const bad of [1.5, -1, 2 ** 53, "", "1000", undefined])
      await assert.rejects(client.setPrimariesThreshold(bad), { code: "INVALID_THRESHOLD" });
    await assert.rejects(client.addPrimary({ uri: "garbage" }), { code: "INVALID_PRIMARY" });
    await assert.rejects(client.addPrimary({ uri: URI2, rank: 0 }), { code: "INVALID_PARAMS" });
    await assert.rejects(client.addPrimary({ uri: URI2, fallbackUri: onion }), { code: "INVALID_PRIMARY" });
    await assert.rejects(client.addPrimary({ uri: porch, fallbackUri: onion.replace(irohKey, porchKey) }), { code: "INVALID_PRIMARY" });
    await assert.rejects(client.addPrimary({ uri: porch.replace("wss://", "ws://") }), { code: "INVALID_PRIMARY" });
    await assert.rejects(client.removePrimary("not-a-key"), { code: "INVALID_PARAMS" });
    await assert.rejects(client.reorderPrimaries([PK, PK]), { code: "INVALID_PARAMS" });
    await assert.rejects(client.reorderPrimaries([]), { code: "INVALID_PARAMS" });
    assert.equal(calls.length, before, "refused before any request");
  }
});

test("with ranked primaries a receive that names no peer is steered by the engine, and the one it chose is the one asked to create", async () => {
  for (const makeClient of [fixture, embeddedFixture]) {
    const { client, calls } = makeClient(rankedOverrides({
      "/channels": [],
      "/jit/quote": (_body, query) => {
        assert.equal(new URLSearchParams(query).has("lspPubkey"), false, "the engine chooses");
        return { accepted: true, withinCeilings: true, flatFeeSat: 10, feePpm: 101, feeSats: 12, lspPubkey: PK2,
          skipped: [{ pubkey: PK, rank: 1, stage: "connect", code: "PEER_NOT_CONNECTED", message: "not connected" }] };
      },
    }));
    const quote = await client.quoteReceive({ amountSats: 10000 });
    assert.equal(quote.peer, PK2);
    assert.deepEqual(quote.skipped, [{ pubkey: PK, rank: 1, stage: "connect", code: "PEER_NOT_CONNECTED", message: "not connected" }]);
    assert.ok(quote.warnings.some((w) => w.startsWith("Primary 1 was passed over: not connected")));
    const request = await client.receive(quote);
    assert.equal(request.peer, PK2);
    assert.equal(calls.find((c) => c.path === "/jit/invoice").body.lspPubkey, PK2, "quote and create agree on the peer");
    // A named peer is asked exactly as before.
    const { client: named, calls: namedCalls } = makeClient(rankedOverrides({
      "/channels": [],
      "/jit/quote": { accepted: true, withinCeilings: true, flatFeeSat: 10, feePpm: 101, feeSats: 12, lspPubkey: PK2 },
    }));
    await named.quoteReceive({ amountSats: 10000, peer: PK2 });
    assert.equal(new URLSearchParams(namedCalls.find((c) => c.path === "/jit/quote").query).get("lspPubkey"), PK2);
    await assert.rejects(named.quoteReceive({ amountSats: 10000, peer: "nope" }), { code: "INVALID_PARAMS" });
  }
});

test("a steered offline quote binds its request to the primary that quoted it, and the engine's refusal when none takes it keeps its code", async () => {
  for (const makeClient of [fixture, embeddedFixture]) {
    const { client, calls } = makeClient(rankedOverrides({
      "/api/config": { defaultNetwork: "mainnet", defaultElectrum: null, supportedNetworks: ["mainnet"], lfbwAvailable: true, primariesAvailable: true, offlineReceiveAvailable: true },
      "/receive/quote": (_body, query) => {
        assert.equal(new URLSearchParams(query).has("peer"), false);
        return { available: true, peer: PK2, amountSats: 10000, feeSats: 0, terms: { feeBaseMsat: 0, feePpm: 0 }, expiresAt: NOW + 60000,
          skipped: [{ pubkey: PK, rank: 1, stage: "attempt", code: "RECEIVE_UNAVAILABLE", message: "no eligible channel" }] };
      },
      "/receive/invoice": (body) => {
        assert.equal(body.peer, PK2);
        return { bolt11: INVOICE, paymentHash: HASH, offlineReceive: true, requestId: body.requestId };
      },
    }));
    const quote = await client.quoteReceive({ amountSats: 10000, mode: "offline" });
    assert.equal(quote.peer, PK2);
    assert.equal(quote.skipped[0].code, "RECEIVE_UNAVAILABLE");
    const request = await client.receive(quote);
    assert.equal(request.offlineReceive, true);
    assert.equal(request.peer, PK2);
    assert.equal(calls.find((c) => c.path === "/receive/invoice").body.peer, PK2);
    const { client: none } = makeClient(rankedOverrides({
      "/channels": [],
      "/jit/quote": { response: result({ ok: false, error: { code: "NO_PRIMARY_AVAILABLE", message: "no primary took the receive: 1 not connected; 2 declined" } }, 503) },
    }));
    await assert.rejects(none.quoteReceive({ amountSats: 10000 }), (error) => error.code === "NO_PRIMARY_AVAILABLE" && /declined/.test(error.message));
    const { client: down } = makeClient(rankedOverrides({ "/channels": [], "/peers": [] }));
    await assert.rejects(down.quoteReceive({ amountSats: 10000 }), { code: "PRIMARY_DOWN" });
  }
});

test("a ranked engine that finds no primary to fund a receive the channel may carry leaves a plain invoice", async () => {
  // Within the 354 sats the wallet enforces, but past the 1,062-sat floor.
  const small = { ...atLimit[0], remoteBalanceSats: 10700, remoteReserveSats: 354 };
  for (const makeClient of [fixture, embeddedFixture]) {
    const { client, calls } = makeClient(rankedOverrides({
      "/channels": [small],
      "/jit/quote": { response: result({ ok: false, error: { code: "NO_PRIMARY_AVAILABLE", message: "no primary took the receive: 1 declined" } }, 503) },
    }));
    const quote = await client.quoteReceive({ amountSats: 10000 });
    assert.equal(quote.feeSats, 0);
    await client.receive(quote);
    assert.deepEqual(receivePaths(calls), ["/jit/quote", "/invoice/create"]);
  }
});

test("a Lightning send needs any ranked primary connected, not the first", async () => {
  for (const makeClient of [fixture, embeddedFixture]) {
    const { client } = makeClient(rankedOverrides({ "/peers": [{ pubkey: PK2, state: "connected" }], "/liquidity": { sendableSats: 5000 } }));
    await assert.rejects(client.prepareSend({ request: INVOICE }), { code: "INSUFFICIENT_FUNDS" }, "short, but not because a primary is down");
    const { client: none } = makeClient(rankedOverrides({ "/peers": [], "/liquidity": { sendableSats: 5000 } }));
    await assert.rejects(none.prepareSend({ request: INVOICE }), (error) => error.code === "PRIMARY_DOWN" && /None of your primary nodes/.test(error.message));
    const { client: max } = makeClient(rankedOverrides({
      "/peers": [{ pubkey: PK2, state: "connected" }],
      "/invoice/decode": { paymentHash: HASH, amountSats: null, timestamp: NOW / 1000 - 60, expiry: 3600 },
      "/invoice/pay-all/quote": { debitMsat: "490000000", minRecipientMsat: "485100000", maxFeeMsat: "4900000", remainderMsat: "0", routeFound: true },
    }));
    const quote = await max.quoteMax({ request: OPEN_INVOICE });
    assert.equal(quote.amountSats, 485100, "rank 2 connected is enough for a max");
  }
});

test("an address no single channel covers is paid out of several channels in one transaction when the engine plans it, and a max stays a one-channel splice", async () => {
  for (const makeClient of [fixture, embeddedFixture]) {
    const quotes = [];
    const { client, calls } = makeClient(rankedOverrides({
      "/channel/splice-quote": (body) => { quotes.push(body.channelId); return { feeSats: 225, maxAmountSats: 280000 }; },
      "/channel-send/quote": (body) => {
        assert.deepEqual(body, { address: ADDRESS, amountSats: 450000, feeratePerkw: 500 });
        return { quoteId: "q1", kind: "composite", address: ADDRESS, amountSats: 450000, feeSats: 900, totalSats: 450900, feeratePerkw: 500, channels: [{ channelId: "channel-1" }, { channelId: "channel-2" }], skipped: [], expiresAt: NOW + 120000 };
      },
      "/channel-send/execute": (body) => {
        assert.deepEqual(body, { quoteId: "q1" });
        return { id: "q1", kind: "composite", stage: "NEGOTIATING", address: ADDRESS, amountSats: 450000, feeSats: 900, startedAt: NOW };
      },
    }));
    // The one-channel path first: the largest channel carries what fits it.
    const single = await client.prepareSend({ request: ADDRESS, amountSats: 200000 });
    assert.equal(quotes[0], "channel-2", "the usable channel holding the most");
    assert.equal("channelSend" in single, false);
    const review = await client.prepareSend({ request: ADDRESS, amountSats: 450000 });
    assert.deepEqual(review.channelSend, { kind: "composite", channels: 2 });
    assert.equal(review.feeSats, 900);
    assert.equal(review.totalSats, 450900);
    assert.ok(review.warnings.some((w) => /2 channels in one transaction/.test(w)));
    const sent = await client.send(review);
    assert.equal(sent.status, "pending");
    assert.deepEqual(sent.channelSend, { kind: "composite", channels: 2, id: "q1" });
    assert.equal(sent.feeEstimated, true);
    assert.equal(calls.filter((c) => c.path === "/channel/splice-out").length, 0);
    const maximum = await client.quoteMax({ request: ADDRESS });
    assert.equal(maximum.amountSats, 280000);
    assert.equal(calls.filter((c) => c.path === "/channel-send/quote").length, 1, "a max never asks for a composite");
  }
});

test("a channel send's engine stages read as completed, failed with the reason, or pending, and an engine refusal leaves the ordinary shortfall", async () => {
  const outcomes = [
    [{ id: "q1", kind: "composite", stage: "LOCKED", txid: "ef".repeat(32), amountSats: 450000, feeSats: 900 }, "completed"],
    [{ id: "q1", kind: "composite", stage: "ABORTED", reason: "a peer disconnected", amountSats: 450000, feeSats: 900 }, "failed"],
    [{ id: "q1", kind: "composite", stage: "RELEASED", amountSats: 450000, feeSats: 900 }, "pending"],
  ];
  for (const [response, status] of outcomes) {
    const { client } = embeddedFixture(rankedOverrides({
      "/channel/splice-quote": { feeSats: 225, maxAmountSats: 280000 },
      "/channel-send/quote": { quoteId: "q1", kind: "composite", address: ADDRESS, amountSats: 450000, feeSats: 900, totalSats: 450900, feeratePerkw: 500, channels: [{ channelId: "channel-1" }, { channelId: "channel-2" }], skipped: [], expiresAt: NOW + 120000 },
      "/channel-send/execute": response,
    }));
    const sent = await client.send(await client.prepareSend({ request: ADDRESS, amountSats: 450000 }));
    assert.equal(sent.status, status);
    if (status === "completed") assert.equal(sent.txid, "ef".repeat(32));
    if (status === "failed") assert.match(sent.message, /a peer disconnected/);
  }
  const { client: refused, calls } = embeddedFixture(rankedOverrides({
    "/channel/splice-quote": { feeSats: 225, maxAmountSats: 280000 },
    "/channel-send/quote": { response: result({ ok: false, error: { code: "SPLICE_REFUSED", message: "no channel qualifies" } }, 409) },
  }));
  await assert.rejects(refused.prepareSend({ request: ADDRESS, amountSats: 450000 }), { code: "INSUFFICIENT_FUNDS" });
  assert.equal(calls.some((c) => c.path === "/channel-send/execute"), false);
  // The engine may answer that one other channel covers it: that channel is spliced, as before.
  const { client: single, calls: singleCalls } = embeddedFixture(rankedOverrides({
    "/channel/splice-quote": { feeSats: 225, maxAmountSats: 100000 },
    "/channel-send/quote": { quoteId: "q2", kind: "single", address: ADDRESS, amountSats: 150000, feeSats: 300, totalSats: 150300, feeratePerkw: 500, channels: [{ channelId: "channel-1" }], skipped: [], expiresAt: NOW + 120000 },
  }));
  const review = await single.prepareSend({ request: ADDRESS, amountSats: 150000 });
  assert.equal("channelSend" in review, false);
  assert.equal(review.feeSats, 300);
  await single.send(review);
  assert.equal(singleCalls.find((c) => c.path === "/channel/splice-out").body.channelId, "channel-1");
});

test("the engine's composite sends are one sent row each in Activity, in place of the transaction the merge would read as a channel funding", async () => {
  const txid = "ef".repeat(32);
  const { client } = embeddedFixture(rankedOverrides({
    "/channel-send/list": [{ id: "q1", kind: "composite", stage: "LOCKED", address: ADDRESS, amountSats: 450000, feeSats: 900, startedAt: NOW - 5000, txid }],
    "/transactions": [{ txid, type: "sent", valueSats: -450900, feeSats: 900, confirmed: true, height: 800000, timestamp: NOW / 1000 }],
    "/channels": [{ ...channel, fundingTxid: txid }, channel2],
  }));
  const snapshot = await client.snapshot();
  const rows = snapshot.activity.filter((row) => row.txid === txid);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].id, "channel-send:q1");
  assert.equal(rows[0].kind, "sent");
  assert.equal(rows[0].status, "completed");
  assert.equal(rows[0].amountSats, 450000);
  assert.deepEqual(rows[0].channelSend, { kind: "composite", id: "q1", stage: "LOCKED" });
});

test("diagnostics name every ranked primary's connection and each channel's peer rank", async () => {
  const { client } = fixture(rankedOverrides({ "/peers": [{ pubkey: PK2, state: "connected", transport: "tcp", host: "second.example" }] }));
  const d = await client.diagnostics();
  assert.deepEqual(d.primaries, [
    { pubkey: PK, rank: 1, connected: false, transport: null, rttMs: null },
    { pubkey: PK2, rank: 2, connected: true, transport: "tcp", rttMs: null },
  ]);
  assert.deepEqual(d.channels.map((c) => [c.withPrimary, c.peerRank]), [[true, 1], [true, 2]]);
  assert.equal(d.primaryConnected, false, "the scalar still speaks for rank 1");
  const { client: legacy } = fixture();
  const old = await legacy.diagnostics();
  assert.equal("primaries" in old, false);
  assert.equal("peerRank" in old.channels[0], false);
});

test("the preview ranks primaries in memory with the engine's rules", async () => {
  const demo = new DemoWalletClient();
  assert.equal((await demo.getConfig()).primariesAvailable, true);
  let policy = await demo.listPrimaries();
  assert.equal(policy.primaries.length, 1);
  assert.equal(policy.primaries[0].isReceiveTarget, true);
  policy = await demo.addPrimary({ uri: URI2 });
  assert.deepEqual(policy.primaries.map((p) => [p.rank, p.pubkey, p.isReceiveTarget]), [[1, PK, true], [2, PK2, false]]);
  await assert.rejects(demo.addPrimary({ uri: URI2 }), { code: "INVALID_PARAMS" });
  policy = await demo.setPrimariesThreshold(1000);
  assert.equal(policy.receiveTarget, PK2, "every primary above the target: the lowest balance takes the receive");
  policy = await demo.reorderPrimaries([PK2, PK]);
  assert.deepEqual(policy.primaries.map((p) => p.pubkey), [PK2, PK]);
  const snapshot = await demo.snapshot();
  assert.equal(snapshot.primary.uri, URI2, "primary is rank 1");
  assert.equal(snapshot.primaries.length, 2);
  assert.equal(snapshot.wallet.lfbw.primaryPubkey, PK2);
  await demo.updatePrimary(DEFAULT_PRIMARY_URI);
  assert.deepEqual((await demo.listPrimaries()).primaries.map((p) => p.pubkey), [PK], "replacing rank 1 with a listed node lists it once");
  await assert.rejects(demo.removePrimary(PK2), { code: "INVALID_PARAMS" });
  policy = await demo.removePrimary(PK);
  assert.equal(policy.primaries.length, 0);
  assert.equal((await demo.snapshot()).primariesReceiveTarget, null);
});
