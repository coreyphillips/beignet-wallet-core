import test from "node:test";
import { WalletClient, EmbeddedWalletClient, DEFAULT_PRIMARY_URI } from "../src/index.js";

/** The same case for a host's client and one with its engine in this process. */
export const both = (name, run) => {
  for (const transport of ["host", "embedded"]) test(`${name} (${transport})`, (t) => run({ transport }, t));
};
/** Lets everything run that waits for nothing but its turn. */
export const settle = async () => {
  for (let i = 0; i < 20; i++) await new Promise(setImmediate);
};
export const without = (value, key) => Object.fromEntries(Object.entries(value).filter(([name]) => name !== key));

export const NOW = 1788600000000;
export const PRIMARY = DEFAULT_PRIMARY_URI.split("@")[0];
export const DOLLAR = "a1".repeat(32);
export const GOLD = "b2".repeat(32);
export const HASH = "ab".repeat(32);
export const TXID = "cd".repeat(32);
export const SWITCH = "e5".repeat(32);
/** What the module says of an asset: the fields an amount or a row carries beside itself. */
export const dollar = { assetId: DOLLAR, name: "Test Dollar", ticker: "TUSD", decimals: 2, source: "primary" };
export const gold = { assetId: GOLD, name: "Test Gold", ticker: "TAU", decimals: null, source: "primary" };
/** The same asset as this package gives it. */
export const asUnit = (asset) => ({
  assetId: asset.assetId,
  shortId: `${asset.assetId.slice(0, 6)}\u{2026}${asset.assetId.slice(-6)}`,
  name: asset.name, ticker: asset.ticker, decimals: asset.decimals, source: asset.source,
});

/** A route's refusal: the module's own through the daemon, or the daemon's. */
export const refusal = (code, { module = true, status = 409, details, message = "Internal words of the module" } = {}) =>
  ({ refused: { code, module, status, details, message } });
/** A route whose answer is lost on the way back. */
export const lost = () => ({ lost: true });

const bitcoinRecord = {
  id: "wallet-1", name: "My wallet", network: "mainnet", status: "running",
  lfbw: { enabled: true, primaryUri: DEFAULT_PRIMARY_URI, primaryPubkey: PRIMARY, setup: "ready" },
};
/** The channel that carries units: 21,000 sats of this wallet's under them, 79,000 of the primary's. */
export const assetChannel = {
  channelId: "11".repeat(32), peerPubkey: PRIMARY, state: "NORMAL", htlcUsable: true, auxiliary: true,
  localBalanceSats: 21000, remoteBalanceSats: 79000, capacitySats: 100000, fundingTxid: "f0".repeat(32),
};
export const plainChannel = {
  channelId: "22".repeat(32), peerPubkey: PRIMARY, state: "NORMAL", htlcUsable: true,
  localBalanceSats: 200000, remoteBalanceSats: 100000, capacitySats: 300000,
};
export const state = (over = {}) => ({
  unit: dollar,
  channel: { channelId: assetChannel.channelId, state: "NORMAL", held: false, closing: false },
  assetBalance: { totalUnits: "123758", availableUnits: "120000", receivableUnits: "376242", sendablePayments: 41, onChainUnits: "0" },
  onChain: { assets: [], reason: null },
  send: { maxUnits: "120000", reason: null },
  receive: { maxUnits: "376242", reason: null },
  conversion: null,
  ...over,
});
/** The engine's side of a wallet that holds bitcoin. */
export const holdsBitcoin = {
  "/channels": [plainChannel],
  "/balance": { onchain: 2000, lightning: 200000 },
  "/liquidity": { maxSendableSats: 190000 },
  "/x/assets/state": state({
    unit: "bitcoin", assetBalance: null,
    send: { maxUnits: "0", reason: "NO_CHANNEL" }, receive: { maxUnits: "0", reason: "NO_CHANNEL" },
  }),
};
/** The module's price of a switch from bitcoin to the dollar. */
export const quoted = (over) => ({
  quoteId: SWITCH, gives: { sats: 300000 }, getsAbout: { assetId: DOLLAR, units: "178571" }, feeSats: 420,
  keepsSats: 1000, receiveUnits: "90000", expiresAt: NOW + 120000, warnings: [], ...over,
});
/** What the module says of that switch by its ID. */
export const status = (over) => ({
  id: SWITCH, phase: "starting", gives: { sats: 300000 }, gets: { assetId: DOLLAR, units: "178500" }, feeSats: 415,
  txid: null, confirmations: 0, needed: 3, held: false, reason: null, ...over,
});
const defaults = {
  "/api/config": { defaultNetwork: "mainnet", supportedNetworks: ["mainnet"], lfbwAvailable: true },
  "/api/wallets/wallet-1/activity": [],
  "/info": { pendingCloseBalanceSats: 0, erroredBalanceSats: 0 },
  "/balance": { onchain: 24000, lightning: 0, assetChannelSats: 21000 },
  "/liquidity": { maxSendableSats: 0 },
  "/channels": [assetChannel],
  "/utxos": [{ height: 800000, valueSats: 24000 }],
  "/peers": [{ pubkey: PRIMARY, state: "connected" }],
  "/payments": [],
  "/invoices": [],
  "/transactions": [],
  "/receive/requests": { requests: [] },
  "/x/assets/state": state(),
  "/x/assets/history": [],
};

/**
 * A wallet whose engine has the asset module, over either transport. `routes`
 * replaces answers by path and may be changed while a test runs. An answer is
 * a value, a function of the body and the query, a `refusal()` or `lost()`.
 * Two clients of one wallet share its `clock`. With null for one a client goes
 * by the device's, as in an app.
 */
export function assetWallet(routes = {}, options = {}) {
  const { transport = "host", store } = options;
  const answers = { ...defaults, ...routes };
  // `assets: undefined` is a record that does not name them.
  const { assets } = { assets: true, ...options };
  const record = { ...bitcoinRecord, ...(assets === undefined ? {} : { assets }) };
  const calls = [];
  const { clock = { now: NOW } } = options;
  const answer = async (method, url, body, headers) => {
    const { pathname, searchParams } = new URL(url, "http://wallet");
    const path = pathname.replace(/^\/wallets\/[^/]+\/api/, "");
    const query = Object.fromEntries(searchParams);
    const [, wallet] = pathname.match(/^\/wallets\/([^/]+)/) ?? [];
    calls.push({ method, path, wallet, query, body, headers });
    if (path === "/api/wallets") return [record];
    if (path === "/api/wallets/wallet-1" && !(path in answers)) return record;
    const value = answers[path] ?? refusal("NOT_FOUND", { module: false, status: 404, message: "No route" });
    return typeof value === "function" ? value(body, query) : value;
  };
  const client = transport === "host"
    ? new WalletClient({ url: "http://127.0.0.1:8787", token: "test-token", walletId: "wallet-1" }, {
        ...(clock ? { now: () => clock.now } : {}),
        store,
        fetch: async (url, { method, body, headers }) => {
          const value = await answer(method, url, body && JSON.parse(body), headers);
          if (value?.lost) throw new Error("socket closed");
          const refused = value?.refused;
          const reply = (status, content) => ({ ok: status < 400, status, json: async () => content });
          if (!refused) return reply(200, { ok: true, result: value });
          const { code, module, message, details, status } = refused;
          return reply(status, { ok: false, error: module
            ? { code: "EXTENSION_ERROR", message, extension: { id: "assets", code, ...(details ? { details } : {}) } }
            : { code, message } });
        },
      })
    : new EmbeddedWalletClient({
        walletId: "wallet-1",
        store,
        runtime: {
          request: async ({ method, path, body }) => {
            const value = await answer(method, path, body);
            if (value?.lost) throw new Error("worker gone");
            const refused = value?.refused;
            if (!refused) return structuredClone(value);
            const { code, module, message, details, status } = refused;
            throw Object.assign(new Error(message), { status }, module ? { extensionCode: code, details } : { code });
          },
        },
      });
  // The in-process client takes no clock of its own.
  if (clock && transport !== "host") client._now = () => clock.now;
  return { client, calls, record, routes: answers, clock, asked: (path) => calls.filter((call) => call.path === path) };
}

/** What an app keeps between launches, through JSON as a real one does. */
export function appStore() {
  const saved = new Map();
  return {
    rows: (id = "wallet-1") => JSON.parse(saved.get(id) ?? "[]"),
    put: (rows, id = "wallet-1") => saved.set(id, JSON.stringify(rows)),
    load: (id) => JSON.parse(saved.get(id) ?? "null"),
    save: (id, rows) => void saved.set(id, JSON.stringify(rows)),
  };
}
