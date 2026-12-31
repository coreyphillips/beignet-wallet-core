import { parsePrimaryUri, parsePrimaryFallback } from "./primary-uri.js";
export { parsePrimaryUri, parsePrimaryFallback } from "./primary-uri.js";
import { parsePayment, buildBip21 } from "./payment-uri.js";
import {
  bitcoinChannels,
  lfbwStatus,
  planInvoice,
  homeChannel,
  isClosed,
  primaryKeys,
  retainedKeys,
  arrivingFundsNote,
  channelizeNote,
  unconfirmedNote,
  INBOUND_HEADROOM_SATS,
  REVERT_NOTE_MS,
} from "./lfbw.js";
import {
  cancelledDepositRow,
  cancelledDeposits,
  fundingHoldNote,
  heldBackMessage,
  heldDrainMessage,
  heldReceiveMessage,
  heldSendMessage,
  heldUnpayableMessage,
  holdState,
  isCancelledDeposit,
  isSameDeposit,
  onHold,
  readFundingHold,
  settleDeposit,
} from "./funding-hold.js";
import {
  DIRECT_FUNDING_FEE_HEADROOM_SATS,
  DIRECT_FUNDING_REFUSAL_CODES,
  coveringUtxo,
  fundingOutcome,
  describeFunding,
} from "./direct-funding.js";
import {
  MAX_DECIMALS,
  MAX_UNITS,
  WHOLE_UNITS_NOTE,
  assetMessage,
  byClockHere,
  fillAsset,
  fillConversion,
  idOrNull,
  invoiceMessage,
  isUnderWay,
  keepAsset,
  keepSwitch,
  learnAsset,
  learnAssets,
  listOf,
  mergeAssetHistory,
  nameAsset,
  nameAssets,
  paymentStatus,
  readAsset,
  readAssetPart,
  readCheck,
  readConversion,
  readHighFee,
  readPayment,
  readPaymentQuote,
  readQuote,
  readRequest,
  readRequestQuote,
  readState,
  refusalMessage,
  requestInUnits,
  sentRow,
  switchRow,
  unitsOrNull,
} from "./assets.js";
import {
  DEMO_ASSETS,
  DEMO_RECEIVE_ENDS,
  DEMO_SEND_ENDS,
  demoBalance,
  demoEnds,
  demoHolding,
  demoPrice,
  demoQuote,
  demoRequest,
  demoRow,
  demoSwitch,
  worth,
} from "./demo-assets.js";
import { cleanText } from "./text.js";
export { DEMO_ASSETS, assetMessage, refusalMessage };
export {
  parsePayment,
  btcStringToSats,
  satsToBtcString,
  buildBip21,
} from "./payment-uri.js";

export const DEFAULT_HOST_URL = "http://127.0.0.1:8787";
/**
 * Routing fee a Lightning send may pay above the estimate. The engine reports
 * the estimate rounded DOWN to whole sats and enforces the cap in millisats,
 * so a cap equal to the estimate refused the very route it priced (a 1,024
 * msat fee against a 1,000 msat cap: "Route fee exceeds maximum"). The rest
 * leaves room for a retry over a slightly costlier route when the first
 * fails. The review shows the resulting maximum.
 */
export const LIGHTNING_FEE_HEADROOM_SATS = 10;
export const DEFAULT_PRIMARY_URI =
  "025501f56b72e7b999443b836ae1bff4c6fff514943d3f6677302a9189949bd99c@ulyeemszaigzrvpjcjcby4ehibrvsuqi5sq4dmmew2urk2nse5f7spid.onion:9102";
// Only the published mainnet link may be included in a funding request.
// A custom pairing with the same Lightning key can still be private.
export const DEFAULT_IROH_PRIMARY_URI =
  "025501f56b72e7b999443b836ae1bff4c6fff514943d3f6677302a9189949bd99c@iroh:8ec01f040891cb3f9973a1f6139d36c24a4e42b2939186e1508848fc09f8a640?relay=https%3A%2F%2Fuse1-1.relay.n0.iroh.link.%2F";
const MAX_SATS = 2_100_000_000_000_000;
/** How long a snapshot waits for the wallet's assets once it has the bitcoin part. */
const ASSET_WAIT_MS = 5000;
// How long after its price has run out a switch or a payment may still turn out
// to have started: that end is early by as long as its answer was on its way,
// and one of an older module is by another clock.
const START_MARGIN_MS = 60000;
/** The most pages of the module's history that are read in one go: all it keeps. */
const HISTORY_PAGES = 20;
const FUNDING_SETUP_STATES = new Set([
  "SENT_FUNDING_CREATED",
  "SENT_FUNDING_SIGNED",
  "AWAITING_FUNDING_CONFIRMED",
  "AWAITING_CHANNEL_READY",
  "DUAL_FUNDING_V2",
  "AWAITING_TX_SIGNATURES",
]);
// The states a channel reaches only once its funding has locked: a splice or
// a close starts only from NORMAL. AWAITING_REESTABLISH is not one of them: a
// disconnect, or a restart, puts a channel in it whatever state it was in, one
// still waiting on its funding included, and only an engine that reports the
// state it was in before says which (wallet-core #40, beignet #1899). A failed
// or closed channel may never have locked.
const FUNDING_LOCKED_STATES = new Set([
  "NORMAL",
  "SPLICING",
  "SHUTTING_DOWN",
  "NEGOTIATING_CLOSING",
]);
// The fundings an engine (beignet 0.36.0+) recorded this channel as having
// locked, kept through close. Empty from an older engine.
const lockedFundings = (channel) =>
  Array.isArray(channel?.lockedFundingTxids)
    ? channel.lockedFundingTxids.filter((txid) => typeof txid === "string")
    : [];
/** The device's own clock, which can be off, and can be set at any time. */
const deviceTime = () => Date.now();
let sequence = 0;
const uid = () =>
  globalThis.crypto?.randomUUID?.() ??
  `request-${Date.now().toString(36)}-${++sequence}-${Math.random()
    .toString(36)
    .slice(2)}-${Math.random().toString(36).slice(2)}`;
const clone = (value) => JSON.parse(JSON.stringify(value));
const asTime = (value) => {
  if (typeof value === "string" && !/^\d+(\.\d+)?$/.test(value))
    return Date.parse(value) || 0;
  const n = Number(value) || 0;
  return n > 0 && n < 1e12 ? n * 1000 : n;
};
export class WalletError extends Error {
  constructor(message, code = "WALLET_ERROR", status) {
    super(message);
    this.name = "WalletError";
    this.code = code;
    this.status = status;
  }
}
export function parseSats(input) {
  if (
    typeof input === "string" &&
    (!/^\d+$/.test(input.trim()) || input.trim().length > 16)
  )
    throw new WalletError("Enter a whole number of sats.", "INVALID_AMOUNT");
  if (typeof input !== "string" && typeof input !== "number")
    throw new WalletError("Enter a whole number of sats.", "INVALID_AMOUNT");
  const n = Number(typeof input === "string" ? input.trim() : input);
  if (!Number.isSafeInteger(n) || n < 0 || n > MAX_SATS)
    throw new WalletError(
      "Enter a whole number of sats within the Bitcoin supply.",
      "INVALID_AMOUNT",
    );
  return n;
}
export const formatSats = (n) => parseSats(n).toLocaleString("en-US");
// The decimals an amount is read or shown with. None known is whole units.
const placesOf = (decimals) => {
  const places = decimals ?? 0;
  requires(
    Number.isInteger(places) && places >= 0 && places <= MAX_DECIMALS,
    `An asset has 0 to ${MAX_DECIMALS} decimals.`,
    "INVALID_PARAMS",
  );
  return places;
};
/**
 * An amount of an asset as people type it, as the exact decimal string of its
 * units. Never through a number, which holds no more than 2^53. `decimals` is
 * the asset's, or null when it names none: the amount is then whole units.
 */
export function parseUnits(input, decimals) {
  const places = placesOf(decimals);
  const [, whole = "", part = ""] =
    (typeof input === "string" && /^(\d+|[1-9]\d{0,2}(?:,\d{3})+)?(?:\.(\d*))?$/.exec(input.trim())) || [];
  requires(whole || part, "Enter an amount.", "INVALID_AMOUNT");
  requires(
    part.length <= places,
    places ? `Enter at most ${places} decimals.` : "Enter a whole number of units.",
    "INVALID_AMOUNT",
  );
  const units = (whole.replace(/,/g, "") + part.padEnd(places, "0")).replace(/^0+(?=\d)/, "");
  requires(units.length <= 20 && BigInt(units) <= MAX_UNITS, "That is more than an asset can have.", "INVALID_AMOUNT");
  return units;
}
/** Units as an amount of their asset, with every decimal it has. */
export function formatUnits(units, decimals) {
  const places = placesOf(decimals);
  requires(unitsOrNull(units) !== null, "Units are a whole number in a string.", "INVALID_AMOUNT");
  const digits = units.padStart(places + 1, "0");
  const whole = digits.slice(0, digits.length - places).replace(/\B(?=(\d{3})+$)/g, ",");
  return places ? `${whole}.${digits.slice(-places)}` : whole;
}
const positiveSats = (value) => {
  const n = parseSats(value);
  if (!n)
    throw new WalletError(
      "Enter an amount greater than zero.",
      "INVALID_AMOUNT",
    );
  return n;
};
const integerField = (value, name) => {
  try {
    return parseSats(value);
  } catch {
    throw new WalletError(
      `The wallet returned an invalid ${name}. Refresh before continuing.`,
      "INVALID_RESPONSE",
    );
  }
};
const msatField = (value, name) => {
  requires(
    typeof value === "string" && /^(0|[1-9][0-9]{0,18})$/.test(value) &&
      BigInt(value) <= BigInt(MAX_SATS) * 1000n,
    `The wallet returned an invalid ${name}. Refresh before continuing.`,
    "INVALID_RESPONSE",
  );
  return BigInt(value);
};
const msatFloor = (value) => Number(value / 1000n);
const msatCeil = (value) => Number((value + 999n) / 1000n);
function payAllRecord(value) {
  if (value == null) return undefined;
  const fields = Object.fromEntries(
    ["debitMsat", "maxFeeMsat", "deliveredMsat", "feeMsat", "remainderMsat"]
      .map((key) => [key, msatField(value[key], key)]),
  );
  requires(
    fields.debitMsat > 0n && fields.maxFeeMsat < fields.debitMsat &&
      fields.feeMsat <= fields.maxFeeMsat &&
      fields.deliveredMsat + fields.feeMsat + fields.remainderMsat === fields.debitMsat,
    "The wallet returned inconsistent pay-all amounts. Check Activity before sending again.",
    "INVALID_RESPONSE",
  );
  return Object.fromEntries(Object.entries(fields).map(([key, value]) => [key, value.toString()]));
}
function keptBalance(all, debitSats) {
  const channels = bitcoinChannels(all).filter((channel) => !onHold(channel));
  const localSats = channels.reduce(
    (sum, channel) => sum + integerField(channel.localBalanceSats, "channel balance"), 0,
  );
  const keptSats = Math.max(0, localSats - debitSats);
  const hasReserve = channels.some((channel) => channel.localReserveWaived !== true);
  const isOpener = channels.some((channel) => channel.isOpener === true);
  return {
    keptSats,
    keptReason: !keptSats ? "none" : hasReserve ? "reserve" : isOpener ? "commitment-cost" : "unavailable",
  };
}
function keepPayAll(row, previous) {
  return previous?.payAll && !row.payAll
    ? { ...row, payAll: previous.payAll, amountSats: previous.amountSats,
      feeSats: previous.feeSats, feeKnown: previous.feeKnown, feeEstimated: previous.feeEstimated }
    : row;
}
/** Whether an invoice names a way to its payee through `peer`. */
const leadsThrough = (hints, peer) =>
  !!peer && (hints ?? []).flat().some((hop) => text(hop?.pubkey).toLowerCase() === peer.toLowerCase());
const peerConnected = (peer) =>
  peer.connected || peer.state === "connected" || peer.state === "ready";
// A send needs a primary to be connected: the one primary, or with ranked
// primaries any of them (a payment leaves through whichever has a route).
function requirePrimary(rec, peers) {
  const keys = primaryKeys(rec.lfbw);
  requires(
    keys.length === 0 || peers.some((peer) => keys.includes(peer.pubkey) && peerConnected(peer)),
    keys.length > 1
      ? "None of your primary nodes is connected, so this wallet cannot send right now. Try again in a minute."
      : "Your primary node needs to reconnect before this wallet can send. Try again in a minute.",
    "PRIMARY_DOWN",
  );
}
const PUBKEY_RE = /^0[23][0-9a-f]{64}$/i;
const validatePubkey = (value) => {
  requires(typeof value === "string" && PUBKEY_RE.test(value), "Enter a node public key.", "INVALID_PARAMS");
  return value.toLowerCase();
};
const amountOptional = (value) =>
  value == null || value === "" ? null : positiveSats(value);
const unitsOptional = (value) => {
  if (value == null || value === "") return null;
  requires(unitsOrNull(value), "Units are a whole number in a string.", "INVALID_AMOUNT");
  requires(value !== "0", "Enter an amount greater than zero.", "INVALID_AMOUNT");
  return value;
};
/** The engine prices a splice at up to 100,000 sat/kw: 400 sats per virtual byte. */
export const MAX_FEE_RATE = 400;
// A fee rate the caller chose, in whole sats per virtual byte within what a
// splice can take, or null for the engine's own estimate.
const feeRateOptional = (value) => {
  if (value == null) return null;
  requires(
    Number.isSafeInteger(value) && value >= 1 && value <= MAX_FEE_RATE,
    `Choose a fee rate from 1 to ${MAX_FEE_RATE} sats per virtual byte.`,
    "INVALID_FEE_RATE",
  );
  return value;
};
// Sats per virtual byte as a splice is priced, in sat/kw. 1 sat/vB is 250,
// under the relay floor the engine's own conversion keeps at 253; a splice
// priced below it risks the peer refusing it, so it is floored here too.
const perkw = (feeRate) => Math.max(253, feeRate * 250);
// The engine's estimates in whole sat/vB, each within what a splice takes.
// A target the engine left out or mangled takes normal's figure, so the four
// are complete whenever normal is, and normal must be: the quote is priced
// from it.
function feeRatesOf(fees) {
  const normal = Math.min(positiveSats(fees?.normal), MAX_FEE_RATE);
  const rate = (value) => {
    try {
      return Math.min(positiveSats(value), MAX_FEE_RATE);
    } catch {
      return normal;
    }
  };
  return {
    fast: rate(fees?.fast),
    normal,
    slow: rate(fees?.slow),
    minimum: rate(fees?.minimum),
  };
}
const text = (value) => (typeof value === "string" ? value : "");
const boundedDescription = (value) => text(value).trim().slice(0, 256);
// The description of an invoice this wallet asks the engine to make. BOLT 1
// lets it carry no control, format, surrogate, private-use or unassigned
// character, and Beignet 0.41.0 refuses one that does
// (coreyphillips/beignet#2074). A note typed on a phone can hold a line
// break, or a joined emoji (U+200D, a format character), so line breaks and
// tabs become a space and the rest are left out.
const receiveDescription = (value) => cleanText(value, 256);
const receiveFee = (amount, flat, ppm) =>
  Number(
    BigInt(integerField(flat, "receive fee")) +
      (BigInt(amount || 0) * BigInt(integerField(ppm, "receive fee rate")) +
        999999n) /
        1000000n,
  );
const jitReceiveError = (error, stage) =>
  error?.code === "JIT_TIMEOUT"
    ? new WalletError(
        (stage === "quote"
          ? "Your primary was connected but did not answer the capacity request. Try again. "
          : "Your primary did not confirm the capacity request in time, so no invoice was created. Review the amount and try again. ") +
          "If you run that Beignet node, check that Liquidity provider is enabled there.",
        error.code,
        error.status,
      )
    : error;

export function validatePrimaryUri(input) {
  try {
    return parsePrimaryUri(input).uri;
  } catch (error) {
    throw new WalletError(error.message, "INVALID_PRIMARY");
  }
}
function validatePrimaryFallback(primaryUri, fallbackUri) {
  try {
    return (
      parsePrimaryFallback(parsePrimaryUri(primaryUri), fallbackUri)?.uri || null
    );
  } catch (error) {
    throw new WalletError(error.message, "INVALID_PRIMARY");
  }
}
export function normalizeConnection(connection) {
  let url;
  try {
    url = new URL(text(connection?.url).trim());
  } catch {
    throw new WalletError("Enter the full wallet host URL.", "INVALID_URL");
  }
  const local = ["localhost", "127.0.0.1", "[::1]", "::1", "10.0.2.2"].includes(
    url.hostname,
  );
  if (url.protocol !== "https:" && !(url.protocol === "http:" && local))
    throw new WalletError(
      "Use HTTPS for a remote wallet host. HTTP is only supported on loopback or the Android emulator host.",
      "INSECURE_URL",
    );
  if (
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    (url.pathname !== "/" && url.pathname !== "")
  )
    throw new WalletError(
      "Use only the wallet host origin, with no credentials, path, query or fragment.",
      "INVALID_URL",
    );
  if (
    connection.walletId != null &&
    (typeof connection.walletId !== "string" ||
      !/^[a-zA-Z0-9_-]{1,128}$/.test(connection.walletId))
  )
    throw new WalletError("Select a valid wallet.", "INVALID_WALLET");
  const token = text(connection?.token).trim();
  if (!token || /[\s\r\n]/.test(token))
    throw new WalletError(
      "Enter the wallet host access token.",
      "INVALID_TOKEN",
    );
  return Object.freeze({
    url: url.origin,
    token,
    ...(connection.walletId ? { walletId: connection.walletId } : {}),
  });
}
function activityStatus(status) {
  switch (String(status).toUpperCase()) {
    case "COMPLETED":
    case "PAID":
    case "CONFIRMED":
      return "completed";
    case "FAILED":
    case "CANCELLED":
      return "failed";
    case "EXPIRED":
      return "expired";
    case "UNKNOWN":
    case "UNCERTAIN":
      return "uncertain";
    default:
      return "pending";
  }
}
function legacyReceiveRequest(invoice) {
  if (
    typeof invoice.bolt11 !== "string" ||
    !invoice.bolt11 ||
    invoice.bolt11.length > 24000
  )
    return undefined;
  return {
    id: `payment:${invoice.paymentHash}`,
    uri: invoice.bolt11,
    bolt11: invoice.bolt11,
    paymentHash: invoice.paymentHash,
    amountSats:
      invoice.amountSats == null
        ? null
        : integerField(invoice.amountSats, "invoice amount"),
    description: boundedDescription(invoice.description),
    feeSats: 0,
    createdAt: asTime(invoice.createdAt),
    expiresAt:
      asTime(invoice.createdAt) + Number(invoice.expiry ?? 3600) * 1000,
    warnings: [],
    demo: false,
    legacy: true,
  };
}
function publicStoredRequest(value) {
  const lightningOnly = value?.bitcoinTracking === "lightning-only";
  requires(
    value &&
      typeof value.id === "string" &&
      value.id.length <= 160 &&
      typeof value.uri === "string" &&
      value.uri.length <= 24000 &&
      typeof value.bolt11 === "string" &&
      value.bolt11.length <= 24000 &&
      (lightningOnly
        ? value.address == null &&
          parsePayment(value.uri, { now: 0 }).kind === "bolt11"
        : typeof value.address === "string" && value.address.length <= 128) &&
      /^[a-fA-F0-9]{64}$/.test(value.paymentHash) &&
      Number.isFinite(value.expiresAt) &&
      value.expiresAt > 0,
    "The wallet returned incomplete saved request details.",
    "INVALID_RESPONSE",
  );
  return {
    id: value.id,
    uri: value.uri,
    ...(!lightningOnly ? { address: value.address } : {}),
    bolt11: value.bolt11,
    paymentHash: value.paymentHash.toLowerCase(),
    amountSats: amountOptional(value.amountSats),
    description: boundedDescription(value.description),
    feeSats: integerField(value.feeSats ?? 0, "receive fee"),
    expiresAt: value.expiresAt,
    warnings: Array.isArray(value.warnings)
      ? value.warnings
          .filter((w) => typeof w === "string")
          .slice(0, 5)
          .map((w) => w.slice(0, 512))
      : [],
    ...(Number.isFinite(value.createdAt) ? { createdAt: value.createdAt } : {}),
    ...(value.offlineReceive === true ? { offlineReceive: true } : {}),
    bitcoinTracking: lightningOnly
      ? "lightning-only"
      : value.bitcoinTracking === "ambiguous"
      ? "ambiguous"
      : "unique",
    demo: false,
  };
}
function publicStoredRequests(value) {
  requires(
    Array.isArray(value?.requests),
    "Saved requests unavailable",
    "INVALID_RESPONSE",
  );
  const requests = value.requests.map(publicStoredRequest);
  requires(
    new Set(requests.map((request) => request.paymentHash)).size ===
      requests.length,
    "Conflicting saved request details",
    "INVALID_RESPONSE",
  );
  const groups = new Map();
  for (const request of requests) {
    if (request.bitcoinTracking === "lightning-only") continue;
    const group = groups.get(request.address) || [];
    group.push(request);
    groups.set(request.address, group);
  }
  requires(
    [...groups.values()].every(
      (group) =>
        group.length === 1 ||
        group.every((request) => request.bitcoinTracking === "ambiguous"),
    ),
    "Conflicting saved address tracking details",
    "INVALID_RESPONSE",
  );
  return requests;
}
const HASH = /^[a-f0-9]{64}$/;
/**
 * The receipt hash a request's direct-funding offer is paid against, or null
 * when it carries none (wallet-core #38). Read from the envelope in its URI
 * rather than stored, so a request saved before this still has one, and read
 * with no clock, because an expired envelope still names its hash.
 */
function fundingReceiptHash(request) {
  if (request?.bitcoinTracking === "lightning-only") return null;
  try {
    const parsed = parsePayment(text(request?.uri), { now: 0 });
    const hash =
      parsed.kind === "onchain" ? text(parsed.funding?.receiptHash) : "";
    return HASH.test(hash) ? hash : null;
  } catch {
    return null;
  }
}
/**
 * The engine's record of the direct-funding payments it received, by receipt
 * hash. An engine or host without GET /direct-funding/received, or an answer
 * that is not a list, means no payments rather than an error: a request it
 * cannot speak for is still tracked by its invoice and its address.
 */
function directFundingReceipts(value) {
  const receipts = new Map();
  if (!Array.isArray(value)) return receipts;
  for (const entry of value) {
    const receiptHash = text(entry?.receiptHash).toLowerCase();
    const fundingTxid = text(entry?.fundingTxid).toLowerCase();
    if (!HASH.test(receiptHash) || !HASH.test(fundingTxid)) continue;
    if (entry.status !== "PAID" && entry.status !== "REVERTED") continue;
    const amount = /^[1-9][0-9]{0,15}$/.test(text(entry.amountSat))
      ? Number(entry.amountSat)
      : null;
    receipts.set(receiptHash, {
      fundingTxid,
      status: entry.status,
      amountSats: Number.isSafeInteger(amount) ? amount : null,
      paidAt: Number.isSafeInteger(entry.paidAt) && entry.paidAt > 0 ? entry.paidAt : null,
      // A host's own word: the deposit can no longer confirm.
      ...(entry.cancelled === true ? { cancelled: true } : {}),
    });
  }
  return receipts;
}
/**
 * Whether the engine reports an on-chain transaction as dropped: unconfirmed,
 * and gone from its server's mempool and blocks, because it was replaced, a
 * conflicting spend of its inputs confirmed, or the mempool evicted it
 * (beignet #1967, beignet-umbrel #285). It will not confirm, so it is not
 * pending. A confirmation outranks the flag.
 */
function isDropped(tx) {
  return tx?.dropped === true && !tx.confirmed;
}
/**
 * Whether a channel's current funding has locked: true, false while the
 * channel is still setting up on it, or null when the channel list cannot say.
 * The engine's own record of the fundings a channel locked
 * (lockedFundingTxids, beignet #1899, 0.36.0) answers first, in any state: it
 * is kept through close, and a funding it does not list is not known rather
 * than unlocked. Without it, a disconnect, or a restart, puts a channel in
 * AWAITING_REESTABLISH whatever state it was in. The state it was in before,
 * where the engine reports it, says which; so does a splice, in flight or
 * adopted, since one starts only from a locked channel and is adopted only
 * once both sides have sent splice_locked. A failed or closed channel may
 * never have locked.
 */
function currentFundingLocked(channel) {
  if (
    typeof channel?.fundingTxid === "string" &&
    lockedFundings(channel).includes(channel.fundingTxid)
  )
    return true;
  let state = channel?.state;
  if (state === "AWAITING_REESTABLISH") {
    if (
      channel.pendingSpliceTxid ||
      (Array.isArray(channel.previousFundingTxids) &&
        channel.previousFundingTxids.length > 0)
    )
      return true;
    if (typeof channel.preReestablishState !== "string") return null;
    state = channel.preReestablishState;
  }
  if (FUNDING_LOCKED_STATES.has(state)) return true;
  if (FUNDING_SETUP_STATES.has(state)) return false;
  return null;
}
/**
 * Whether a channel has locked a funding transaction: one that is on it and
 * known to have locked, or has spliced past it since. A channel on it that
 * has not, or may not have, or holding it as the splice it is waiting on, has
 * not been seen to. Neither has the transaction no channel names, which is not
 * a payment to count yet.
 */
function fundingLocked(channels, txid) {
  let locked = false;
  for (const channel of Array.isArray(channels) ? channels : []) {
    // The engine recorded this funding's lock, whatever the channel is now.
    if (lockedFundings(channel).includes(txid)) {
      locked = true;
      continue;
    }
    if (channel?.pendingSpliceTxid === txid) return false;
    if (channel?.fundingTxid === txid) {
      if (currentFundingLocked(channel) !== true) return false;
      locked = true;
    } else if (
      Array.isArray(channel?.previousFundingTxids) &&
      channel.previousFundingTxids.includes(txid)
    )
      locked = true;
  }
  return locked;
}
/**
 * A request's status from the direct-funding payment that paid it, or null
 * when none did or its splice was reverted (wallet-core #38). The payer funded
 * this wallet's channel, which settles no invoice and pays no address. It is
 * pending while that splice or open locks, and completed once the channel list
 * shows the funding locked; the engine keeps a closed channel listed with the
 * fundings it locked (lockedFundingTxids, beignet #1899, 0.36.0).
 *
 * The record's own lockedAt is not enough. A channel leaves the list only when
 * the engine voids or abandons it, and a zero-conf open whose funding the payer
 * double-spent locks first and is voided after: its record stays PAID with a
 * lockedAt, for money that never arrived. A completed status is never asked
 * again, so it must not rest on that.
 *
 * Null too when the amount is not known: an open-amount request the engine
 * recorded no amount for (one paid before it kept them) is not shown, and so
 * never saved, as a payment of 0.
 */
function directFundingStatus(request, receipts, channels, cancelled) {
  const receiptHash = fundingReceiptHash(request);
  const receipt = receiptHash ? receipts?.get(receiptHash) : undefined;
  if (receipt?.status !== "PAID" || cancelled?.has(receipt.fundingTxid)) return null;
  let amount = receipt.amountSats;
  if (amount == null) {
    try {
      amount = amountOptional(request.amountSats);
    } catch {
      amount = null;
    }
  }
  if (!Number.isSafeInteger(amount) || amount <= 0) return null;
  const locked = fundingLocked(channels, receipt.fundingTxid);
  return {
    phase: locked ? "completed" : "pending",
    receivedSats: amount,
    confirmedSats: locked ? amount : 0,
    pendingSats: locked ? 0 : amount,
    method: "direct-funding",
    paymentHash: text(request.paymentHash).toLowerCase(),
    fundingTxid: receipt.fundingTxid,
    txids: [],
  };
}
/** How an invoice of the engine's stands. One that waits is over when its time is. */
function invoiceStatus({ status, createdAt, expiry }, now) {
  const stated = activityStatus(status);
  const expiresAt = expiry != null ? asTime(createdAt) + Number(expiry) * 1000 : 0;
  return stated === "pending" && expiresAt && expiresAt <= now ? "expired" : stated;
}
export function mergeActivity(
  {
    payments = [],
    invoices = [],
    transactions = [],
    channels = [],
    sentTxids = [],
    assetHistory = [],
  },
  now = Date.now(),
) {
  const rows = new Map();
  // The transactions that fund this wallet's own channels. A splice moves a
  // channel onto a new funding transaction, so the current funding alone
  // loses the open once a deposit is spliced in, and does not name a splice
  // that is still locking. The engine reports those two where it can
  // (beignet-portable-engine #16). A transaction still locking into its
  // channel stays pending even once it has a confirmation, a disconnected one
  // included where the channel list says so (wallet-core #42). One it cannot
  // say about reads as before: an app keeping no ledger would otherwise show
  // every open pending again after each restart.
  const fundingTxids = new Set();
  const lockingTxids = new Set();
  for (const channel of channels) {
    const { fundingTxid, pendingSpliceTxid, previousFundingTxids } = channel;
    if (typeof fundingTxid === "string" && fundingTxid) {
      fundingTxids.add(fundingTxid);
      if (currentFundingLocked(channel) === false)
        lockingTxids.add(fundingTxid);
    }
    if (typeof pendingSpliceTxid === "string" && pendingSpliceTxid) {
      fundingTxids.add(pendingSpliceTxid);
      lockingTxids.add(pendingSpliceTxid);
    }
    if (Array.isArray(previousFundingTxids))
      for (const txid of previousFundingTxids)
        if (typeof txid === "string" && txid) fundingTxids.add(txid);
  }
  const explicitSends = new Set(sentTxids);
  for (const p of payments) {
    if (!p.paymentHash) continue;
    const kind = p.direction === "INCOMING" ? "received" : "sent";
    const id = `payment:${p.paymentHash}`;
    const payAll = payAllRecord(p.payAll);
    // Asset units moved, and what an outgoing payment lists as its amount and
    // fee is the bitcoin that carried them, never what was paid.
    const inUnits = p.auxiliary === true;
    const amountSats = inUnits && kind === "sent" ? p.auxiliaryValueSats ?? 0 : p.amountSats;
    const feeSats = inUnits ? null : p.feeSats;
    const next = {
      id,
      kind,
      title: kind === "received" ? "Payment received" : "Payment sent",
      description: text(p.metadata?.description),
      amountSats: payAll ? msatFloor(BigInt(payAll.deliveredMsat)) : integerField(amountSats, "payment amount"),
      feeSats: payAll ? msatCeil(BigInt(payAll.feeMsat)) : feeSats == null ? 0 : integerField(feeSats, "payment fee"),
      feeKnown: !!payAll || feeSats != null,
      ...(payAll ? { payAll } : {}),
      feeEstimated: !!payAll && activityStatus(p.status) !== "completed",
      status: activityStatus(p.status),
      timestamp: asTime(p.completedAt || p.createdAt),
      reference: p.paymentHash,
      paymentHash: p.paymentHash,
      ...(inUnits ? { asset: readAssetPart() } : {}),
    };
    const previous = rows.get(id);
    if (!previous || next.timestamp >= previous.timestamp) rows.set(id, next);
  }
  for (const i of invoices) {
    if (!i.paymentHash) continue;
    const id = `payment:${i.paymentHash}`;
    const receiveRequest = legacyReceiveRequest(i);
    const status = invoiceStatus(i, now);
    if (rows.has(id)) {
      const existing = rows.get(id);
      if (existing.kind === "received") {
        if (receiveRequest) existing.receiveRequest = receiveRequest;
        if (!existing.description) existing.description = text(i.description);
        // The reads can straddle settlement. A paid invoice proves receipt
        // even when /payments returned the earlier pending state. Keep the
        // payment's actual amount and fee, and never promote an outgoing row.
        if (status === "completed") existing.status = "completed";
        if (existing.status === "completed") continue;
        // An issued invoice can already have an incoming payment record before
        // it is paid. Show the request's amount and lifecycle until settlement.
      } else continue;
    }
    const paid = status === "completed";
    rows.set(id, {
      id,
      kind: paid ? "received" : "request",
      title: paid ? "Payment received" : "Payment request",
      description: text(i.description),
      amountSats:
        i.amountSats == null ? 0 : integerField(i.amountSats, "invoice amount"),
      feeSats: 0,
      feeKnown: false,
      feeEstimated: false,
      status,
      timestamp: asTime(i.createdAt),
      reference: i.paymentHash,
      paymentHash: i.paymentHash,
      ...(receiveRequest ? { receiveRequest } : {}),
      ...(i.auxiliary === true ? { asset: readAssetPart() } : {}),
    });
  }
  for (const tx of transactions) {
    if (!tx.txid) continue;
    const dropped = isDropped(tx);
    const internal = fundingTxids.has(tx.txid) && !explicitSends.has(tx.txid);
    const kind = internal
      ? "transfer"
      : tx.type === "received"
      ? "received"
      : tx.type === "sent"
      ? "sent"
      : "transfer";
    rows.set(`transaction:${tx.txid}`, {
      id: `transaction:${tx.txid}`,
      kind,
      title:
        kind === "received"
          ? "Bitcoin received"
          : kind === "sent"
          ? "Bitcoin sent"
          : "Wallet transfer",
      description: text(tx.description),
      amountSats: integerField(Math.abs(tx.valueSats), "transaction amount"),
      feeSats:
        tx.feeSats == null ? 0 : integerField(tx.feeSats, "transaction fee"),
      feeKnown: tx.feeSats != null,
      feeEstimated: false,
      status: dropped
        ? "failed"
        : tx.confirmed && !(internal && lockingTxids.has(tx.txid))
          ? "completed"
          : "pending",
      timestamp: asTime(tx.confirmTimestamp || tx.timestamp),
      reference: tx.txid,
      txid: tx.txid,
      ...(tx.address ? { address: tx.address } : {}),
      ...(dropped ? { dropped: true } : {}),
    });
  }
  mergeAssetHistory(rows, assetHistory);
  return [...rows.values()].sort(
    (a, b) => b.timestamp - a.timestamp || a.id.localeCompare(b.id),
  );
}
/**
 * The durable activity ledger (wallet-core #19 and #30). A wallet must never show
 * less than it already knew: an engine that answers a read with fewer rows,
 * a lookup that fails, or a relaunch must not shorten the history or move a
 * completed row back to pending, expired or failed, except when the drain
 * coordinator verifies a shallow reorg. The client keeps every
 * completed row it has shown, per wallet, and folds each read into it.
 */
const ACTIVITY_KINDS = new Set(["sent", "received", "transfer"]);
const RECEIVE_PHASES = new Set(["waiting", "partial", "pending", "completed"]);
const boundedText = (value, max) => text(value).slice(0, max);
const boundedId = (value) =>
  typeof value === "string" && value && value.length <= 128
    ? value
    : undefined;

const DRAIN_PHASES = new Set(["review", "preparing", "closing", "sweeping", "pending", "cancelling", "cancelled", "completed"]);
function drainRecord(value) {
  requires(value && /^[a-zA-Z0-9_-]{8,128}$/.test(value.requestId) &&
    DRAIN_PHASES.has(value.phase) && typeof value.address === "string" &&
    value.address.length > 0 && value.address.length <= 128 &&
    Array.isArray(value.txids) && value.txids.length <= (value.forceClose ? 4 : 2) &&
    value.txids.every((id) => typeof id === "string" && /^[a-f0-9]{64}$/.test(id)),
    "The wallet returned incomplete drain tracking.", "INVALID_RESPONSE");
  const row = { requestId: value.requestId, phase: value.phase, address: value.address,
    txids: [...new Set(value.txids)], feeEstimated: value.feeEstimated === true };
  for (const key of ["revision", "amountSats", "feeSats", "debitSats", "reviewedDebitSats", "closeAmountSats", "closeFeeSats", "sweepAmountSats", "sweepFeeSats", "createdAt", "expiresAt"])
    row[key] = integerField(value[key], `drain ${key}`);
  requires(row.amountSats + row.feeSats === row.debitSats &&
    row.closeAmountSats + row.sweepAmountSats === row.amountSats &&
    row.closeFeeSats + row.sweepFeeSats === row.feeSats,
    "The wallet returned inconsistent drain amounts.", "INVALID_RESPONSE");
  if (value.forceClose !== undefined) {
    const force = value.forceClose;
    requires(force && typeof force.channelId === "string" && /^[a-f0-9]{64}$/.test(force.channelId) &&
      Number.isSafeInteger(force.delayBlocks) && force.delayBlocks > 0 && force.delayBlocks <= 65535 &&
      typeof force.claimConfirmed === "boolean", "Invalid force close details.", "INVALID_RESPONSE");
    row.forceClose = { channelId: force.channelId, delayBlocks: force.delayBlocks,
      confirmationHeight: integerField(force.confirmationHeight, "close height"), claimConfirmed: force.claimConfirmed };
  }
  if (value.startedAt !== undefined) row.startedAt = integerField(value.startedAt, "drain start time");
  if (value.residualSats !== undefined) row.residualSats = integerField(value.residualSats, "remaining balance");
  return row;
}
const drainStatus = (phase) => phase === "completed" ? "completed" :
  phase === "cancelled" ? "failed" : phase === "review" ? "uncertain" : "pending";

function sameDrainTerms(next, saved) {
  return next.requestId === saved.requestId && next.address === saved.address &&
    next.reviewedDebitSats === saved.reviewedDebitSats &&
    next.forceClose?.channelId === saved.forceClose?.channelId &&
    next.forceClose?.delayBlocks === saved.forceClose?.delayBlocks;
}

function keepDrain(next, previous) {
  if (!previous?.drain) return next;
  if (!next.drain || !sameDrainTerms(next.drain, previous.drain) ||
      previous.drain.revision > next.drain.revision) return clone(previous);
  return next;
}

function activityStore(value) {
  if (value == null) return undefined;
  requires(
    typeof value.load === "function" && typeof value.save === "function",
    "An activity store needs load and save functions.",
    "INVALID_PARAMS",
  );
  return value;
}

// A stored row's receive status. Anything malformed drops the field, never
// the row, and nothing is spread from the stored value.
function ledgerReceiveStatus(value) {
  try {
    if (!value || typeof value !== "object" || !RECEIVE_PHASES.has(value.phase))
      return undefined;
    const transactions = Array.isArray(value.transactions)
      ? value.transactions
          .filter((tx) => boundedId(tx?.txid) && Number.isSafeInteger(tx.amountSats))
          .map((tx) => ({
            txid: tx.txid,
            amountSats: tx.amountSats,
            confirmed: tx.confirmed === true,
          }))
      : undefined;
    return {
      phase: value.phase,
      receivedSats: integerField(value.receivedSats, "received amount"),
      confirmedSats: integerField(value.confirmedSats, "confirmed amount"),
      pendingSats: integerField(value.pendingSats ?? 0, "pending amount"),
      ...(value.method === "lightning" ||
      value.method === "bitcoin" ||
      value.method === "direct-funding"
        ? { method: value.method }
        : {}),
      ...(HASH.test(text(value.fundingTxid))
        ? { fundingTxid: value.fundingTxid }
        : {}),
      ...(boundedId(value.activityId) ? { activityId: value.activityId } : {}),
      ...(boundedId(value.paymentHash)
        ? { paymentHash: value.paymentHash.toLowerCase() }
        : {}),
      txids: Array.isArray(value.txids) ? value.txids.filter(boundedId) : [],
      ...(boundedId(value.txid) ? { txid: value.txid } : {}),
      ...(transactions ? { transactions } : {}),
    };
  } catch {
    return undefined;
  }
}

// A stored row's saved request: the shape the registry returned, or the
// legacy invoice metadata, rebuilt through the same validators.
function ledgerReceiveRequest(value, paymentHash) {
  try {
    if (!value || typeof value !== "object") return undefined;
    if (value.legacy === true)
      return legacyReceiveRequest({
        bolt11: value.bolt11,
        paymentHash,
        amountSats: value.amountSats,
        description: value.description,
        createdAt: value.createdAt,
        expiry: Number.isFinite(value.expiresAt) && Number.isFinite(value.createdAt)
          ? Math.max(0, (value.expiresAt - value.createdAt) / 1000)
          : 3600,
      });
    const request = publicStoredRequest(value);
    return request.paymentHash === paymentHash ? request : undefined;
  } catch {
    return undefined;
  }
}

// A row as an app's store hands it back. Completed activity and validated
// drain progress qualify; other pending activity remains engine-owned.
function ledgerRow(raw) {
  try {
    if (!raw || typeof raw !== "object") return null;
    let drain;
    try { if (raw.drain) drain = drainRecord(raw.drain); }
    catch { /* Invalid optional progress cannot remove completed history. */ }
    const lost = takenBack(raw);
    const cancelled = isCancelledDeposit(raw);
    if ((!drain && !lost && !cancelled && raw.status !== "completed") || !ACTIVITY_KINDS.has(raw.kind)) return null;
    const id = boundedText(raw.id, 256);
    const reference = boundedText(raw.reference, 256);
    if (!id || !reference) return null;
    if (!Number.isFinite(raw.timestamp) || raw.timestamp < 0) return null;
    const row = {
      id,
      kind: raw.kind,
      title: boundedText(raw.title, 256),
      description: boundedText(raw.description, 1024),
      amountSats: integerField(raw.amountSats, "activity amount"),
      feeSats: integerField(raw.feeSats ?? 0, "activity fee"),
      feeKnown: raw.feeKnown === true,
      feeEstimated: raw.feeEstimated === true,
      status: drain ? (raw.status === "uncertain" ? "uncertain" : drainStatus(drain.phase)) : lost || cancelled ? "failed" : "completed",
      timestamp: raw.timestamp,
      reference,
    };
    if (boundedId(raw.txid)) row.txid = raw.txid;
    if (boundedId(raw.paymentHash)) row.paymentHash = raw.paymentHash.toLowerCase();
    if (boundedId(raw.address)) row.address = raw.address;
    if (drain) row.drain = drain;
    try {
      const payAll = payAllRecord(raw.payAll);
      if (payAll) row.payAll = payAll;
    } catch { /* Malformed optional data never removes a saved row. */ }
    const receiveRequest = ledgerReceiveRequest(raw.receiveRequest, row.paymentHash);
    if (receiveRequest) row.receiveRequest = receiveRequest;
    const receiveStatus = ledgerReceiveStatus(raw.receiveStatus);
    if (receiveStatus) row.receiveStatus = receiveStatus;
    if (cancelled) {
      row.dropped = true;
      if (!isCancelledDeposit(row)) return null;
    }
    if (raw.asset !== undefined) row.asset = { ...readAssetPart(raw.asset), ...(lost ? { lost: true } : {}) };
    const conversion = readConversion(raw.conversion);
    if (conversion?.id) row.conversion = conversion;
    return row;
  } catch {
    return null;
  }
}

/** Units their payer took back on chain. The wallet remembers that as it does a completed row. */
const takenBack = (row) => row.status === "failed" && row.asset?.lost === true;

/** What the wallet knew of a row and a read leaves out: exact pay-all amounts, drain progress, an asset, a switch. */
const keepKnown = (row, previous) =>
  keepSwitch(keepAsset(keepPayAll(keepDrain(row, previous), previous), previous), previous);

/**
 * A row whose own record has the last word, so that it undoes one the wallet
 * showed as completed: a composite whose transaction was dropped, units a payer
 * took back on chain, and a switch, unless its result is not known.
 */
const overturns = (row) =>
  row.status !== "completed" &&
  (droppedChannelSend(row) || row.asset?.lost === true || (!!row.conversion && row.status !== "uncertain"));

/** A request whose units have not come yet, where the engine alone had called it paid. */
const isUncounted = (row, previous) => row.kind === "request" && unitsKnown(row) && previous.asset?.units === null;

/**
 * Fold one read into what the wallet already knew. `known` is the wallet's
 * ledger of completed rows by id; `read` is this snapshot's rows. A read row
 * wins over the ledger unless it shows less than a completed row with the
 * same id (a pruned payment read as an unpaid request, a confirmed
 * transaction read as pending): forward moves such as a fee becoming known
 * or a receipt reclassified as a transfer flow through, a regression does
 * not. Completed rows the read no longer lists are kept, unless a read row
 * carries the same reference: a submission the engine now reports under its
 * transaction or payment id is the same row, not a lost one.
 */
function restoreActivity(known, read) {
  const ids = new Set(read.map((row) => row.id));
  const references = new Set(read.map((row) => row.reference));
  const byReference = new Map([...known.values()].map((row) => [row.reference, row]));
  const rows = read.map((row) => {
    const previous = known.get(row.id) ?? byReference.get(row.reference);
    // Drain progress comes from the durable coordinator, including a shallow
    // reorg or completed cancellation. Its current settlement state wins.
    // So does a dropped composite: only its record's stage completed it.
    if (previous && row.status !== "completed" && !row.drain && !overturns(row) && !isUncounted(row, previous))
      return { ...previous };
    return keepKnown(row, previous);
  });
  const kept = [...known.values()]
    .filter((row) => !ids.has(row.id) && !references.has(row.reference))
    .map((row) => ({ ...row }));
  return { rows: [...rows, ...kept], kept: new Set(kept) };
}

// Managers persist arbitrary Error.message values here, including errors from
// remote transports. Publish fixed diagnostics instead of copying their payload,
// which may contain credentials, stack traces, or private wallet data.
function publicSetupError(value) {
  if (typeof value !== "string" || !value.trim()) return undefined;
  const diagnostic = value.slice(0, 4096);
  const subject = /\belectrum\b|\bbitcoin server\b/i.test(diagnostic)
    ? "The Bitcoin server"
    : "The primary node";
  if (
    /genesis|wrong (?:bitcoin )?network|network mismatch|different (?:bitcoin )?network/i.test(
      diagnostic,
    )
  )
    return "The Bitcoin server is on a different network. Check the selected network and server, then retry setup.";
  if (
    /unauthori[sz]ed|forbidden|authentication|access denied|invalid.{0,12}token|token.{0,12}expired/i.test(
      diagnostic,
    )
  )
    return "The connection could not be authenticated. Check the host or relay connection settings, then retry setup.";
  if (
    /certificate|err_tls_|err_ssl_|\b(?:tls|ssl)\b.{0,32}(?:fail|error|verif|handshake)/i.test(
      diagnostic,
    )
  )
    return `${subject}'s secure connection could not be verified. Check the server and its certificate, then retry setup.`;
  if (/\bsocks\b|\btor\b/i.test(diagnostic))
    return "The private network connection is unavailable. Check Tor or relay settings, then retry setup.";
  if (
    /econnrefused|refused (?:the )?connection|connection refused|upstream_refused/i.test(
      diagnostic,
    )
  )
    return `${subject} refused the connection. Check that it is running and listening on the configured port, then retry setup.`;
  if (
    /enotfound|eai_again|\bdns\b|hostname.{0,24}resolved|address.{0,24}resolved|upstream_dns/i.test(
      diagnostic,
    )
  )
    return `${subject}'s address could not be resolved. Check the address and local network, then retry setup.`;
  if (/timed?\s*out|timeout|etimedout/i.test(diagnostic))
    return `${subject} connection timed out. Check the address, port, and network, then retry setup.`;
  if (/unreachable|enetunreach|ehostunreach/i.test(diagnostic))
    return `${subject} is unreachable. Check the network connection, then retry setup.`;
  if (
    /option_zeroconf|option_scid_alias|unsupported.{0,24}feature|did not negotiate/i.test(
      diagnostic,
    )
  )
    return "The primary node does not support a required wallet feature. Check the selected primary, then retry setup.";
  return "Primary setup could not complete. Check the node address and connection settings, then retry setup.";
}
function publicOfflineAvailability(value) {
  const available = value?.offlineReceiveAvailable;
  return {
    ...(available === true || available === false || available === null
      ? { offlineReceiveAvailable: available } : {}),
    ...(typeof value?.offlineReceiveReason === "string" || value?.offlineReceiveReason === null
      ? { offlineReceiveReason: value.offlineReceiveReason === null ? null : value.offlineReceiveReason.slice(0, 512) } : {}),
  };
}
/**
 * The ranked primaries a record mirrors (coreyphillips/beignet#1924), each
 * sanitized like the scalar primary: a checked pubkey, bounded text, the
 * fixed setup diagnostic and the offline-receive pair. Nothing for a record
 * from an engine that keeps one primary, so such a record reads as before.
 */
function publicPrimaries(lf) {
  if (!Array.isArray(lf?.primaries)) return {};
  const primaries = lf.primaries
    .filter((p) => p && PUBKEY_RE.test(text(p.pubkey)))
    .map((p) => {
      const setupError = publicSetupError(p.setupError);
      return {
        pubkey: text(p.pubkey).toLowerCase(),
        uri: typeof p.uri === "string" ? p.uri.slice(0, 512) : null,
        ...(p.fallbackUri === undefined
          ? {}
          : { fallbackUri: typeof p.fallbackUri === "string" ? p.fallbackUri.slice(0, 512) : null }),
        ...(typeof p.trusted === "boolean" ? { trusted: p.trusted } : {}),
        ...(typeof p.setup === "string" ? { setup: p.setup.slice(0, 32) } : {}),
        ...(setupError ? { setupError } : {}),
        ...(typeof p.connected === "boolean" ? { connected: p.connected } : {}),
        ...publicOfflineAvailability(p),
      };
    });
  const threshold = lf.primariesThresholdSat;
  return {
    primaries,
    ...(threshold === null || (Number.isSafeInteger(threshold) && threshold >= 0)
      ? { primariesThresholdSat: threshold }
      : {}),
    ...(lf.receiveTarget === null
      ? { receiveTarget: null }
      : PUBKEY_RE.test(text(lf.receiveTarget))
        ? { receiveTarget: text(lf.receiveTarget).toLowerCase() }
        : {}),
    ...(Array.isArray(lf.retainedPeers)
      ? {
          retainedPeers: lf.retainedPeers
            .filter((p) => p && PUBKEY_RE.test(text(p.pubkey)))
            .map((p) => ({
              pubkey: text(p.pubkey).toLowerCase(),
              channelCount: Number.isSafeInteger(p.channelCount) && p.channelCount >= 0 ? p.channelCount : 0,
              balanceSat: Number.isSafeInteger(p.balanceSat) && p.balanceSat >= 0 ? p.balanceSat : 0,
            })),
        }
      : {}),
  };
}
/**
 * The engine's ranked list merged with what the record and the peer list
 * know of each primary: the policy an app displays and edits. The engine's
 * figures (rank, balance, channel count, receive order) are its own; the
 * record supplies trust, fallback and setup; the peer list says who is
 * connected; the device engine's offline summary says who serves offline
 * receives.
 */
function mergedPolicy(policy, rec, peers, offline) {
  requires(
    policy && Array.isArray(policy.primaries),
    "The wallet returned an invalid primaries list.",
    "INVALID_RESPONSE",
  );
  const record = publicPrimaries(rec?.lfbw);
  const entries = new Map((record.primaries || []).map((p) => [p.pubkey, p]));
  const answers = new Map(
    (Array.isArray(offline?.peers) ? offline.peers : [])
      .filter((p) => p && typeof p.pubkey === "string")
      .map((p) => [p.pubkey.toLowerCase(), p]),
  );
  const connected = (pubkey) =>
    Array.isArray(peers) && peers.some((p) => p.pubkey === pubkey && peerConnected(p));
  const primaries = policy.primaries
    .filter((p) => p && PUBKEY_RE.test(text(p.pubkey)) && Number.isSafeInteger(p.rank) && p.rank >= 1)
    .map((p) => {
      const pubkey = text(p.pubkey).toLowerCase();
      const entry = entries.get(pubkey);
      const answer = answers.get(pubkey);
      const isConnected = Array.isArray(peers) ? connected(pubkey) : entry?.connected === true;
      return {
        pubkey,
        rank: p.rank,
        uri:
          entry?.uri ||
          (typeof p.uri === "string" ? p.uri.slice(0, 512) : "") ||
          (typeof p.host === "string" && Number.isSafeInteger(p.port) ? `${pubkey}@${p.host}:${p.port}` : ""),
        fallbackUri: entry?.fallbackUri ?? null,
        connected: isConnected,
        setup: entry?.setup || (isConnected ? "ready" : "pending"),
        ...(entry?.setupError ? { setupError: entry.setupError } : {}),
        ...(typeof entry?.trusted === "boolean" ? { trusted: entry.trusted } : {}),
        balanceSat: Number.isSafeInteger(p.balanceSat) && p.balanceSat >= 0 ? p.balanceSat : 0,
        channelCount: Number.isSafeInteger(p.channelCount) && p.channelCount >= 0 ? p.channelCount : 0,
        ...(typeof p.belowThreshold === "boolean" ? { belowThreshold: p.belowThreshold } : {}),
        isReceiveTarget:
          p.isReceiveTarget === true || (p.isReceiveTarget == null && policy.receiveTarget === pubkey),
        selectionOrder: Number.isSafeInteger(p.selectionOrder) && p.selectionOrder >= 1 ? p.selectionOrder : p.rank,
        ...publicOfflineAvailability(
          answer
            ? { offlineReceiveAvailable: answer.available, offlineReceiveReason: answer.reason }
            : entry || {},
        ),
      };
    })
    .sort((a, b) => a.rank - b.rank);
  return {
    thresholdSat:
      Number.isSafeInteger(policy.fillThresholdSat) && policy.fillThresholdSat >= 0
        ? policy.fillThresholdSat
        : null,
    receiveTarget: PUBKEY_RE.test(text(policy.receiveTarget))
      ? text(policy.receiveTarget).toLowerCase()
      : null,
    primaries,
  };
}
/** The policy a stopped engine cannot answer, from the record's mirror alone: nothing connected, no figures. */
function stoppedPolicy(rec) {
  const record = publicPrimaries(rec?.lfbw);
  const primaries = (record.primaries || []).map((p, i) => ({
    pubkey: p.pubkey,
    rank: i + 1,
    uri: p.uri || "",
    fallbackUri: p.fallbackUri ?? null,
    connected: false,
    setup: p.setup || "pending",
    ...(p.setupError ? { setupError: p.setupError } : {}),
    ...(typeof p.trusted === "boolean" ? { trusted: p.trusted } : {}),
    balanceSat: 0,
    channelCount: 0,
    isReceiveTarget: i === 0,
    selectionOrder: i + 1,
    ...publicOfflineAvailability(p),
  }));
  return {
    thresholdSat: record.primariesThresholdSat ?? null,
    receiveTarget: primaries[0]?.pubkey ?? null,
    primaries,
  };
}
/** A channel-send stage as an activity status: locked is done, aborted or conflicted failed, anything else still going. */
const channelSendStatus = (stage) =>
  stage === "LOCKED" ? "completed"
    : stage === "ABORTED" || stage === "CONFLICTED" ? "failed"
    : typeof stage === "string" && stage ? "pending"
    : "uncertain";
/**
 * The id a channel send keeps: its composite record's, once the engine has
 * started one. The engine names a send by the quote it executed only while
 * that runtime lives, and lists it under the record alone after a restart.
 */
const channelSendId = (s) => text(s?.compositeId) || text(s?.id);
/** A composite send's row whose transaction the engine reports dropped. */
const droppedChannelSend = (row) => row?.dropped === true && row.channelSend?.kind === "composite";
/**
 * The engine's composite channel sends as activity rows (coreyphillips/beignet#1922):
 * one sent payment each, never the internal funding outputs the transaction
 * also makes. The row's reference is the engine's record id, which is also
 * what the submission row of the same send was recorded under, so the two
 * read as one. A send whose transaction the engine reports dropped failed,
 * whatever stage its record is at: a record stays LOCKED after its
 * transaction is gone.
 */
function channelSendRows(sends, now, droppedTxids = new Set()) {
  return (Array.isArray(sends) ? sends : [])
    .filter((s) => s && s.kind === "composite" && channelSendId(s))
    .map((s) => {
      const dropped = droppedTxids.has(text(s.txid));
      const status = dropped ? "failed" : channelSendStatus(s.stage);
      const id = channelSendId(s);
      return {
        id: `channel-send:${id}`,
        kind: "sent",
        title:
          status === "completed" ? "Bitcoin sent"
            : status === "failed" ? "Payment declined"
            : status === "pending" ? "Bitcoin payment pending"
            : "Payment result unknown",
        description:
          dropped ? "Its transaction was replaced or dropped before it confirmed."
            : status === "failed" && text(s.reason) ? text(s.reason).slice(0, 200)
            : text(s.address) ? `Paid out of several channels in one transaction.` : "",
        amountSats: Number.isSafeInteger(s.amountSats) && s.amountSats >= 0 ? s.amountSats : 0,
        feeSats: Number.isSafeInteger(s.feeSats) && s.feeSats >= 0 ? s.feeSats : 0,
        feeKnown: true,
        feeEstimated: status !== "completed",
        status,
        timestamp: Number.isFinite(s.startedAt) ? s.startedAt : now,
        reference: id,
        ...(text(s.txid) ? { txid: text(s.txid) } : {}),
        ...(text(s.address) ? { address: text(s.address) } : {}),
        ...(dropped ? { dropped: true } : {}),
        channelSend: { kind: "composite", id, ...(text(s.stage) ? { stage: text(s.stage) } : {}) },
      };
    });
}
function publicReservation(value) {
  if (!value || typeof value.concurrent !== "boolean" || typeof value.state !== "string"
      || !Number.isSafeInteger(value.reservedInboundSats) || value.reservedInboundSats < 0
      || !Number.isSafeInteger(value.unresolvedSlots) || value.unresolvedSlots < 0
      || (value.concurrent && ![1, 2].includes(value.concurrentVersion))) return undefined;
  return { state: value.state, concurrent: value.concurrent,
    ...(value.concurrent ? { concurrentVersion: value.concurrentVersion } : {}),
    reservedInboundSats: value.reservedInboundSats, unresolvedSlots: value.unresolvedSlots };
}
function publicWallet(rec) {
  if (!rec?.id)
    throw new WalletError(
      "The host did not return a wallet.",
      "INVALID_RESPONSE",
    );
  const setupError = publicSetupError(rec.lfbw?.setupError);
  return {
    id: rec.id,
    name: text(rec.name),
    network: rec.network,
    ...(typeof rec.firstOpenBackupPending === "boolean" ? { firstOpenBackupPending: rec.firstOpenBackupPending } : {}),
    status: rec.status || (rec.running ? "running" : "stopped"),
    ...(rec.assets === true ? { assets: true } : {}),
    ...(rec.lfbw
      ? {
          lfbw: {
            enabled: !!rec.lfbw.enabled,
            mode: rec.lfbw.mode,
            primaryUri: rec.lfbw.primaryUri,
            primaryFallbackUri: rec.lfbw.primaryFallbackUri,
            primaryPubkey: rec.lfbw.primaryPubkey,
            primaryWalletId: rec.lfbw.primaryWalletId,
            setup: rec.lfbw.setup,
            ...(setupError ? { setupError } : {}),
            trusted: rec.lfbw.trusted,
            ...publicOfflineAvailability(rec.lfbw),
            ...publicPrimaries(rec.lfbw),
            ...(rec.lfbw.unpairedFunding &&
            Number.isFinite(rec.lfbw.unpairedFunding.at)
              ? { unpairedFunding: { at: rec.lfbw.unpairedFunding.at } }
              : {}),
            ...(rec.lfbw.lastSplice &&
            ["conflicted", "reverted"].includes(rec.lfbw.lastSplice.state)
              ? {
                  lastSplice: {
                    state: rec.lfbw.lastSplice.state,
                    spliceTxid: text(rec.lfbw.lastSplice.spliceTxid) || null,
                    conflictTxid:
                      text(rec.lfbw.lastSplice.conflictTxid) || null,
                    at: Number(rec.lfbw.lastSplice.at) || 0,
                  },
                }
              : {}),
            ...publicChannelize(rec.lfbw.lastChannelize),
            ...publicOffer(rec.lfbw.lastOffer),
          },
        }
      : {}),
  };
}
const CHANNELIZE_ACTIONS = new Set([
  "wait",
  "splice-in",
  "open",
  "open-v2",
  "failed",
]);
/**
 * The wallet's last channelize decision, sanitized: a small fixed set of
 * fields, bounded text, and nothing that came from a request body.
 */
function publicChannelize(last) {
  if (!last || !Number.isFinite(last.at) || !CHANNELIZE_ACTIONS.has(last.action))
    return {};
  const out = { action: last.action, at: last.at };
  if (text(last.reason)) out.reason = text(last.reason).slice(0, 200);
  if (text(last.error)) out.error = text(last.error).slice(0, 200);
  if (text(last.code)) out.code = text(last.code).slice(0, 64);
  if (Number.isSafeInteger(last.feeSats)) out.feeSats = last.feeSats;
  if (Number.isSafeInteger(last.amountSats)) out.amountSats = last.amountSats;
  if (Number.isFinite(last.retryAt)) out.retryAt = last.retryAt;
  if (text(last.fallbackFrom)) out.fallbackFrom = text(last.fallbackFrom);
  return { lastChannelize: out };
}
const OFFER_STATES = new Set(["accepted", "declined", "failed", "completed"]);
/** The last direct-funding offer this wallet answered, and why. */
function publicOffer(offer) {
  if (!offer || !Number.isFinite(offer.at) || !OFFER_STATES.has(offer.state))
    return {};
  return {
    lastOffer: {
      state: offer.state,
      reason: text(offer.reason) ? text(offer.reason).slice(0, 200) : null,
      at: offer.at,
    },
  };
}
const requires = (condition, message, code) => {
  if (!condition) throw new WalletError(message, code);
};
/** The answers of these reads after `ms` at most. One that is late by then is an error. */
async function answersWithin(reads, ms) {
  let timer;
  const late = new Promise((resolve) => {
    timer = setTimeout(() => resolve({ error: { code: "ASSETS_TIMEOUT" } }), ms);
  });
  const answers = await Promise.all(reads.map((read) => Promise.race([read, late])));
  clearTimeout(timer);
  return answers;
}
const validateReceiveMode = (mode) =>
  requires(
    mode === undefined || mode === "unified" || mode === "offline",
    "Choose a supported receive mode.",
    "INVALID_PARAMS",
  );
/** What a switch goes to: null for bitcoin, else an asset by its ID. */
const switchTarget = (to) => {
  const unit = typeof to === "string" ? readAsset(to) : null;
  requires(to === null || unit, "Choose bitcoin or an asset to switch to.", "INVALID_PARAMS");
  return unit?.assetId ?? null;
};
/** The module's own word that it knows no such switch or payment. A 404 of the engine says nothing about one. */
const unknownToModule = (error) => error?.refused === true && error.code === "NOT_FOUND";
// The codes of requests that are whole and name another way to pay than an invoice.
const OTHER_WAYS = new Set(["LNURL_UNSUPPORTED", "LIGHTNING_ADDRESS_UNSUPPORTED", "SILENT_PAYMENT_UNSUPPORTED", "BOLT12_REQUEST_UNSUPPORTED"]);
/**
 * A wallet that can hold assets pays invoices only, in either unit: an address
 * or an offer takes a channel it must not have. The text alone says so.
 */
const requireInvoice = (parsed) => {
  const { kind, code } = parsed.lightning ?? parsed;
  // A link can have an invoice in it that is left out here, as one for a part of a sat is.
  const leftOut = parsed.warnings?.some((warning) => warning.code === "LN_PAYLOAD_UNPARSEABLE");
  requires(!OTHER_WAYS.has(code) && kind !== "bolt12" && kind !== "onchain",
    assetMessage(leftOut ? "PAYMENT_UNSUPPORTED link" : "PAYMENT_UNSUPPORTED"), "PAYMENT_UNSUPPORTED");
};
/** Whether a payment in units can still end, or end another way. */
const isOpen = (phase) => ["pending", "uncertain"].includes(paymentStatus(phase));
const unitsKnown = (row) => !!row?.asset?.unit?.assetId && row.asset.units !== null;
/** Whether the engine knows more of a payment than the row that the module named last. */
const isBehind = (phase, engine) =>
  isOpen(phase) ? engine !== "pending" : phase === "failed" ? engine !== "failed" : phase === "expired" && engine === "completed";
/** The module's newest row of each payment, by its hash. It names what began last first, whatever the clock said. */
const newestRows = (rows) => {
  const newest = new Map();
  for (const row of rows) if (row?.paymentHash && !newest.has(row.paymentHash)) newest.set(row.paymentHash, row);
  return newest;
};
/** Refuses while the engine's record of a payment says that it is out or has arrived. */
const requireUnpaid = (prior, code = "ALREADY_SUBMITTED") =>
  requires(!prior || activityStatus(prior.status) === "failed",
    "This payment was already submitted. Check Activity before sending again.", code);
const requireNoSwitch = (running) => requires(!running, assetMessage("SWITCH_IN_PROGRESS"), "SWITCH_IN_PROGRESS");
const IN_BITCOIN = "This wallet holds bitcoin now. Enter the amount in sats.";
const IN_UNITS = "This wallet holds an asset. Enter the amount in its units.";
/** What a wallet with assets has on chain. Once it has its one channel, nothing of that moves into it, as it would in a plain wallet. */
const onChainNote = (sats, channel = true) =>
  `${formatSats(sats)} sats are on chain${channel ? ", not in your channel. You cannot pay with them" : ""}.`;
const NOT_OFFLINE = "This wallet does not support offline receiving.";
/** Emptying a wallet to an address takes ways that one with assets must not go. `unit` is what it holds. */
const noDrain = (unit) => new WalletError(
  unit ? "Switch this wallet to bitcoin first." : "The money in this wallet is taken out on your Umbrel's own page.",
  "DRAIN_UNAVAILABLE",
);
/**
 * Refuses an amount that does not fit an invoice which is paid in units. `fixed`
 * is what the invoice itself asks for in sats, or null.
 */
function checkUnits({ parsed, fixed, typed, units, max }) {
  if (fixed !== null) {
    requires(parsed.amountSats == null || parsed.amountSats === fixed, "The invoice amount and request disagree.", "AMOUNT_CONFLICT");
    requires(typed === null || typed === fixed, "The entered amount differs from the payment request.", "AMOUNT_CONFLICT");
    requires(units === null, "This payment request fixes its amount. Send that amount instead.", "AMOUNT_CONFLICT");
    return;
  }
  // Units are priced for the invoice alone. Only bitcoin pays exactly the
  // amount that stands beside one.
  requires(parsed.amountSats == null,
    "This request names its amount beside its invoice, and this wallet cannot pay that. Ask for an invoice with the amount in it.",
    "PAYMENT_UNSUPPORTED");
  requires(typed === null, IN_UNITS, "INVALID_AMOUNT");
  requires(!max, "Enter an amount. This wallet cannot send everything while it holds an asset.", "AMOUNT_REQUIRED");
  requires(units !== null, assetMessage("AMOUNT_REQUIRED"), "AMOUNT_REQUIRED");
}
function checkRequestUnits(typed, units) {
  requires(typed === null, IN_UNITS, "INVALID_AMOUNT");
  requires(units !== null, "Enter an amount for this payment request.", "AMOUNT_REQUIRED");
}
// What `send` says of a payment in units, by its status.
const SENT = {
  completed: "Payment sent.",
  pending: "Payment submitted. Follow its progress in Activity.",
  failed: "The payment did not go through. Nothing was sent.",
  uncertain: "The payment result is unknown. Check Activity before sending again.",
};
/** What a payment takes, as far as its review says. */
const costOf = ({ unit, units, feeUnits, amountSats }) => ({ unit, units, feeUnits, sats: amountSats });
/** What `send` answers for a review in units, by how its payment stands and what that takes. */
const sentUnits = ({ id, paymentHash }, status, { unit, units, feeUnits, sats }) => ({
  id, status, amountSats: sats, feeSats: 0, feeKnown: false, feeEstimated: false, paymentHash,
  asset: { unit: clone(unit), units, feeUnits }, message: SENT[status],
});
/** What `getReceiveStatus` answers for a request in units, by its phase and the units that came. */
function requestStatus({ paymentHash, unit, amountSats }, { phase, units }) {
  const [paid, lost] = [phase === "paid", phase === "lost"];
  const receivedSats = paid ? integerField(amountSats, "request amount") : 0;
  return {
    phase: paid ? "completed" : lost ? "failed" : "waiting",
    receivedSats, confirmedSats: receivedSats, pendingSats: 0, method: "lightning", paymentHash,
    ...(paid || lost ? { activityId: `payment:${paymentHash}`, asset: { unit, units, ...(lost ? { lost } : {}) } } : {}),
    txids: [],
  };
}
const knownRefusal = (error) =>
  error instanceof WalletError &&
  ([401, 403, 404].includes(error.status) ||
    [
      "INVALID_PARAMS",
      "INVALID_INVOICE",
      "INSUFFICIENT_FUNDS",
      "INVALID_AMOUNT",
      "NO_ROUTE",
      "PAY_ALL_REMAINDER",
    ].includes(error.code) ||
    DIRECT_FUNDING_REFUSAL_CODES.has(error.code));

export class WalletClient {
  constructor(connection, options = {}) {
    this.connection = normalizeConnection(connection);
    this.demo = false;
    this._fetch = options.fetch || globalThis.fetch;
    this._now = options.now || deviceTime;
    this._sendReviews = new Map();
    this._receiveQuotes = new Map();
    this._conversionReviews = new Map();
    // By wallet, the switch last started here or seen under way: what was last
    // said of it, when it was first known, and until when on the steady clock a
    // start of it that got no answer may still begin.
    this._switches = new Map();
    // Wallets with the start of a switch on its way.
    this._switchStarts = new Set();
    // The payments in units started here, by wallet and payment hash: the
    // review, and how the payment last stood.
    this._assetSends = new Map();
    // By wallet, the asset module's newest row of each payment hash, and the
    // hashes it has none for. Its reads are counted, since they can overlap.
    this._assetRows = new Map();
    this._assetReads = 0;
    this._paymentLocks = new Set();
    // Direct-funding envelopes a recipient refused before anything was spent.
    // The next review of the same request pays the address instead.
    this._fundingDeclined = new Set();
    this._localActivity = [];
    this._receiveStatusCache = new Map();
    this._savedReceiveRequests = [];
    // When, and for which wallet epoch, an engine answered NOT_FOUND for
    // GET /direct-funding/received.
    this._fundingRouteMissing = null;
    // Whether this wallet's saved requests have been read since it was opened.
    this._receiveRegistryRead = false;
    // What the asset module last said this wallet holds, and what is known of
    // each asset it has named.
    this._assetState = null;
    this._knownAssets = new Map();
    this._epoch = 0;
    // Completed activity per wallet, what the wallet has shown and must never
    // show less than (wallet-core #19). Keyed by wallet id, so selectWallet
    // leaves it alone; createWallet starts a fresh one for the new wallet.
    this._store = activityStore(options.store);
    this._ledgers = new Map();
    this._ledgerLoads = new Map();
    this._ledgerSaves = new Map();
    this._ledgerDirty = new Set();
  }
  /**
   * The wallet's ledger of completed rows, loaded from the app's store the
   * first time a wallet is read and kept in memory afterwards. A store that
   * fails or hands back nothing usable leaves an empty ledger; the reads
   * fill it from then on.
   */
  _ledgerFor(walletId) {
    if (!walletId) return Promise.resolve(new Map());
    let load = this._ledgerLoads.get(walletId);
    if (!load) {
      load = (async () => {
        const ledger = new Map();
        if (this._store)
          try {
            const rows = await this._store.load(walletId);
            if (Array.isArray(rows))
              for (const raw of rows) {
                const row = ledgerRow(raw);
                if (row && !ledger.has(row.id)) ledger.set(row.id, row);
              }
          } catch {}
        this._ledgers.set(walletId, ledger);
        return ledger;
      })();
      this._ledgerLoads.set(walletId, load);
    }
    return load;
  }
  // A wallet created under an id the client has seen before must not inherit
  // the old wallet's history.
  async _resetLedger(walletId) {
    const ledger = new Map();
    this._switches.delete(walletId);
    this._assetRows.delete(walletId);
    for (const [key, sent] of this._assetSends) if (sent.walletId === walletId) this._assetSends.delete(key);
    this._ledgers.set(walletId, ledger);
    this._ledgerLoads.set(walletId, Promise.resolve(ledger));
    await this._saveLedger(walletId, []);
  }
  async _saveLedger(walletId, rows) {
    if (!this._store) return;
    const previous = this._ledgerSaves.get(walletId) ?? Promise.resolve();
    const save = previous.catch(() => {}).then(() => this._store.save(walletId, rows));
    this._ledgerSaves.set(walletId, save);
    try {
      await save;
      if (this._ledgerSaves.get(walletId) === save) this._ledgerDirty.delete(walletId);
    } catch {
      this._ledgerDirty.add(walletId);
    }
  }
  // Remember every completed row this snapshot shows. The store hears about
  // it only when something changed, and a store that fails never fails the
  // snapshot.
  async _commitLedger(walletId, rows) {
    const ledger = this._ledgers.get(walletId);
    if (!ledger) return;
    let changed = false;
    for (const row of rows) {
      // A dropped composite is no longer a completed payment. Kept, its
      // completed row would come back once the engine stops listing it.
      if (overturns(row) && !takenBack(row)) {
        for (const [id, saved] of ledger)
          if (id === row.id || saved.reference === row.reference) {
            ledger.delete(id);
            changed = true;
          }
        continue;
      }
      if (row.status !== "completed" && !row.drain && !takenBack(row) && !isCancelledDeposit(row)) continue;
      const { receiveStatusUnavailable, ...read } = row;
      let final = keepKnown(read, ledger.get(row.id));
      // Replace a locally submitted row with its engine identity. Otherwise
      // pruning that engine read would restore both copies of the payment.
      // So with a deposit: its last row is the one to remember.
      for (const [id, saved] of ledger) {
        if (id !== row.id && (saved.reference === row.reference ||
          (final.conversion?.txid && final.conversion.txid === saved.txid) ||
          final.drain?.txids.includes(saved.txid) || isSameDeposit(final, saved))) {
          final = keepPayAll(final, saved);
          ledger.delete(id);
          changed = true;
        }
      }
      const previous = ledger.get(row.id);
      if (previous && JSON.stringify(previous) === JSON.stringify(final))
        continue;
      ledger.set(row.id, clone(final));
      changed = true;
    }
    if (changed || this._ledgerDirty.has(walletId))
      await this._saveLedger(walletId, clone([...ledger.values()].sort((a, b) => b.timestamp - a.timestamp)));
    else await this._ledgerSaves.get(walletId)?.catch(() => {});
  }
  selectWallet(id) {
    requires(
      typeof id === "string" && /^[a-zA-Z0-9_-]{1,128}$/.test(id),
      "Select a valid wallet.",
      "INVALID_WALLET",
    );
    this._epoch++;
    this.connection = Object.freeze({ ...this.connection, walletId: id });
    this._sendReviews.clear();
    this._receiveQuotes.clear();
    this._conversionReviews.clear();
    this._receiveStatusCache.clear();
    this._savedReceiveRequests = [];
    this._receiveRegistryRead = false;
    this._assetState = null;
    this._knownAssets.clear();
  }
  _assertEpoch(epoch) {
    requires(
      epoch === this._epoch,
      "The selected wallet changed. Refresh before continuing.",
      "WALLET_CHANGED",
    );
  }
  _walletPath(path, walletId = this.connection.walletId) {
    requires(walletId, "Choose a wallet first.", "NO_WALLET");
    return `/wallets/${encodeURIComponent(walletId)}/api${path}`;
  }
  async _request(path, method = "GET", body, readOnly = method === "GET", headers) {
    let response;
    let timeout;
    const controller = readOnly ? new AbortController() : null;
    // JIT quotes have their own 15-second peer reply window. Leave room for
    // that typed result to return through the host instead of aborting first.
    // The same peer prices what the asset module does.
    const timeoutMs =
      (method === "GET" &&
        /^\/wallets\/[^/]+\/api\/jit\/quote(?:\?|$)/.test(path)) ||
      (method === "POST" && /\/api\/x\/assets\/((switch|send|receive)\/quote|receive)$/.test(path))
        ? 25000
        : 15000;
    if (controller) timeout = setTimeout(() => controller.abort(), timeoutMs);
    try {
      response = await this._fetch(this.connection.url + path, {
        method,
        headers: {
          Authorization: `Bearer ${this.connection.token}`,
          Accept: "application/json",
          ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
          ...headers,
        },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
        credentials: "omit",
        redirect: "error",
        cache: "no-store",
        ...(controller ? { signal: controller.signal } : {}),
      });
    } catch {
      throw new WalletError(
        readOnly
          ? "Cannot reach the wallet host. Check the connection and try refreshing."
          : "The connection ended before the wallet confirmed the result. Check Activity before attempting this action again.",
        readOnly ? "NETWORK_ERROR" : "RESULT_UNCERTAIN",
      );
    } finally {
      if (timeout) clearTimeout(timeout);
    }
    let envelope;
    try {
      envelope = await response.json();
    } catch {
      throw new WalletError(
        "The wallet host returned an unreadable response.",
        "INVALID_RESPONSE",
        response.status,
      );
    }
    if (!response.ok || envelope?.ok === false) {
      const raw =
        text(envelope?.error?.message) ||
        `Wallet host request failed (${response.status}).`;
      // A refusal by one of the daemon's modules is wrapped in the daemon's.
      const refusal = envelope?.error?.extension;
      throw Object.assign(
        new WalletError(
          raw.split(this.connection.token).join("[redacted]"),
          text(refusal?.code) || envelope?.error?.code || "HOST_ERROR",
          response.status,
        ),
        refusal ? { refusal } : {},
      );
    }
    if (!envelope || !Object.prototype.hasOwnProperty.call(envelope, "result"))
      throw new WalletError(
        "The wallet host returned an unexpected response.",
        "INVALID_RESPONSE",
        response.status,
      );
    return envelope.result;
  }
  _get(path) {
    return this._request(this._walletPath(path));
  }
  _post(path, body, readOnly = false) {
    return this._request(this._walletPath(path), "POST", body, readOnly);
  }
  async listWallets() {
    const records = await this._request("/api/wallets");
    requires(
      Array.isArray(records),
      "The wallet returned an invalid wallet list.",
      "INVALID_RESPONSE",
    );
    return records.filter((r) => r.lfbw?.enabled).map(publicWallet);
  }
  async getConfig() {
    const value = await this._request("/api/config");
    // Kept for `_hostConfig`: the snapshot after it need not ask again.
    this._configCache = { at: this._now(), value: value || {} };
    return value;
  }
  async getRecoveryPhrase() {
    const epoch = this._epoch;
    const result = await this._get("/mnemonic");
    this._assertEpoch(epoch);
    requires(
      typeof result?.mnemonic === "string" &&
        result.mnemonic.trim().split(/\s+/).length >= 12,
      "The wallet did not return a recovery phrase.",
      "INVALID_RESPONSE",
    );
    return result.mnemonic;
  }
  async getRecoveryStatus() {
    const epoch = this._epoch;
    const result = await this._get("/recovery/status");
    this._assertEpoch(epoch);
    const phases = ["idle", "settling", "applying", "applied", "refused"];
    const states = ["disabled", "running", "restore-required", "restoring", "restart-required", "fenced"];
    requires(
      ["off", "peer-storage", "async-remote", "quorum"].includes(result?.mode) &&
        states.includes(result?.state) &&
        typeof result?.autoApply?.enabled === "boolean" &&
        phases.includes(result?.autoApply?.phase) &&
        (result.node == null || Array.isArray(result.node.channels)),
      "The wallet returned an incomplete recovery status.",
      "INVALID_RESPONSE",
    );
    return {
      mode: result.mode,
      state: result.state,
      importPending: result.importPending === true,
      importComplete: result.importComplete === true,
      autoApply: {
        enabled: result.autoApply.enabled,
        phase: result.autoApply.phase,
        lastReason: typeof result.autoApply.lastReason === "string"
          ? result.autoApply.lastReason.slice(0, 512) : null,
      },
      capsuleCount: integerField(result.capsules?.candidates ?? 0, "recovery backup count"),
      backupChannelCount: result.capsules?.best == null ? null
        : integerField(result.capsules.best.channelCount, "backup channel count"),
      channels: (result.node?.channels ?? []).map((channel) => {
        requires(
          typeof channel?.channelId === "string" && /^[a-f0-9]{64}$/i.test(channel.channelId) &&
            typeof channel.status === "string" && channel.status.length <= 80,
          "The wallet returned an invalid recovered channel.",
          "INVALID_RESPONSE",
        );
        return {
          channelId: channel.channelId,
          status: channel.status,
          restoreRecencyUnproven: channel.restoreRecencyUnproven === true,
          fundingUnidentified: channel.fundingUnidentified === true,
        };
      }),
    };
  }
  async createWallet({
    name,
    network = "mainnet",
    primaryUri,
    electrum,
    mnemonic,
    seedFrom,
    recoveryAutoApply,
  } = {}) {
    requires(
      ["mainnet", "testnet", "regtest"].includes(network),
      "Choose a supported Bitcoin network.",
      "INVALID_NETWORK",
    );
    // A host can make the wallet from the phrase of one it holds on another
    // network. It is told which, and the phrase never leaves it.
    requires(
      seedFrom === undefined ||
        (seedFrom && !this.embedded && mnemonic === undefined &&
          typeof seedFrom.walletId === "string" && /^[A-Za-z0-9-]{1,64}$/.test(seedFrom.walletId) &&
          ["mainnet", "testnet", "regtest"].includes(seedFrom.network) && seedFrom.network !== network),
      "Choose an existing wallet on another network to share its recovery phrase.",
      "INVALID_PARAMS",
    );
    // An existing recovery phrase restores that wallet's keys; the engine
    // checks the words and their checksum. The phrase is sent once and never
    // enters a record, a snapshot or an error.
    const phrase =
      typeof mnemonic === "string"
        ? mnemonic.trim().toLowerCase().split(/\s+/).filter(Boolean)
        : [];
    requires(
      mnemonic === undefined || (typeof mnemonic === "string" && [12, 15, 18, 21, 24].includes(phrase.length)),
      "Enter a valid recovery phrase of 12 to 24 words.",
      "INVALID_MNEMONIC",
    );
    requires(
      recoveryAutoApply === undefined || typeof recoveryAutoApply === "boolean",
      "Choose whether to recover channel backups.",
      "INVALID_PARAMS",
    );
    if (recoveryAutoApply === true) {
      requires(phrase.length > 0, "Enter the existing wallet's recovery phrase.", "INVALID_MNEMONIC");
      requires(this.embedded, "Channel recovery import is only available for this browser wallet.", "RECOVERY_UNAVAILABLE");
      const config = await this.getConfig();
      requires(config?.recoveryAutoApplyAvailable === true,
        "Reopen the wallet to load the version that supports channel recovery import.", "RECOVERY_UNAVAILABLE");
    }
    const uri = validatePrimaryUri(
      primaryUri || (network === "mainnet" ? DEFAULT_PRIMARY_URI : ""),
    );
    const created = await this._request("/api/wallets", "POST", {
      name: boundedDescription(name) || "My wallet",
      network,
      ...(electrum ? { electrum } : {}),
      ...(seedFrom ? { seedFrom: { walletId: seedFrom.walletId, network: seedFrom.network } } : {}),
      ...(phrase.length ? { mnemonic: phrase.join(" ") } : {}),
      ...(recoveryAutoApply === true ? { recoveryAutoApply: true } : {}),
      recoveryMode: "peer-storage",
      tor: uri.includes(".onion:"),
      lfbw: {
        enabled: true,
        primaryUri: uri,
        trusted: true,
        initialChannelSats: 0,
      },
    });
    const wallet = publicWallet(created?.record);
    const warnings = Array.isArray(created.warnings)
      ? created.warnings
          .filter((warning) => typeof warning === "string" && warning.trim())
          .slice(0, 5)
          .map((warning) => warning.trim().slice(0, 512))
      : [];
    this.selectWallet(wallet.id);
    await this._resetLedger(wallet.id);
    return {
      ...wallet,
      ...(typeof created.mnemonic === "string"
        ? { mnemonic: created.mnemonic }
        : {}),
      ...(warnings.length ? { warnings } : {}),
    };
  }
  _managerWalletPath(suffix = "") {
    requires(this.connection.walletId, "Choose a wallet first.", "NO_WALLET");
    return `/api/wallets/${encodeURIComponent(
      this.connection.walletId,
    )}${suffix}`;
  }
  async startWallet() {
    await this._request(this._managerWalletPath("/start"), "POST", {});
  }
  async refreshWallet() {
    await this._post("/wallet/refresh", {}, true);
  }
  /**
   * What the wallet's engine reports about itself, in one read, for the
   * owner to look at when a payment or a move is not behaving. Figures only:
   * no keys, no secrets, no raw error payloads beyond what publicWallet
   * already admits.
   */
  async diagnostics() {
    const rec = await this._record();
    const read = (path) => this._get(path).catch(() => null);
    const [info, health, balance, liquidity, channels, peers, utxos, funding, graph] =
      await Promise.all([
        read("/info"),
        read("/health"),
        read("/balance"),
        read("/liquidity"),
        read("/channels"),
        read("/peers"),
        read("/utxos"),
        read("/direct-funding/config"),
        read("/graph/info"),
      ]);
    const primaryPubkey = rec.lfbw?.primaryPubkey || null;
    const connectedPeer = (pubkey) => Array.isArray(peers)
      ? peers.find(p => p.pubkey === pubkey &&
          (p.state === "connected" || p.state === "ready" || p.connected === true))
      : null;
    const transportOf = (peer, uri, fallbackUri) => {
      if (!peer) return null;
      if (peer.transport === "iroh") {
        const path = peer.iroh?.path;
        return path === "direct" || path === "relay" ? `iroh-${path}` : "iroh-unknown";
      }
      const onion = peer.host?.endsWith(".onion") || (uri?.includes("@iroh:") && fallbackUri);
      return onion ? "tor" : peer.transport || "tcp";
    };
    const primaryPeer = connectedPeer(primaryPubkey);
    const primaryTransport = transportOf(primaryPeer, rec.lfbw?.primaryUri, rec.lfbw?.primaryFallbackUri);
    const ranked = Array.isArray(rec.lfbw?.primaries);
    const keys = primaryKeys(rec.lfbw);
    const rankOf = new Map(keys.map((key, index) => [key, index + 1]));
    const wallet = publicWallet(rec);
    return {
      checkedAt: this._now(),
      primaryTransport,
      primaryRttMs: primaryPeer?.iroh?.rttMs ?? null,
      ...(ranked
        ? {
            primaries: (wallet.lfbw?.primaries ?? []).map((entry, index) => {
              const peer = connectedPeer(entry.pubkey);
              return {
                pubkey: entry.pubkey,
                rank: index + 1,
                connected: !!peer,
                transport: transportOf(peer, entry.uri, entry.fallbackUri),
                rttMs: peer?.iroh?.rttMs ?? null,
              };
            }),
          }
        : {}),
      wallet: wallet.lfbw ?? null,
      blockHeight: Number.isFinite(info?.blockHeight) ? info.blockHeight : null,
      electrumConnected:
        typeof health?.electrumConnected === "boolean"
          ? health.electrumConnected
          : null,
      primaryConnected: Array.isArray(peers)
        ? peers.some(
            (p) =>
              p.pubkey === primaryPubkey &&
              (p.state === "connected" || p.state === "ready" || p.connected === true),
          )
        : null,
      balance: balance
        ? {
            onchain: Number(balance.onchain) || 0,
            lightning: Number(balance.lightning) || 0,
            splicingSats: Number(balance.splicingSats) || 0,
          }
        : null,
      sendableSats: Number.isFinite(liquidity?.sendableSats)
        ? liquidity.sendableSats
        : null,
      // The network map routes are found on. A device with a handful of
      // channels here cannot route past its primary.
      graph:
        graph && Number.isFinite(graph.channelCount)
          ? {
              nodes: Number(graph.nodeCount) || 0,
              channels: graph.channelCount,
              lastSyncAt: Number.isFinite(graph.lastSyncAt) ? graph.lastSyncAt : null,
            }
          : null,
      utxos: Array.isArray(utxos)
        ? utxos.map((u) => ({
            valueSats: Number(u.valueSats) || 0,
            height: Number(u.height) || 0,
          }))
        : null,
      channels: Array.isArray(channels)
        ? channels.map((c) => ({
            channelId: text(c.channelId),
            withPrimary: ranked ? keys.includes(c.peerPubkey) : c.peerPubkey === primaryPubkey,
            ...(ranked ? { peerRank: rankOf.get(c.peerPubkey) ?? null } : {}),
            state: text(c.state),
            htlcUsable: c.htlcUsable ?? null,
            fundingConfirmed: c.fundingConfirmed ?? null,
            fundingTxid: text(c.fundingTxid) || null,
            capacitySats: Number(c.capacitySats) || 0,
            localBalanceSats: Number(c.localBalanceSats) || 0,
            remoteBalanceSats: Number(c.remoteBalanceSats) || 0,
            ...(c.pendingSpliceLocalBalanceSats != null
              ? { pendingSpliceLocalBalanceSats: Number(c.pendingSpliceLocalBalanceSats) }
              : {}),
            ...(c.payThroughSplice != null
              ? { payThroughSplice: !!c.payThroughSplice }
              : {}),
            ...(c.restoreRecencyUnproven ? { restoreRecencyUnproven: true } : {}),
            ...(c.fundingUnaccounted ? { fundingUnaccounted: true } : {}),
          }))
        : null,
      directFunding: funding
        ? {
            lspPubkey: text(funding.lspPubkey) || null,
            lspHost: text(funding.lspHost) || null,
            lspPort: Number(funding.lspPort) || null,
            allowSplice: funding.allowSplice ?? null,
            allowUnpairedSplice: funding.allowUnpairedSplice ?? null,
            unpairedSpliceDepth: funding.unpairedSpliceDepth ?? null,
            minAmountSat: funding.minAmountSat ?? null,
          }
        : null,
    };
  }
  /**
   * The host's capability flags, read at most once a minute: every snapshot
   * asks whether the engine ranks primaries and sends out of several
   * channels, and the answer does not change while the engine runs.
   */
  async _hostConfig() {
    const now = this._now();
    if (this._configCache && now - this._configCache.at < 60000) return this._configCache.value;
    let value;
    try {
      value = await this.getConfig();
    } catch {
      return {};
    }
    this._configCache = { at: now, value: value || {} };
    return this._configCache.value;
  }
  /**
   * The ranked primaries policy, or null when the engine keeps one primary
   * (`primariesAvailable` absent), so every caller keeps the one-primary
   * path exactly as before. A stopped engine answers from the record's
   * mirror alone.
   */
  async _primariesPolicy(rec, peers, offline, { force = false } = {}) {
    // The record lists `primaries` only when its engine keeps the ranked
    // list; a record from an engine with one primary has the scalar fields
    // alone, and no read is spent on asking.
    if (!force && !Array.isArray(rec?.lfbw?.primaries)) return null;
    let policy;
    try {
      policy = await this._get("/primaries");
    } catch (error) {
      if (error?.code === "WALLET_STOPPED") return stoppedPolicy(rec);
      if (error?.code === "NOT_FOUND" || error?.status === 404) return null;
      throw error;
    }
    return mergedPolicy(policy, rec, peers, offline);
  }
  /** Whether receives that name no peer are steered by the engine: a policy with at least one primary. */
  _steering(policy) {
    return !!policy && policy.primaries.length > 0;
  }
  async _record() {
    requires(this.connection.walletId, "Choose a wallet first.", "NO_WALLET");
    const record = await this._request(
      `/api/wallets/${encodeURIComponent(this.connection.walletId)}`,
    );
    requires(
      record?.lfbw?.enabled,
      "Choose a Lightning-first wallet.",
      "NOT_LFBW",
    );
    return record;
  }
  /**
   * A clock that goes on when the device's own is set, though it can stand still
   * while the device sleeps. It counts from anywhere, so it is compared with
   * itself alone. A clock that an app gives is taken to be never set.
   */
  _steady() {
    return this._now === deviceTime ? globalThis.performance?.now?.() ?? deviceTime() : this._now();
  }
  /**
   * Whether a price that ends at `expiresAt`, and at `until` on the steady
   * clock, is still good by both. One in bitcoin has the first alone.
   */
  _isGood({ expiresAt }, until = Infinity) {
    return expiresAt > this._now() && until > this._steady();
  }
  /**
   * Asks the asset module, whose times ahead come by the clock here. A refusal
   * keeps its code and gets this package's words. `refused` marks one of the
   * module's own: only the module can say what it did or did not do.
   */
  async _asset(path, { body, readOnly, headers, walletId } = {}) {
    const asked = { now: this._now(), steady: this._steady() };
    try {
      const answer = await this._request(
        this._walletPath(`/x/assets${path}`, walletId), body ? "POST" : "GET", body, readOnly, headers,
      );
      // The daemon repeats its answer to a key for a day, with the time of the
      // first one, and nobody here can tell. So none of its times counts.
      return headers ? answer : byClockHere(answer, asked);
    } catch ({ code, status, refusal }) {
      const details = byClockHere(refusal?.details, asked);
      throw Object.assign(new WalletError(refusalMessage(code, details, this._now()), code, status), {
        ...(refusal ? { refused: true } : {}),
        ...(Number.isSafeInteger(details?.retryAt) ? { retryAt: details.retryAt } : {}),
        ...readHighFee(details),
      });
    }
  }
  /**
   * Starts a snapshot's reads of the asset module, once the wallet's record
   * names one: the state, the history, the switch under way by its ID, older
   * pages of the history for what `engine` lists, the payments made here, and
   * those that ended meanwhile. None of them rejects: each answers with a value
   * or an error.
   */
  _askAssets(record, engine) {
    const { walletId } = this.connection;
    const read = ++this._assetReads;
    const ask = (call) =>
      record
        .then((rec) => (rec.assets === true ? call() : null))
        .then((value) => ({ value }), (error) => ({ error }));
    const state = ask(() => this._asset("/state", { walletId }));
    const underWay = async () => {
      const stated = readConversion((await state).value?.conversion);
      const last = this._switches.get(walletId)?.conversion;
      // One that was started here may not be in the state yet.
      const id = stated?.id ?? (last && isUnderWay(last) ? last.id : null);
      return id && this._findSwitch(walletId, id);
    };
    const history = ask(async () => this._rememberRows(walletId, read, await this._asset("/history", { walletId })));
    const older = async () => this._readOn(walletId, read, (await history).value, await engine);
    const sends = () => Promise.all(this._sentFrom(walletId).filter(({ phase }) => isOpen(phase)).map((sent) => {
      sent.old = true;
      return this._findPayment(sent);
    }));
    const sent = ask(sends);
    const again = async () => {
      await Promise.all([history, sent]);
      return this._askAgain(walletId, read, (await engine).payments);
    };
    return [state, history, ask(underWay), ask(older), sent, ask(again)];
  }
  /**
   * Asks once more for a payment in units that the engine's list calls paid and
   * that was still open when the module said how it stands: that try may have
   * failed between the two answers, and a later one have paid. The newest one by
   * now is the one that was paid, unless it has failed. The engine marks a
   * payment with its first units, so one that was paid without the mark was
   * paid in bitcoin, and says nothing of a try in units.
   */
  async _askAgain(walletId, read, payments) {
    const { rows } = this._rowsKnown(walletId);
    await Promise.all(payments.map(async ({ paymentHash, status, auxiliary }) => {
      const row = rows.get(paymentHash);
      const sent = this._assetSends.get(`${walletId}:${paymentHash}`);
      const named = row?.read >= read && row.kind === "send" && isOpen(row.phase);
      const heard = sent && !sent.old && isOpen(sent.phase);
      if (auxiliary !== true || activityStatus(status) !== "completed" || !(named || heard)) return;
      const said = readPayment(await this._asset(`/send?paymentHash=${paymentHash}`, { walletId }).catch(() => null), paymentHash);
      if (!said?.cost || said.phase === "failed") return;
      said.phase = "paid";
      if (sent) this._hearPayment(sent, said);
      if (named) Object.assign(row, said.cost, { quoteId: said.quoteId, phase: said.phase });
    }));
  }
  _rowsKnown(walletId) {
    if (!this._assetRows.has(walletId))
      this._assetRows.set(walletId, { rows: new Map(), missing: new Map(), absent: new Set(), search: null });
    return this._assetRows.get(walletId);
  }
  /**
   * Keeps what the module's history says of payments, for the reads that leave
   * them out. Of several tries of a payment the last read that names one tells,
   * and there the first page.
   */
  _rememberRows(walletId, read, history) {
    const { rows } = this._rowsKnown(walletId);
    for (const [paymentHash, row] of newestRows(listOf(history, "rows")))
      if (!(rows.get(paymentHash)?.read >= read)) rows.set(paymentHash, { ...row, read });
    return history;
  }
  /**
   * Reads on in the module's history while the engine lists an asset payment
   * whose units nobody here knows, or an old request that may be one: the first
   * page has the newest rows alone. What was read stays known when a later page
   * fails, and what no page names is not searched for again.
   */
  async _readOn(walletId, read, first, { payments, invoices, ledger, savedRequests }) {
    if (!first) return;
    const known = this._rowsKnown(walletId);
    const rows = listOf(first, "rows");
    const fresh = newestRows(rows);
    const named = known.rows;
    const missing = (known.missing = new Map());
    // The engine marks an invoice only once units have paid it. A request that is saved is in bitcoin.
    const saved = new Set(listOf(savedRequests, "requests").map((request) => request?.paymentHash));
    const mayBeInUnits = ({ paymentHash, status, createdAt }) => typeof first.next === "string" && !saved.has(paymentHash) &&
      activityStatus(status) !== "completed" && asTime(createdAt) <= rows[rows.length - 1]?.at;
    const listed = [
      // No payment in bitcoin begins before the tries in units have failed.
      ...payments.filter(({ auxiliary, paymentHash }) => auxiliary === true || named.has(paymentHash))
        .map(({ auxiliary, paymentHash, status }) => [paymentHash, auxiliary === true ? activityStatus(status) : "failed"]),
      ...invoices.filter((invoice) => invoice.auxiliary === true || named.has(invoice.paymentHash) || mayBeInUnits(invoice))
        .map((invoice) => [invoice.paymentHash, invoiceStatus(invoice, this._now())]),
    ];
    // One that began after a refresh had asked for the first page was on none of its pages.
    for (const paymentHash of fresh.keys()) known.absent.delete(paymentHash);
    for (const [paymentHash, engine] of listed) {
      if (fresh.has(paymentHash) || known.absent.has(paymentHash)) continue;
      if (unitsKnown(ledger.get(`payment:${paymentHash}`))) continue;
      if (!named.has(paymentHash) || isBehind(named.get(paymentHash).phase, engine)) missing.set(paymentHash, engine);
    }
    if (!missing.size) return;
    known.search ??= this._searchRows(walletId, read, first.next, missing).finally(() => { known.search = null; });
    await known.search;
  }
  async _searchRows(walletId, read, next, missing) {
    const asked = new Set();
    while (missing.size && typeof next === "string" && !asked.has(next) && asked.size < HISTORY_PAGES) {
      asked.add(next);
      const page = this._rememberRows(walletId, read, await this._asset(`/history?before=${encodeURIComponent(next)}&limit=100`, { walletId }));
      // A try that failed is not the payment that is out or has arrived.
      for (const row of listOf(page, "rows"))
        if (row?.phase !== "failed" || missing.get(row.paymentHash) === "failed") missing.delete(row?.paymentHash);
      next = page?.next;
    }
    for (const paymentHash of missing.keys()) this._rowsKnown(walletId).absent.add(paymentHash);
  }
  /**
   * The module's history as a snapshot shows it, read from `asked` on. Where it
   * says less, it is what this client knows: how the payments sent from here
   * stand, and the rows read before of payments the engine lists.
   */
  _assetHistory(walletId, history, asked, listed) {
    const rows = listOf(history, "rows");
    const newest = newestRows(rows);
    const { rows: known } = this._rowsKnown(walletId);
    const shown = new Map(newest);
    for (const { paymentHash } of listed)
      if (known.has(paymentHash)) shown.set(paymentHash, { ...known.get(paymentHash), old: !newest.has(paymentHash) });
    for (const sent of this._sentFrom(walletId)) {
      const { id, paymentHash } = sent.review;
      const own = rows.find((row) => row?.quoteId === id);
      const said = readPayment(own ?? newest.get(paymentHash), paymentHash);
      if (said) this._hearPayment(sent, said, asked);
      // Of an invoice that was tried again, a failed try is not the last word.
      const last = shown.get(paymentHash);
      const { phase, cost } = sent;
      if (phase && !(phase === "failed" && last && last.quoteId !== id))
        shown.set(paymentHash, { ...(own ?? sentRow(sent)), ...cost, phase, old: !own && (sent.old || phase === "failed") });
    }
    return [...shown.values(), ...rows.filter((row) => !row?.paymentHash)];
  }
  /** What the module says of one switch. An answer about another one is none. */
  async _askSwitch(walletId, id, path = `/switch/status?id=${id}`, options = {}) {
    const answer = await this._asset(path, { ...options, walletId });
    // Nothing is counted from the answer to a start: it can be one of hours ago.
    const row = { conversion: readConversion(options.headers ? { ...answer, since: null } : answer) };
    requires(row.conversion?.id === id, assetMessage("INVALID_RESPONSE"), "INVALID_RESPONSE");
    nameAssets([row], this._knownAssets);
    return row.conversion;
  }
  /**
   * A switch by its ID, remembered if it is the one known here. One whose start
   * got no answer may still begin until its price has run out, and the module
   * starts none after that. From then on one it has never told of counts as
   * never started.
   */
  async _findSwitch(walletId, id) {
    try {
      const conversion = await this._askSwitch(walletId, id);
      return this._knownSwitch(walletId, id) ? this._hearSwitch(walletId, conversion) : conversion;
    } catch (error) {
      const known = this._knownSwitch(walletId, id);
      if (!unknownToModule(error) || !known?.mayStartUntil) throw error;
      if (known.conversion.phase === "uncertain" && this._steady() >= known.mayStartUntil)
        known.conversion = readConversion({ ...known.conversion, phase: "returned", reason: "QUOTE_EXPIRED" });
      return clone(known.conversion);
    }
  }
  _knownSwitch(walletId, id) {
    const known = this._switches.get(walletId);
    return known?.conversion.id === id ? known : undefined;
  }
  /** Whether a switch known here is under way, or may be. One by the ID `but` does not count. */
  async _switchRuns(walletId, but) {
    const last = this._switches.get(walletId)?.conversion;
    if (!last || last.id === but || !isUnderWay(last)) return false;
    return isUnderWay(await this._findSwitch(walletId, last.id).catch(() => last));
  }
  /**
   * What a wallet that can hold assets holds now: an asset, or null for
   * bitcoin. An amount in the wrong unit is worse than none, so it refuses while
   * a switch is under way or may be, and while the wallet cannot say.
   */
  async _unitNow() {
    const epoch = this._epoch;
    const { walletId } = this.connection;
    requireNoSwitch(this._switchStarts.has(walletId));
    const state = this._asset("/state", { walletId }).then(readState, ({ code }) => ({ code }));
    const [{ error, ...read }] = await answersWithin([state], ASSET_WAIT_MS);
    this._assertEpoch(epoch);
    requireNoSwitch((read.conversion && isUnderWay(read.conversion)) || (await this._switchRuns(walletId)) || this._switchStarts.has(walletId));
    this._assertEpoch(epoch);
    const untold = read.unit === undefined ? read.code ?? error.code : read.conversion === undefined ? "INVALID_RESPONSE" : null;
    requires(!untold, assetMessage(untold), untold);
    return fillAsset(read.unit, this._knownAssets.get(read.unit?.assetId));
  }
  /** Remembers what the module says of a switch, and answers it with what was known of it before. */
  _hearSwitch(walletId, said) {
    const known = this._knownSwitch(walletId, said.id);
    const conversion = fillConversion(said, known?.conversion);
    this._switches.set(walletId, { at: known?.at ?? this._now(), conversion: clone(conversion) });
    return conversion;
  }
  /**
   * Brings the switch of a snapshot together: `conversion` while it is under
   * way, and one row, also once it is not. What was read of it just now counts
   * most, by its ID before by the wallet's state. Then comes a history that
   * lists it as ended, then what was last known of it. `before` is the ID of the
   * one that was known when the reads began.
   */
  _addSwitch(walletId, assets, found, before, activity, ledger) {
    const newest = this._switches.get(walletId)?.conversion.id;
    // One that became known since is newer than any other these reads tell of.
    const timely = (told) => (newest === before || told?.id === newest ? told : undefined);
    const stated = timely(assets.conversion);
    if (assets.conversion) assets.conversion = stated ?? null;
    const said = timely(found) || stated;
    const read = said?.id && (said === stated || said.id !== newest) ? this._hearSwitch(walletId, said) : said;
    const last = this._switches.get(walletId)?.conversion;
    const listed = last && activity.find((row) => row.id === `switch:${last.id}`)?.conversion;
    if (!read && listed && !isUnderWay(listed)) this._hearSwitch(walletId, listed);
    // One that has ended says nothing of another, which only the state can name.
    if (read && (isUnderWay(read) || assets.conversion !== undefined)) assets.conversion = isUnderWay(read) ? read : null;
    const known = this._switches.get(walletId);
    if (!known) return;
    const conversion = clone(known.conversion);
    // The state names a switch only once its channel has begun it.
    const unsaid = stated === undefined || ["starting", "uncertain"].includes(conversion.phase);
    if (!read && unsaid && isUnderWay(conversion)) assets.conversion = conversion;
    const id = `switch:${conversion.id}`;
    const index = activity.findIndex((row) => row.id === id);
    const row = switchRow(clone(conversion), (activity[index] ?? ledger.get(id))?.timestamp ?? known.at);
    if (index < 0) activity.push(row);
    else activity[index] = row;
  }
  /**
   * The asset part of a snapshot. A balance that did not read is not known:
   * never 0, and never the bitcoin that lies under the units.
   */
  _assetPart({ value, error }, balance) {
    const read = error ? { code: error.code } : readState(value);
    const told = read.unit !== undefined;
    const known = this._knownAssets;
    if (read.unit) {
      read.unit = fillAsset(read.unit, known.get(read.unit.assetId));
      known.set(read.unit.assetId, read.unit);
    }
    const onChain = read.onChain ? read.onChain.map((part) => nameAsset(part, known)) : null;
    // Its running switch is named as a row's is.
    nameAssets([read], known);
    if (told) this._assetState = read;
    // Without the module's word, the engine's own balance still shows a
    // channel that units lie in.
    const holding = balance.assetChannelSats !== undefined || balance.assetChannelClosingSats !== undefined;
    const unit = this._assetState?.unit ?? (!told && holding ? "unknown" : null);
    const { code, conversion } = read;
    const stopped = { maxUnits: null, reason: code };
    return {
      unit,
      ...(unit || !told ? { assetBalance: read.balance ?? null } : {}),
      ...(unit ? { assetSend: read.send ?? stopped, assetReceive: read.receive ?? stopped } : {}),
      ...(!onChain || onChain.length ? { assetsOnChain: onChain } : {}),
      ...(code ? { assetError: { code, message: assetMessage(code) } } : {}),
      ...(conversion !== undefined ? { conversion } : {}),
    };
  }
  async snapshot() {
    const epoch = this._epoch;
    const walletId = this.connection.walletId;
    const record = this._record();
    const asked = this._steady();
    let engineRead;
    const assetReads = this._askAssets(record, new Promise((resolve) => { engineRead = resolve; }));
    const switchBefore = this._switches.get(walletId)?.conversion.id;
    const [
      ledger,
      rec,
      info,
      balance,
      liquidity,
      channels,
      utxos,
      peers,
      payments,
      invoices,
      transactions,
      submissions,
      savedRequests,
      offline,
      fundingsReceived,
      hostSends,
    ] = await Promise.all([
      this._ledgerFor(walletId),
      record,
      this._get("/info"),
      this._get("/balance"),
      this._get("/liquidity"),
      this._get("/channels"),
      this._get("/utxos"),
      this._get("/peers"),
      this._get("/payments"),
      this._get("/invoices"),
      this._get("/transactions"),
      this._request(this._managerWalletPath("/activity")),
      this._get("/receive/requests").catch(() => null),
      // The device engine says how much an offline receive can take; a
      // host's daemon has no such route, and there the figure stays unknown.
      this._get("/receive/offline").catch(() => null),
      // What says a request was paid by direct funding (wallet-core #38), read
      // only while a saved request carries a direct-funding offer, and on the
      // first refresh, before the saved requests are known, rather than after
      // them. One saved since the last refresh is read for below.
      !this._receiveRegistryRead ||
      this._savedReceiveRequests.some((request) => fundingReceiptHash(request))
        ? this._directFundingReceived()
        : undefined,
      // A host is asked for its channel sends here, so that a slow read does
      // not hold them back. An engine on this device is asked below, once the
      // others have answered, so a snapshot that fails costs it nothing more.
      this.embedded
        ? undefined
        : this._hostConfig().then((config) => {
            this._assertEpoch(epoch);
            return config?.channelSendAvailable === true
              ? this._get("/channel-send/list").catch(() => [])
              : [];
          }),
    ]);
    this._assertEpoch(epoch);
    let fundingReceipts = fundingsReceived;
    if (fundingReceipts === undefined) {
      let saved = [];
      try {
        saved = publicStoredRequests(savedRequests);
      } catch {
        // The registry check below reports a malformed list.
      }
      fundingReceipts = saved.some((request) => fundingReceiptHash(request))
        ? await this._directFundingReceived()
        : new Map();
      this._assertEpoch(epoch);
    }
    for (const value of [
      channels,
      utxos,
      peers,
      payments,
      invoices,
      transactions,
      submissions,
    ])
      requires(
        Array.isArray(value),
        "The wallet returned an incomplete snapshot.",
        "INVALID_RESPONSE",
      );
    for (const key of ["onchain", "lightning"])
      integerField(balance?.[key], `${key} balance`);
    const status = lfbwStatus({
      rec,
      balance,
      liquidity,
      channels,
      utxos,
      peers,
    });
    const policy = await this._primariesPolicy(rec, peers, offline);
    const config = this.embedded ? await this._hostConfig() : null;
    const channelSends = !this.embedded ? hostSends : config?.channelSendAvailable === true
      ? await this._get("/channel-send/list").catch(() => [])
      : [];
    engineRead({ payments, invoices, ledger, savedRequests });
    const [assetState, assetHistory, assetSwitch] =
      rec.assets === true ? await answersWithin(assetReads, ASSET_WAIT_MS) : [];
    this._assertEpoch(epoch);
    learnAssets([...ledger.values()], this._knownAssets);
    const assets = assetState ? this._assetPart(assetState, balance) : null;
    const inBitcoin = bitcoinChannels(channels);
    // Canonical Lightning already includes disconnected/restore-held NORMAL balances;
    // splicingSats is a separate daemon bucket. Only add genuinely funded openings.
    // A dropped funding will not confirm, so its channel is not opening on it.
    const observedTransactions = new Set(
      transactions.filter((tx) => !isDropped(tx)).map((tx) => tx.txid),
    );
    // A disconnected opening is not in the Lightning balance either, so it
    // counts here too where the channel list says it is one.
    const openingSats = inBitcoin
      .filter(
        (c) =>
          currentFundingLocked(c) === false &&
          c.fundingTxid &&
          observedTransactions.has(c.fundingTxid),
      )
      .reduce(
        (sum, c) => sum + integerField(c.localBalanceSats, "opening balance"),
        0,
      );
    const splicingSats = integerField(
      balance.splicingSats ?? 0,
      "funds moving",
    );
    const closingSats = integerField(
      info.pendingCloseBalanceSats ?? 0,
      "recovering balance",
    );
    const erroredSats = integerField(
      info.erroredBalanceSats ?? 0,
      "funds needing attention",
    );
    // Out of the Lightning balance, and neither to be sent nor on its way.
    const heldSats = integerField(balance.conflictedSats ?? 0, "balance on hold");
    const hold = readFundingHold({ channels: inBitcoin, balance, receipts: fundingReceipts });
    if (hold && !status.home) hold.staysOnChain = true;
    const totalSats =
      balance.lightning +
      balance.onchain +
      openingSats +
      splicingSats +
      closingSats +
      erroredSats +
      heldSats;
    const pendingSats =
      balance.onchain + openingSats + splicingSats + closingSats + erroredSats;
    // What the pending figure is made of, so an app can tell money coming
    // back from a closed channel apart from deposits waiting to move into
    // one (wallet-core #17). The on-chain split is clamped so the six parts
    // always sum to pendingSats, even if a UTXO read disagrees with the
    // balance read.
    const unconfirmedSats = Math.min(
      balance.onchain,
      integerField(status.unconfirmed, "unconfirmed balance"),
    );
    const pending = {
      unconfirmedSats,
      confirmedSats: balance.onchain - unconfirmedSats,
      openingSats,
      splicingSats,
      closingSats,
      erroredSats,
    };
    const notes = [];
    if (rec.lfbw.setup !== "ready")
      notes.push("Wallet setup is not finished. Check Settings.");
    const apart = rec.assets === true ? status.unconfirmed + status.confirmedOnchain : 0;
    if (apart > 0) notes.push(onChainNote(apart, !channels.every(isClosed)));
    else if (status.unconfirmed > 0) notes.push(unconfirmedNote(status));
    // Confirmed on-chain funds say what the wallet is doing with them, from its
    // last channelize decision, so a refused or waiting move is never dressed
    // up as progress.
    const moving = apart > 0 ? null : channelizeNote(status, this._now());
    if (moving) notes.push(moving);
    if (openingSats + splicingSats > 0)
      notes.push(
        rec.lfbw.unpairedFunding
          ? `${formatSats(
              openingSats + splicingSats,
            )} sats moving. A payer's transfer locks after three confirmations.`
          : `${formatSats(
              openingSats + splicingSats,
            )} sats moving. Available when the transfer confirms.`,
      );
    // A stranger's coin spent elsewhere before its splice confirmed: the
    // engine and the primary put the channel back on its previous funding.
    // Nothing of the wallet's is lost either way, and the wallet says so
    // rather than letting a vanished pending amount go unexplained.
    const splice = rec.lfbw.lastSplice || null;
    if (hold) notes.push(fundingHoldNote(hold));
    else if (splice?.state === "conflicted")
      notes.push(
        "A payer's funding was spent elsewhere. Your balance is being restored. Nothing of yours is lost.",
      );
    else if (
      splice?.state === "reverted" &&
      this._now() - (splice.at || 0) < REVERT_NOTE_MS
    )
      notes.push(
        "Your balance was restored after a payer's funding was spent elsewhere. Nothing of yours was lost.",
      );
    if (closingSats > 0)
      notes.push(
        `${formatSats(closingSats)} sats recovering. Still in your total.`,
      );
    if (erroredSats > 0)
      notes.push(
        `${formatSats(erroredSats)} sats need recovery attention before they can be spent.`,
      );
    // A trusted (zero-conf) channel reports NORMAL from the moment it opens, so
    // no channel state ever marks its balance as arriving. The wallet showed
    // such funds as ordinary spendable balance, with nothing to say the channel
    // itself was still only a mempool promise.
    const unconfirmedFunding = status.channels
      .filter((c) => c.fundingConfirmed === false && !onHold(c))
      .reduce((sum, c) => sum + (c.localBalanceSats || 0), 0);
    if (unconfirmedFunding > 0)
      notes.push(
        `${formatSats(
          unconfirmedFunding,
        )} sats are in a transfer that has not confirmed yet. You can send now. Bitcoin address payments complete after confirmation.`,
      );
    if (inBitcoin.some((c) => c.restoreRecencyUnproven || c.fundingUnaccounted))
      notes.push(
        "Some funds are held while the wallet verifies its latest state. Still in your total.",
      );
    if (status.previousChannels.length > 0)
      notes.push(
        Array.isArray(rec.lfbw.retainedPeers)
          ? "Funds at a node that is no longer one of your primaries remain in your total."
          : "Funds with your previous primary remain in your total.",
      );
    if (assets?.unit && !assets.assetBalance)
      notes.push(`Your asset balance is not known right now. ${assets.assetError.message}`);
    else if (assets?.unit?.decimals === null)
      notes.push(WHOLE_UNITS_NOTE);
    if (assets?.assetsOnChain)
      notes.push(assets.assetSend?.reason === "CHANNEL_CLOSING"
        ? "Your channel is closing. What is back on chain already can still be counted in your balance."
        : "Some of your assets are on chain, outside your channel. They are not in your balance.");
    else if (assets?.assetsOnChain === null && !assets.assetError)
      notes.push("What you have of assets on chain is not known right now.");
    if (assets && this._assetState?.othersClosing)
      notes.push("Another channel that held assets is closing. What comes back from it is not in your balance.");
    for (const saved of [...ledger.values()].filter(row => row.drain && row.status === "uncertain")) {
      try {
        const progress = drainRecord(await this._request(`/wallets/${encodeURIComponent(walletId)}/api/drain?requestId=${encodeURIComponent(saved.drain.requestId)}`));
        this._assertEpoch(epoch);
        requires(sameDrainTerms(progress, saved.drain),
          "The wallet returned another drain.", "INVALID_RESPONSE");
        await this._rememberDrain(walletId, progress);
      } catch { /* Retain the uncertain row until the host supplies its outcome. */ }
    }
    this._assertEpoch(epoch);
    const journal = submissions.map((row) => ({
      id: text(row.id),
      kind: "sent",
      title: text(row.title) || "Bitcoin sent",
      description: text(row.description),
      amountSats: integerField(row.amountSats, "submitted payment amount"),
      feeSats: integerField(row.feeSats, "submitted payment fee"),
      feeKnown: row.feeKnown !== false,
      feeEstimated: row.feeEstimated !== false,
      status: activityStatus(row.status),
      timestamp: asTime(row.timestamp),
      reference: text(row.reference),
      ...(row.txid ? { txid: text(row.txid) } : {}),
      ...(row.address ? { address: text(row.address) } : {}),
      ...(row.drain ? { drain: drainRecord(row.drain) } : {}),
    }));
    requires(
      journal.every((row) => row.id && row.reference),
      "The wallet returned incomplete payment tracking. Refresh before continuing.",
      "INVALID_RESPONSE",
    );
    const journalTxids = new Set(
      [...journal.flatMap((row) => [row.txid, ...(row.drain?.txids ?? [])]),
        ...[...ledger.values()].flatMap((row) => row.drain?.txids ?? [])].filter(Boolean),
    );
    let activity = [
      ...mergeActivity(
        {
          payments,
          invoices,
          transactions,
          channels,
          sentTxids: [
            ...journalTxids,
            ...this._localActivity
              .filter((row) => row.walletId === this.connection.walletId)
              .map((row) => row.txid)
              .filter(Boolean),
          ],
          assetHistory: assets ? this._assetHistory(walletId, assetHistory.value, asked, [...payments, ...invoices]) : [],
        },
        this._now(),
      ).filter((row) => !row.txid || !journalTxids.has(row.txid)),
      ...journal,
    ];
    // A composite channel send is one sent payment; the transaction it made
    // also funds the participating channels, which the merge above would
    // otherwise read as an internal transfer.
    const composites = channelSendRows(
      channelSends,
      this._now(),
      new Set(transactions.filter(isDropped).map((tx) => tx.txid)),
    );
    if (composites.length > 0) {
      const compositeTxids = new Set(composites.map((row) => row.txid).filter(Boolean));
      activity = [
        ...activity.filter((row) => !row.txid || !compositeTxids.has(row.txid) || journal.some((entry) => entry.id === row.id)),
        ...composites,
      ];
      // A failed record, dropped or aborted, is the last word on the
      // submission this client made under it. Kept, the submission reads as
      // pending again once the engine stops listing the record.
      const failed = new Set(composites.filter((row) => row.status === "failed").map((row) => row.channelSend.id));
      if (failed.size > 0)
        this._localActivity = this._localActivity.filter(
          (row) => row.walletId !== walletId || !failed.has(row.channelSend?.id),
        );
    }
    if (assets) this._addSwitch(walletId, assets, assetSwitch.value, switchBefore, activity, ledger);
    // A switch takes the place of its transaction, also when only the ledger
    // still knows of it.
    const switchTxids = new Set(
      [...ledger.values(), ...activity].flatMap((row) => row.conversion?.txid ?? []),
    );
    activity = activity.filter((row) => row.conversion || !switchTxids.has(row.txid));
    // What the wallet already knew joins the read before the saved requests
    // are reconciled, so a remembered receipt marks its request paid and a
    // remembered coin is folded into its request like a freshly read one.
    const restored = restoreActivity(ledger, activity);
    restored.rows = restored.rows.filter((row) => row.drain || !row.txid || !journalTxids.has(row.txid) || journal.some((entry) => entry.id === row.id));
    learnAssets(restored.rows, this._knownAssets);
    nameAssets(restored.rows, this._knownAssets);
    const cancelled = cancelledDeposits({ channels: inBitcoin, receipts: fundingReceipts, rows: ledger.values() });
    for (const row of restored.rows) settleDeposit(row, cancelled);
    activity = await this._reconcileReceiveActivity({
      activity: restored.rows,
      savedRequests,
      payments,
      invoices,
      fundings: { receipts: fundingReceipts, channels, cancelled },
      notes,
    });
    this._assertEpoch(epoch);
    // A remembered row the read now reports under another id (a journal row
    // for its transaction, a request for its coin) is shown once: the read's
    // row stands, the remembered one yields.
    activity = activity.filter(
      (row) =>
        !restored.kept.has(row) ||
        !activity.some(
          (other) =>
            !restored.kept.has(other) &&
            ((row.txid && other.txid === row.txid) ||
              (row.paymentHash && other.paymentHash === row.paymentHash) ||
              isSameDeposit(row, other)),
        ),
    );
    if (assets) {
      const { missing, absent } = this._rowsKnown(walletId);
      // While an asset is held nothing is asked for in bitcoin. A request that was made since the
      // history was read is not in it, and its time is in whole seconds.
      const readUpTo = listOf(assetHistory.value, "rows")[0]?.at ?? 0;
      const untold = ({ paymentHash, timestamp }) =>
        (assets.unit && timestamp > readUpTo - 1000) || (missing.has(paymentHash) && !absent.has(paymentHash));
      for (const row of activity) {
        // Only the module's history can say which unit a request is in.
        if (row.kind === "request" && row.receiveRequest?.legacy && !row.asset && untold(row)) row.asset = readAssetPart();
        if (row.asset && row.receiveRequest) row.receiveRequest = requestInUnits(row);
      }
    }
    const knownReferences = new Set(activity.map((row) => row.reference));
    const knownIds = new Set(activity.map((row) => row.id));
    const local = this._localActivity
      .filter(
        (row) =>
          row.walletId === this.connection.walletId &&
          !knownReferences.has(row.reference) &&
          !knownIds.has(row.id),
      )
      .map(({ walletId, ...row }) => row);
    for (const payment of payments)
      if (payment.status === "FAILED")
        this._paymentLocks.delete(
          `${this.connection.walletId}:${payment.paymentHash}`,
        );
    const wallet = publicWallet(rec);
    if (hold) delete wallet.lfbw?.lastSplice;
    const candidates = inBitcoin.filter(channel => channel.forceCloseAvailable === true);
    const forceCloseChannelId = candidates.length === 1 ? candidates[0].channelId : undefined;
    const reservations = channels.flatMap((channel) => {
      const reservation = publicReservation(channel.ffor);
      return reservation ? [{ channelId: text(channel.channelId), ...reservation }] : [];
    });
    const reportedReservations = reservations.length > 0;
    const offlineAvailability = publicOfflineAvailability({
      offlineReceiveAvailable: offline?.available !== undefined ? offline.available : wallet.lfbw?.offlineReceiveAvailable,
      offlineReceiveReason: offline?.reason !== undefined ? offline.reason : wallet.lfbw?.offlineReceiveReason,
    });
    let rows = [...activity, ...local].sort(
      (a, b) => b.timestamp - a.timestamp,
    );
    await this._commitLedger(walletId, rows);
    // Reads may overlap while receipt reconciliation or storage is pending.
    // What this call returns must retain the exact facts learned meanwhile.
    for (let index = 0; index < rows.length; index++)
      rows[index] = keepKnown(rows[index], ledger.get(rows[index].id));
    const idsAfterSave = new Set(rows.map(row => row.id));
    for (const saved of ledger.values())
      if (saved.drain && !idsAfterSave.has(saved.id)) rows.push(clone(saved));
    const finalDrainTxids = new Set([...ledger.values()].flatMap(row => row.drain?.txids ?? []));
    rows = rows.filter(row => row.drain || !row.txid || !finalDrainTxids.has(row.txid))
      .sort((a, b) => b.timestamp - a.timestamp);
    this._assertEpoch(epoch);
    return {
      wallet,
      balance: {
        totalSats: integerField(totalSats, "total balance"),
        availableSats: integerField(status.canSend, "available balance"),
        pendingSats: integerField(pendingSats, "pending balance"),
        pending,
        ...(heldSats > 0 ? { heldSats } : {}),
        receivableSats: integerField(status.canReceive, "receivable balance"),
        ...(reportedReservations ? {
          reservedInboundSats: reservations.reduce((sum, r) => sum + r.reservedInboundSats, 0),
          unresolvedOfflineSlots: reservations.reduce((sum, r) => sum + r.unresolvedSlots, 0),
        } : {}),
        ...(Number.isSafeInteger(offline?.maxSats) && offline.maxSats >= 0
          ? { offlineReceivableSats: offline.maxSats }
          : {}),
      },
      activity: rows,
      ...(hold ? { fundingHold: hold } : {}),
      ...(typeof forceCloseChannelId === "string" && /^[a-f0-9]{64}$/.test(forceCloseChannelId)
        ? { forceCloseChannelId } : {}),
      ...(reportedReservations ? { offlineReservations: reservations } : {}),
      primary: {
        uri: text(rec.lfbw.primaryUri),
        fallbackUri: rec.lfbw.primaryFallbackUri || null,
        connected: status.primaryConnected,
        setup: rec.lfbw.setup || "pending",
        ...offlineAvailability,
        ...(wallet.lfbw?.setupError
          ? { setupError: wallet.lfbw.setupError }
          : {}),
      },
      ...(policy
        ? {
            primaries: policy.primaries,
            primariesThresholdSat: policy.thresholdSat,
            primariesReceiveTarget: policy.receiveTarget,
          }
        : {}),
      ...assets,
      notes,
      updatedAt: this._now(),
      demo: false,
    };
  }
  /**
   * Why a payment is out of reach right now, when the wallet holds enough in
   * total but not enough that is spendable yet.
   *
   * A lightning-first wallet routinely holds funds that are arriving: an
   * unconfirmed deposit, a confirmed one below the channelize floor, a channel
   * still opening, a splice still locking. "Not enough funds" is wrong in that
   * situation and sends the user looking for money they already have. This says
   * what is arriving and roughly when, which is the difference between a dead
   * end and a wait.
   *
   * The extra reads happen only on the refusal path, so an ordinary send is not
   * slowed down preparing an explanation it will not need.
   */
  async _arrivingFunds(amountSats, rec, canSendOverride) {
    try {
      const [balance, liquidity, channels, utxos, peers] = await Promise.all([
        this._get("/balance"),
        this._get("/liquidity"),
        this._get("/channels"),
        this._get("/utxos"),
        this._get("/peers"),
      ]);
      const status = lfbwStatus({
        rec,
        balance,
        liquidity,
        channels,
        utxos,
        peers,
      });
      // A send to a Bitcoin address is bounded by what the splice can take out,
      // which is lower than the Lightning sendable. Measuring the shortfall
      // against the wrong limit would understate it.
      return arrivingFundsNote(
        amountSats,
        canSendOverride == null
          ? status
          : { ...status, canSend: Math.min(status.canSend, canSendOverride) },
      );
    } catch {
      // An explanation is a courtesy. Failing to build one must never change
      // the refusal itself.
      return null;
    }
  }
  /** The hold, where a refusal or a review has to name it. Null for none, or when it cannot be read. */
  async _fundingHold(known) {
    try {
      const channels = bitcoinChannels(known ?? await this._get("/channels"));
      if (!channels.some(onHold)) return null;
      const [balance, receipts] = await Promise.all([this._get("/balance"), this._directFundingReceived()]);
      return readFundingHold({ channels, balance, receipts });
    } catch {
      return null;
    }
  }
  /**
   * Refuses a payment that would go out if the money on hold were free, with
   * that as the reason. Where nothing can be sent it is the reason for any
   * amount: money on chain does not move in while the channel is on hold.
   */
  async _refuseOnHold(neededSats, sendableSats, { channels, feesIncluded } = {}) {
    const hold = await this._fundingHold(channels);
    if (hold && (!(sendableSats > 0) || (hold.sats > 0 && neededSats <= sendableSats + hold.sats)))
      throw new WalletError(heldSendMessage(hold, sendableSats, { feesIncluded }), "FUNDS_HELD");
  }
  async quoteMax({ request, feeRate } = {}) {
    const review = await this._prepareSend({ request, max: true, feeRate }, false);
    return { amountSats: review.amountSats, keptSats: review.keptSats, keptReason: review.keptReason };
  }
  async prepareSend(input = {}) {
    return this._prepareSend(input, true);
  }
  async prepareDrain({ address, forceCloseChannelId } = {}) {
    const epoch = this._epoch;
    const [rec, config] = await Promise.all([this._record(), this.getConfig()]);
    this._assertEpoch(epoch);
    if (rec.assets === true) throw noDrain(await this._unitNow());
    requires(config.drainAvailable === true, "This wallet version does not support emptying to an address.", "DRAIN_UNAVAILABLE");
    const parsed = parsePayment(address, { network: rec.network, now: this._now() });
    requires(parsed.kind === "onchain", parsed.message || "Enter a Bitcoin address.", parsed.code || "INVALID_REQUEST");
    requires(parsed.amountSats == null, "Use an address without a requested amount to empty this wallet.", "FIXED_AMOUNT");
    const requestId = uid();
    requires(forceCloseChannelId === undefined ||
      (typeof forceCloseChannelId === "string" && /^[a-f0-9]{64}$/.test(forceCloseChannelId)),
      "Select a channel to force close.", "INVALID_PARAMS");
    const mode = forceCloseChannelId === undefined ? {} : { forceCloseChannelId };
    const progress = drainRecord(await this._post("/drain/quote", { requestId, address: parsed.address, ...mode }, true).catch(async (error) => {
      const hold = ["DRAIN_BUSY", "DRAIN_UNAVAILABLE"].includes(error?.code) ? await this._fundingHold() : null;
      throw hold ? new WalletError(heldDrainMessage(hold), "FUNDS_HELD") : error;
    }));
    this._assertEpoch(epoch);
    requires(progress.forceClose?.channelId === forceCloseChannelId &&
      progress.requestId === requestId && progress.phase === "review" && progress.address === parsed.address && progress.expiresAt > this._now(),
      "Review the wallet drain again.", "QUOTE_EXPIRED");
    const review = { id: progress.requestId, destination: progress.address,
      description: "Empty wallet to an address", amountSats: progress.amountSats,
      feeSats: progress.feeSats, feeLabel: "Estimated network fees", totalSats: progress.debitSats,
      route: "bitcoin", method: "drain", drain: progress, expiresAt: progress.expiresAt,
      warnings: [progress.forceClose ? "Force closing is irreversible. Keep this wallet until the delayed payment confirms." :
        "Your home channel closes cooperatively. Your primary must stay connected.",
        "The final closing fee may change. Coins received after this review stay in your wallet.",
        "The next receive can open a new channel."] };
    this._sendReviews.set(review.id, { review: clone(review), walletId: this.connection.walletId,
      path: "/drain/send", body: { requestId: review.id, ...mode } });
    return review;
  }
  async getDrain(requestId) {
    requires(typeof requestId === "string" && /^[a-zA-Z0-9_-]{8,128}$/.test(requestId), "Select a valid wallet drain.", "INVALID_PARAMS");
    const epoch = this._epoch;
    const progress = drainRecord(await this._get(`/drain?requestId=${encodeURIComponent(requestId)}`));
    this._assertEpoch(epoch);
    requires(progress.requestId === requestId, "The wallet returned another drain.", "INVALID_RESPONSE");
    await this._rememberDrain(this.connection.walletId, progress);
    this._assertEpoch(epoch);
    return progress;
  }
  async cancelDrain(requestId) {
    requires(typeof requestId === "string" && /^[a-zA-Z0-9_-]{8,128}$/.test(requestId), "Select a valid wallet drain.", "INVALID_PARAMS");
    const epoch = this._epoch;
    const progress = drainRecord(await this._post("/drain/cancel", { requestId }));
    this._assertEpoch(epoch);
    requires(progress.requestId === requestId && progress.phase === "cancelled", "The wallet has not confirmed cancellation.", "RESULT_UNCERTAIN");
    this._sendReviews.delete(requestId);
    await this._rememberDrain(this.connection.walletId, progress);
    this._assertEpoch(epoch);
    return progress;
  }
  async _rememberDrain(walletId, progress) {
    const ledger = await this._ledgerFor(walletId);
    const id = `drain:${progress.requestId}`;
    const previous = ledger.get(id);
    if (previous?.drain) requires(sameDrainTerms(progress, previous.drain),
      "The wallet returned different drain terms.", "INVALID_RESPONSE");
    const update = (row) => ({ ...row, drain: progress, status: drainStatus(progress.phase),
      amountSats: progress.amountSats, feeSats: progress.feeSats,
      feeEstimated: progress.feeEstimated, txid: progress.txids[0],
      title: progress.phase === "completed" ? "Wallet emptied" : progress.phase === "cancelled" ? "Wallet drain cancelled" : "Emptying wallet" });
    this._localActivity = this._localActivity.map(row => row.walletId === walletId && row.id === id ? update(row) : row);
    if (previous) await this._commitLedger(walletId, [update(previous)]);
  }
  async _sendDrain(review, held) {
    let progress, problem;
    const base = `/wallets/${encodeURIComponent(held.walletId)}/api`;
    const validate = (value) => {
      const next = drainRecord(value);
      requires(sameDrainTerms(next, review.drain),
        "The wallet did not confirm this drain. Check Activity.", "INVALID_RESPONSE");
      return next;
    };
    try { progress = validate(await this._request(base + held.path, "POST", held.body)); }
    catch (error) {
      problem = error;
      try { progress = validate(await this._request(`${base}/drain?requestId=${encodeURIComponent(review.id)}`)); }
      catch { /* The saved identity is checked again after reconnect. */ }
    }
    const status = progress ? drainStatus(progress.phase) : "uncertain";
    return { id: review.id, status, amountSats: progress?.amountSats ?? review.amountSats,
      feeSats: progress?.feeSats ?? review.feeSats, feeKnown: true,
      feeEstimated: progress?.feeEstimated ?? true,
      drain: progress ?? clone(review.drain),
      ...(progress?.txids[0] ? { txid: progress.txids[0] } : {}),
      message: status === "completed" ? "Wallet emptied. Your next receive can open a new channel." :
        status === "failed" ? problem?.message || "The wallet drain was cancelled." :
        "The wallet drain is pending. Follow its progress in Activity before sending again." };
  }
  /**
   * Refuses while the engine's outgoing Lightning payment for this hash is
   * settled or pending. No record, or a failed one, passes here and is
   * returned, and the engine has the last word when the payment is submitted:
   * only it knows whether a failed payment still has an HTLC out. A read that
   * fails for any other reason refuses too: the answer is not known.
   */
  async _checkLightningPaymentHash(paymentHash, code = "ALREADY_SUBMITTED") {
    const prior = await this._priorPayment(paymentHash);
    requireUnpaid(prior, code);
    return prior;
  }
  /** The engine's own record of a payment by its hash, in either unit, or null. */
  _priorPayment(paymentHash) {
    return this._get(`/payment?paymentHash=${encodeURIComponent(paymentHash)}`).catch((error) => {
      if (error?.code !== "NOT_FOUND") throw error;
      return null;
    });
  }
  async _prepareSend({ request, amountSats, amountUnits, max = false, feeRate } = {}, holdReview) {
    const epoch = this._epoch;
    const rec = await this._record();
    const assets = rec.assets === true;
    // Another wallet may have been chosen meanwhile, and is not reviewed in place of this one.
    if (assets) this._assertEpoch(epoch);
    const parsed = parsePayment(request, {
      network: rec.network,
      now: this._now(),
    });
    if (assets) requireInvoice(parsed);
    requires(
      parsed.kind !== "invalid" && parsed.kind !== "empty",
      parsed.message || "Paste a payment request or Bitcoin address.",
      parsed.code || "INVALID_REQUEST",
    );
    let target =
      parsed.kind === "onchain" && parsed.lightning ? parsed.lightning : parsed;
    requires(
      target.kind !== "bolt12",
      "This version needs a Lightning invoice or Bitcoin address so it can show a fee before payment. Ask the recipient for a one-time invoice.",
      "OFFER_NOT_QUOTABLE",
    );
    const typed = amountOptional(amountSats);
    const units = unitsOptional(amountUnits);
    requires(units === null || assets, assetMessage("ASSETS_UNAVAILABLE"), "ASSETS_UNAVAILABLE");
    let amount = parsed.amountSats ?? target.amountSats ?? typed;
    requires(!max || (parsed.amountSats == null && target.amountSats == null),
      "This payment request fixes its amount. Send that amount instead.", "MAX_FIXED_AMOUNT");
    requires(!max || typed == null,
      "Choose either an amount or send max.", "AMOUNT_CONFLICT");
    // Checked whatever the route: a rate outside what a splice can take is
    // the caller's mistake, not the engine's answer. Only a payment to a
    // Bitcoin address is priced by it; the other routes price themselves.
    const chosen = feeRateOptional(feeRate);
    if (assets) {
      const unit = await this._unitNow();
      if (unit) return this._reviewUnits({ epoch, unit, parsed, target, typed, units, max });
      requires(units === null, IN_BITCOIN, "INVALID_AMOUNT");
    }
    // A request from another Beignet wallet may carry a direct-funding
    // envelope: one of this wallet's confirmed coins becomes the recipient's
    // channel funding directly, in one transaction. It takes a whole confirmed
    // coin covering the amount and the fee ceiling; a lightning-first wallet
    // holds one only while confirmed funds sit outside its channel.
    const fundingCoin =
      !assets &&
      parsed.kind === "onchain" &&
      parsed.funding &&
      amount != null &&
      !this._fundingDeclined.has(parsed.funding.envelope) &&
      parsed.funding.expiresAt > this._now()
        ? coveringUtxo(await this._get("/utxos").catch(() => []), amount)
        : null;
    // Lightning first: the invoice carries the payment when this wallet can
    // send that much over Lightning. When it cannot, and a coin can fund the
    // recipient's channel directly, that is the payment; a wallet with no
    // channel yet has no Lightning to try.
    if (target.kind === "bolt11" && fundingCoin) {
      const liquidity = await this._get("/liquidity").catch(() => null);
      const sendable = Number(liquidity?.sendableSats) || 0;
      if (!(sendable >= amount)) target = parsed;
    }
    if (typed != null && amount != null && typed !== amount)
      throw new WalletError(
        "The entered amount differs from the payment request.",
        "AMOUNT_CONFLICT",
      );
    const warnings = (parsed.warnings || []).map((w) => w.message);
    let destination;
    let description = parsed.message || parsed.label || "";
    let feeSats;
    let estimatedFeeSats;
    let path;
    let body;
    let route;
    let paymentHash;
    let maxDetails;
    let rated;
    let channelSend;
    let expiresAt = this._now() + 60000;
    // A payment of everything leaves out what is on hold, and says so.
    const warnHeldBack = async (channels) => {
      const hold = await this._fundingHold(channels);
      if (hold?.sats > 0) warnings.push(heldBackMessage(hold));
    };
    if (target.kind === "bolt11") {
      const decoded = await this._post(
        "/invoice/decode",
        { bolt11: target.invoice },
        true,
      );
      // The engine leaves a part of a sat out of the amount it reads, and pays
      // it. The invoice's text says that there is one: this amount rounds up.
      const readAmount = target.amountMsat
        ? integerField(decoded.amountSats, "invoice amount") + 1
        : decoded.amountSats;
      const decodedAmount =
        readAmount == null || readAmount === 0
          ? null
          : positiveSats(readAmount);
      if (decodedAmount != null && amount != null && decodedAmount !== amount)
        throw new WalletError(
          "The invoice amount and request disagree.",
          "AMOUNT_CONFLICT",
        );
      requires(!max || decodedAmount == null,
        "This payment request fixes its amount. Send that amount instead.", "MAX_FIXED_AMOUNT");
      if (!max) amount = positiveSats(decodedAmount ?? amount);
      const invoiceExpiry =
        (Number(decoded.timestamp) + Number(decoded.expiry ?? 3600)) * 1000;
      requires(
        Number.isFinite(invoiceExpiry) && invoiceExpiry > this._now(),
        "This payment request has expired. Ask for a new one.",
        "INVOICE_EXPIRED",
      );
      expiresAt = Math.min(expiresAt, invoiceExpiry);
      paymentHash = text(decoded.paymentHash);
      requires(
        paymentHash,
        "The wallet could not verify this invoice.",
        "INVALID_RESPONSE",
      );
      this._requireUnsent(`${this.connection.walletId}:${paymentHash}`);
      // What the channel can send, read before asking for a route: with no
      // room the router finds none, and the estimate's refusal used to hide
      // the reason. A channel whose primary is away sends nothing, and that is
      // not a low balance, so it is said first.
      // A host has other clients, and one may have paid this invoice. A wallet
      // with assets may have paid it in units, before it switched.
      const asksFirst = !this.embedded || assets;
      const [liquidity, peers, paidBefore] = await Promise.all([
        this._get("/liquidity"),
        this._get("/peers"),
        asksFirst ? this._checkLightningPaymentHash(paymentHash) : undefined,
      ]);
      const sendable = integerField(liquidity.maxSendableSats ?? liquidity.sendableSats, "available balance");
      const refuseShortfall = async (needed) => {
        await this._refuseOnHold(needed, sendable, { feesIncluded: true });
        const keys = primaryKeys(rec.lfbw);
        requires(
          keys.length === 0 ||
            (Array.isArray(peers) && peers.some((p) => keys.includes(p.pubkey) && peerConnected(p))),
          keys.length > 1
            ? "None of your primary nodes is connected, so this wallet cannot send over Lightning right now. It retries by itself, so try again in a minute."
            : "Your primary node needs to reconnect before this wallet can send over Lightning. It retries by itself, so try again in a minute.",
          "PRIMARY_DOWN",
        );
        // Nothing that arrives on chain enters the channel of a wallet with assets.
        const arriving = assets ? null : await this._arrivingFunds(needed, rec);
        requires(
          false,
          arriving ||
            `You can send up to ${formatSats(sendable)} sats over Lightning right now, which is not enough for this payment and its fee.`,
          "INSUFFICIENT_FUNDS",
        );
      };
      if (max) {
        if (!(sendable > 0)) await this._refuseOnHold(0, 0);
        requirePrimary(rec, peers);
        requires(sendable > 0, "There is no available balance to send.", "INSUFFICIENT_FUNDS");
        const prior = asksFirst ? paidBefore : await this._checkLightningPaymentHash(paymentHash);
        const priorBudget = payAllRecord(prior?.payAll);
        // Match the daemon's default cap: 1%, with a 50 sat floor. Leave at
        // least one displayed sat for the recipient when the balance is small.
        const proportional = (BigInt(sendable) + 99n) / 100n;
        const defaultCap = proportional > 50n ? proportional : 50n;
        const cap = priorBudget ? BigInt(priorBudget.maxFeeMsat)
          : (defaultCap < BigInt(sendable) ? defaultCap : BigInt(sendable - 1)) * 1000n;
        const [quote, channels] = await Promise.all([
          this._post("/invoice/pay-all/quote", { bolt11: target.invoice, maxFeeMsat: cap.toString() }, true),
          this._get("/channels"),
        ]);
        const debit = msatField(quote.debitMsat, "debit budget");
        const minimum = msatField(quote.minRecipientMsat, "recipient minimum");
        const maximumFee = msatField(quote.maxFeeMsat, "fee cap");
        const remainder = msatField(quote.remainderMsat, "pay-all remainder");
        requires(maximumFee === cap && debit > cap && minimum === debit - cap &&
          (!priorBudget || debit.toString() === priorBudget.debitMsat),
          "The wallet returned inconsistent pay-all bounds.", "INVALID_RESPONSE");
        requires(quote.routeFound === true && remainder === 0n,
          remainder ? `An exact send is unavailable. ${remainder} msat would remain.` : "No route can send this full budget. Try a smaller payment.",
          remainder ? "PAY_ALL_REMAINDER" : "NO_ROUTE");
        amount = msatFloor(minimum);
        feeSats = msatCeil(cap);
        maxDetails = {
          max: true,
          ...keptBalance(channels, msatFloor(debit)),
          minRecipientSats: amount, maxFeeSats: feeSats,
          debitSats: msatCeil(debit), debitMsat: debit.toString(), maxFeeMsat: cap.toString(),
        };
        await warnHeldBack(channels);
        path = "/invoice/pay-all";
        body = { bolt11: target.invoice, debitMsat: debit.toString(), maxFeeMsat: cap.toString() };
      } else {
        if (amount > sendable) await refuseShortfall(amount);
        const estimate = await this._post(
          "/payment/estimate",
          {
            bolt11: target.invoice,
            ...(decodedAmount == null ? { amountSats: amount } : {}),
          },
          true,
        );
        estimatedFeeSats = integerField(estimate.estimatedFeeSats, "payment fee");
        // The review shows, and the payment is held to, a maximum: the
        // estimate plus headroom for rounding and a retry.
        feeSats = estimatedFeeSats + LIGHTNING_FEE_HEADROOM_SATS;
        if (!(amount + feeSats <= sendable))
          await refuseShortfall(amount + feeSats);
        if (estimate.warning) warnings.push(estimate.warning);
        path = "/invoice/pay-safe";
        body = {
          bolt11: target.invoice,
          ...(decodedAmount == null ? { amountSats: amount } : {}),
          maxFeeSats: feeSats,
        };
      }
      destination = target.invoice;
      description = text(decoded.description) || description;
      route = "lightning";
    } else {
      if (!max) amount = positiveSats(amount);
      destination = target.address;
      route = "bitcoin";
      const [channels, fees] = await Promise.all([
        this._get("/channels"),
        this._get("/fees/estimates"),
      ]);
      if (fundingCoin) {
        // A unified request's invoice may be on its way over Lightning, from
        // this client or an earlier one, and then both would settle. The
        // engine refuses the funding when it is submitted. This refuses
        // sooner, before the review is shown.
        if (parsed.lightning?.kind === "bolt11") {
          const decoded = await this._post("/invoice/decode", { bolt11: parsed.lightning.invoice }, true);
          paymentHash = text(decoded.paymentHash);
          requires(paymentHash, "The wallet could not verify this invoice.", "INVALID_RESPONSE");
          requires(
            !this._paymentLocks.has(`${this.connection.walletId}:${paymentHash}`),
            "This payment was already submitted. Check Activity before sending again.",
            "ALREADY_SUBMITTED",
          );
          await this._checkLightningPaymentHash(paymentHash);
        }
        feeSats = DIRECT_FUNDING_FEE_HEADROOM_SATS;
        expiresAt = Math.min(expiresAt, parsed.funding.expiresAt);
        path = "/direct-funding/send";
        body = {
          request: parsed.funding.envelope,
          amountSats: amount,
          feeHeadroomSats: feeSats,
          address: destination,
          // The engine checks the invoice again as it admits the spend, so
          // nothing can start between that check and the funding.
          ...(paymentHash ? { paymentHash } : {}),
        };
        warnings.push(
          "Paid as direct funding. Your coin becomes the recipient's channel funding in one transaction.",
        );
        this._assertEpoch(epoch);
        const review = {
          id: uid(),
          destination,
          description,
          amountSats: amount,
          feeSats,
          feeLabel: "Maximum network fee",
          totalSats: amount + feeSats,
          route,
          method: "direct-funding",
          expiresAt,
          warnings,
        };
        if (holdReview) this._sendReviews.set(review.id, {
          review: clone(review),
          walletId: this.connection.walletId,
          path,
          body,
          envelope: parsed.funding.envelope,
          paymentHash,
        });
        return review;
      }
      if (parsed.funding && !this._fundingDeclined.has(parsed.funding.envelope))
        warnings.push(
          "This request accepts direct funding, which needs a confirmed coin outside your channel. Paying the address instead.",
        );
      // The channel a payment leaves from: the usable one with the primary, or
      // with ranked primaries the usable one holding the most, else one at a
      // peer that is no longer ranked.
      const keys = primaryKeys(rec.lfbw);
      const home =
        homeChannel(channels, keys) ??
        (Array.isArray(rec.lfbw.primaries) ? homeChannel(channels, retainedKeys(rec.lfbw)) : null);
      if (!home) await this._refuseOnHold(amount ?? 0, 0, { channels });
      requires(
        home,
        "Your wallet is still getting ready to send to a Bitcoin address. Wait for its funds to become available.",
        "NO_CHANNEL",
      );
      // A usable zero-conf home channel can splice its unconfirmed funding.
      // The engine retains and retries the signed transaction across restart;
      // Activity verifies its payout on chain before reporting completion.
      if (home.fundingConfirmed === false) {
        // Older managed engines discarded an adopted zero-conf splice before
        // chain confirmation. Only unlock the live-qualified engine range.
        const version = /^(\d+)\.(\d+)\.(\d+)(?:-portable)?$/.exec(
          text((await this.getConfig()).engineVersion),
        );
        const parts = version?.slice(1).map(Number);
        requires(parts?.every(Number.isSafeInteger) &&
          (parts[0] > 0 || parts[1] >= 27),
          "Update your wallet engine to send before channel funding confirms, or wait for its first confirmation. Lightning sends work now.",
          "FUNDING_UNCONFIRMED");
      }
      // Priced at the rate the payer chose, else the engine's normal.
      const rates = feeRatesOf(fees);
      const rate = chosen ?? rates.normal;
      const feeratePerkw = perkw(rate);
      rated = { feeRate: rate, feeRates: rates };
      const quote = await this._post(
        "/channel/splice-quote",
        { channelId: home.channelId, direction: "out", feeratePerkw, address: destination },
        true,
      );
      feeSats = integerField(quote.feeSats, "transaction fee");
      if (max) {
        requirePrimary(rec, await this._get("/peers"));
        amount = positiveSats(quote.maxAmountSats);
        maxDetails = { max: true, ...keptBalance([home], amount + feeSats) };
        await warnHeldBack(channels);
      }
      let plan = null;
      if (!(amount <= integerField(quote.maxAmountSats, "send limit"))) {
        // No single channel covers it. An engine that pays an address out of
        // several channels in one transaction is asked for that plan
        // (coreyphillips/beignet#1922); otherwise the refusal stands as before.
        plan = max ? null : await this._channelSendPlan({ destination, amount, feeratePerkw, channels });
        if (!plan) {
          await this._refuseOnHold(amount, quote.maxAmountSats, { channels });
          const arriving = await this._arrivingFunds(
            amount,
            rec,
            quote.maxAmountSats,
          );
          requires(
            false,
            arriving ||
              "The available balance is too low for this payment and its fee.",
            "INSUFFICIENT_FUNDS",
          );
        }
      }
      if (plan && plan.kind === "composite") {
        feeSats = plan.feeSats;
        expiresAt = Math.min(expiresAt, plan.expiresAt);
        path = plan.path;
        body = plan.body;
        channelSend = { kind: "composite", channels: plan.channels };
        warnings.push(
          `Paid out of ${plan.channels} channels in one transaction. Completes after one confirmation.`,
        );
      } else {
        const from = plan ? plan.channel : home;
        if (plan) feeSats = plan.feeSats;
        path = "/channel/splice-out";
        body = {
          channelId: from.channelId,
          amountSats: amount,
          feeratePerkw,
          address: destination,
        };
        warnings.push(from.fundingConfirmed === false
          ? "The channel funding is unconfirmed. Both it and this payment must confirm before the payment completes."
          : "Completes after one confirmation.");
      }
    }
    this._assertEpoch(epoch);
    const review = {
      id: uid(),
      destination,
      description,
      amountSats: amount,
      feeSats,
      feeLabel:
        route === "lightning" ? "Maximum routing fee" : "Estimated network fee",
      ...(estimatedFeeSats != null ? { estimatedFeeSats } : {}),
      totalSats: maxDetails?.debitSats ?? amount + feeSats,
      ...maxDetails,
      ...rated,
      ...(channelSend ? { channelSend } : {}),
      route,
      expiresAt,
      warnings,
    };
    if (holdReview) this._sendReviews.set(review.id, {
      review: clone(review),
      walletId: this.connection.walletId,
      path,
      body,
      paymentHash,
      ...(assets ? { assets } : {}),
      // Only a rate the payer chose is held: a max sent at the default is
      // priced again at the engine's normal of the moment, as before.
      ...(rated && chosen != null ? { feeRate: chosen } : {}),
    });
    return review;
  }
  /**
   * The engine's plan for an address no single channel covers: a payment out
   * of several channels in one transaction, or the one channel it would use
   * (coreyphillips/beignet#1922). Null when the engine has no such plan or
   * refuses one, so the caller's refusal stands as before.
   */
  async _channelSendPlan({ destination, amount, feeratePerkw, channels }) {
    const config = await this._hostConfig();
    if (config?.channelSendAvailable !== true) return null;
    let quote;
    try {
      quote = await this._post(
        "/channel-send/quote",
        { address: destination, amountSats: amount, feeratePerkw },
        true,
      );
    } catch (error) {
      if (
        ["SPLICE_REFUSED", "SPLICE_BUSY", "NOT_PERSISTED", "INVALID_PARAMS", "NOT_FOUND"].includes(error?.code) ||
        error?.status === 404
      )
        return null;
      throw error;
    }
    requires(
      (quote?.kind === "single" || quote?.kind === "composite") &&
        Array.isArray(quote.channels) && quote.channels.length > 0 &&
        typeof quote.quoteId === "string" && quote.quoteId,
      "The wallet returned an invalid channel send quote.",
      "INVALID_RESPONSE",
    );
    requires(
      integerField(quote.amountSats, "send amount") === amount,
      "The wallet quoted another amount. Review the payment again.",
      "INVALID_RESPONSE",
    );
    const feeSats = integerField(quote.feeSats, "transaction fee");
    const expiresAt = Number.isFinite(quote.expiresAt) ? quote.expiresAt : Infinity;
    if (quote.kind === "single") {
      const channelId = text(quote.channels[0]?.channelId);
      const channel = channels.find((c) => c.channelId === channelId);
      requires(channel, "The wallet quoted a channel it does not list.", "INVALID_RESPONSE");
      return { kind: "single", feeSats, expiresAt, channel };
    }
    return {
      kind: "composite",
      feeSats,
      expiresAt,
      channels: quote.channels.length,
      path: "/channel-send/execute",
      body: { quoteId: quote.quoteId },
    };
  }
  /** Refuses an invoice that a payment from here is paying, has paid or may have paid, in either unit. */
  _requireUnsent(key) {
    const sent = this._assetSends.get(key);
    requires(
      !this._paymentLocks.has(key) && (!sent || sent.phase === "failed"),
      "This payment was already submitted. Check Activity before sending again.",
      "ALREADY_SUBMITTED",
    );
  }
  /** The review of an invoice that is paid with the asset the wallet holds. */
  async _reviewUnits({ epoch, unit, parsed, target, typed, units: typedUnits, max }) {
    const { walletId } = this.connection;
    const fixed = target.amountSats || null;
    checkUnits({ parsed, fixed, typed, units: typedUnits, max });
    const decoded = await this._post("/invoice/decode", { bolt11: target.invoice }, true);
    this._assertEpoch(epoch);
    const paymentHash = text(decoded.paymentHash).toLowerCase();
    requires(HASH.test(paymentHash), "The wallet could not verify this invoice.", "INVALID_RESPONSE");
    const key = `${walletId}:${paymentHash}`;
    const sent = this._assetSends.get(key);
    if (sent?.phase && isOpen(sent.phase)) await this._findPayment(sent);
    this._requireUnsent(key);
    const answer = await this._asset("/send/quote", {
      body: { request: target.invoice, ...(typedUnits === null ? {} : { amountUnits: typedUnits }) }, readOnly: true, walletId,
    }).catch((error) => {
      if (fixed) error.message = invoiceMessage(error);
      throw error;
    });
    this._assertEpoch(epoch);
    // The module refuses what was paid in units, and says how that stands. The
    // engine knows what was paid in bitcoin too, before a switch.
    await this._checkLightningPaymentHash(paymentHash);
    this._assertEpoch(epoch);
    const quote = readPaymentQuote(answer, paymentHash, unit.assetId);
    requires(quote && (fixed === null || quote.amountSats === fixed), assetMessage("INVALID_RESPONSE"), "INVALID_RESPONSE");
    requires(this._isGood(quote, answer.until), assetMessage("QUOTE_EXPIRED"), "QUOTE_EXPIRED");
    const { id, amountSats, units, feeUnits, totalUnits, carrierSats, expiresAt } = quote;
    const review = {
      id,
      destination: target.invoice,
      description: text(decoded.description) || parsed.message || parsed.label || "",
      amountSats,
      feeSats: 0,
      feeLabel: "Maximum fee",
      totalSats: amountSats,
      unit, units, feeUnits, totalUnits, carrierSats,
      route: "lightning",
      paymentHash,
      expiresAt,
      warnings: (parsed.warnings || []).map((w) => w.message),
    };
    this._sendReviews.set(id, { review: clone(review), walletId, until: answer.until });
    return review;
  }
  /**
   * Pays a review in units, once. An error says that nothing was paid. Whatever
   * was paid, or may have been, is answered, as `uncertain` where nobody can
   * tell yet. A review that was sent before is answered with its payment.
   */
  async _sendUnits(review) {
    const { walletId } = this.connection;
    const key = `${walletId}:${review.paymentHash}`;
    const before = this._assetSends.get(key);
    if (before?.review.id === review.id) {
      if (before.call) return before.call;
      if (isOpen(before.phase)) await this._findPayment(before);
      return this._sentResult(before);
    }
    const held = this._sendReviews.get(review.id);
    if (!held) return this._sentBefore(review);
    requires(JSON.stringify(review) === JSON.stringify(held.review), "The payment changed. Review it again before sending.", "REVIEW_CHANGED");
    requires(this._isGood(held.review, held.until), "This fee quote expired. Review the payment again.", "QUOTE_EXPIRED");
    this._requireUnsent(key);
    const sent = this._trackPayment(walletId, held.review, held.until);
    sent.call = this._startPayment(sent)
      .catch((error) => {
        if (this._assetSends.get(key) === sent) this._assetSends.delete(key);
        throw error;
      })
      .finally(() => { sent.call = null; });
    return sent.call;
  }
  /**
   * Remembers a payment that is sent from here. `phase` is null until something
   * is known of it, `told` says that the module has named this very quote, and
   * `old` that the last refresh was not told of one that is open. `until` is
   * the end of its price on the steady clock.
   */
  _trackPayment(walletId, review, until) {
    const sent = { walletId, review: clone(review), until, at: this._now(), phase: null, told: false, old: true, cost: costOf(review), call: null };
    this._assetSends.set(`${walletId}:${review.paymentHash}`, sent);
    return sent;
  }
  _sentFrom(walletId) {
    return [...this._assetSends.values()].filter((sent) => sent.walletId === walletId);
  }
  /** The one request that starts a payment. It rejects only when nothing was paid. */
  async _startPayment(sent) {
    const epoch = this._epoch;
    const { walletId, review: { id, paymentHash, totalUnits, unit } } = sent;
    const [prior, holds] = await Promise.all([this._priorPayment(paymentHash), this._unitNow()]);
    this._assertEpoch(epoch);
    requireNoSwitch(this._switchStarts.has(walletId));
    requires(holds?.assetId === unit.assetId, "The wallet holds another unit now. Review this payment again.", "INVALID_REVIEW");
    // The module itself refuses what was paid in units, and says how it stands.
    if (prior?.auxiliary !== true) requireUnpaid(prior);
    this._sendReviews.delete(id);
    try {
      // Not every transport carries a header. The module takes the ID from the
      // body as well, and starts a quote once.
      const said = readPayment(await this._asset("/send", {
        body: { quoteId: id, maxUnits: totalUnits }, headers: { "X-Idempotency-Key": id }, walletId,
      }), paymentHash);
      requires(said?.quoteId === id, assetMessage("INVALID_RESPONSE"), "INVALID_RESPONSE");
      this._hearPayment(sent, said);
    } catch (problem) {
      const said = await this._findPayment(sent);
      const started = said?.quoteId === id && said.phase !== "failed";
      if (!started && (problem.refused || knownRefusal(problem))) throw problem;
      sent.phase ??= "uncertain";
    }
    return this._sentResult(sent);
  }
  /**
   * Asks the module how the newest payment of an invoice stands. Null when it
   * knows none, or when it cannot be asked: then nothing changes.
   */
  async _findPayment(sent) {
    const { told, walletId, review: { id, paymentHash } } = sent;
    const asked = this._steady();
    let said = null;
    try {
      said = readPayment(await this._asset(`/send?paymentHash=${paymentHash}`, { walletId }), paymentHash);
      if (!said) return null;
    } catch (error) {
      if (!unknownToModule(error)) return null;
    }
    this._hearPayment(sent, said, asked);
    // No other try begins before the ones before it have failed.
    if (told && said && said.quoteId !== id && isOpen(sent.phase)) sent.phase = "failed";
    return said;
  }
  /**
   * Takes in what was read from `asked` on, by the steady clock, of the newest
   * payment of an invoice, null for none. Another try of it can be an older one,
   * so it counts only where it has paid the invoice, or while nothing is known
   * of this one. One that is not known may still start until its quote has run
   * out.
   */
  _hearPayment(sent, said, asked) {
    // Answers can overtake each other: an invoice that has been paid stays so.
    if (sent.phase === "paid" || (sent.told && !isOpen(sent.phase))) return;
    const own = said?.quoteId === sent.review.id;
    if (own || said?.phase === "paid" || (!sent.told && said && said.phase !== "failed")) {
      const { phase, cost } = said;
      if (own) sent.told = true;
      Object.assign(sent, { phase, old: false });
      if (cost) sent.cost = { ...cost, unit: fillAsset(cost.unit, sent.review.unit) };
    } else if (!sent.told) {
      const over = asked >= sent.until + START_MARGIN_MS;
      if (over || sent.phase) Object.assign(sent, { phase: over ? "failed" : "uncertain", old: true, cost: costOf(sent.review) });
    }
  }
  /**
   * A review that is not held here, as after a restart: how the payment of its
   * invoice stands, if this review made it.
   */
  async _sentBefore(review) {
    const again = new WalletError("Review this payment again before sending.", "INVALID_REVIEW");
    if (typeof review.id !== "string" || !HASH.test(review.paymentHash) || !readAsset(review.unit)) throw again;
    const epoch = this._epoch;
    const { walletId } = this.connection;
    // The wallet's record says whether there is anybody to ask. One that cannot be read says nothing of the payment.
    const readable = await this._requireAssets().then(() => true, (error) => {
      if (error.status === 404 || ["ASSETS_UNAVAILABLE", "NOT_LFBW", "NO_WALLET"].includes(error.code)) throw error;
    });
    const said = readable && await this._asset(`/send?paymentHash=${review.paymentHash}`, { walletId })
      .then((answer) => readPayment(answer, review.paymentHash), (error) => {
        if (unknownToModule(error)) throw again;
      });
    this._assertEpoch(epoch);
    // Another review of this invoice may have gone out since.
    const key = `${walletId}:${review.paymentHash}`;
    const known = this._assetSends.get(key);
    if (known?.review.id !== review.id) this._requireUnsent(key);
    if (!said) return this._sentResult({ walletId, review, phase: "uncertain", cost: costOf(review) });
    if (said.quoteId !== review.id) throw said.phase === "failed" ? again : new WalletError(refusalMessage("ALREADY_PAID", said), "ALREADY_PAID");
    const sent = known?.review.id === review.id ? known : this._trackPayment(walletId, review);
    this._hearPayment(sent, said);
    return this._sentResult(sent);
  }
  async _sentResult(sent) {
    const { walletId, review, phase, cost } = sent;
    const status = paymentStatus(phase);
    if (status === "completed") {
      const rows = new Map();
      mergeAssetHistory(rows, [sentRow(sent)]);
      await this._ledgerFor(walletId);
      await this._commitLedger(walletId, [...rows.values()]);
    }
    return sentUnits(review, status, nameAsset(cost, this._knownAssets));
  }
  async send(review) {
    if (review?.unit) return this._sendUnits(review);
    const epoch = this._epoch;
    const held = this._sendReviews.get(review?.id);
    requires(
      held && held.walletId === this.connection.walletId,
      "Review this payment again before sending.",
      "INVALID_REVIEW",
    );
    requires(
      JSON.stringify(review) === JSON.stringify(held.review),
      "The payment changed. Review it again before sending.",
      "REVIEW_CHANGED",
    );
    requires(
      held.review.expiresAt > this._now(),
      "This fee quote expired. Review the payment again.",
      "QUOTE_EXPIRED",
    );
    // The wallet may have switched since the review, or be about to.
    if (held.assets)
      requires(!(await this._unitNow()), "The wallet holds another unit now. Review this payment again.", "INVALID_REVIEW");
    // Another client may have paid the invoice since the review. Read before
    // the locks, so nothing is awaited between checking them and taking them.
    // An engine on this device has this client alone, and is asked only before
    // a funding, and where the invoice may have been paid in units. A funding is
    // refused as DUPLICATE_PAYMENT, since ALREADY_SUBMITTED tells the caller a
    // submission of its own may be out, and this one never went out.
    const funding = held.path === "/direct-funding/send";
    if (held.paymentHash && (funding || !this.embedded || held.assets)) {
      await this._checkLightningPaymentHash(held.paymentHash, funding ? "DUPLICATE_PAYMENT" : "ALREADY_SUBMITTED");
      this._assertEpoch(epoch);
    }
    if (held.paymentHash) this._requireUnsent(`${held.walletId}:${held.paymentHash}`);
    if (held.envelope)
      requires(
        !this._paymentLocks.has(`${held.walletId}:df:${held.envelope}`),
        "This payment was already submitted. Check Activity before sending again.",
        "ALREADY_SUBMITTED",
      );
    if (held.review.max && held.path === "/channel/splice-out") {
      // Priced again as it goes: at the rate the payer chose, which is then
      // the rate paid, or at the engine's current normal when the review
      // took the default.
      const feeratePerkw = perkw(
        held.feeRate ?? feeRatesOf(await this._get("/fees/estimates")).normal,
      );
      const quote = await this._post("/channel/splice-quote", {
        channelId: held.body.channelId, direction: "out", feeratePerkw,
        address: held.body.address,
      }, true);
      this._assertEpoch(epoch);
      requires(integerField(quote.maxAmountSats, "send limit") >= held.body.amountSats &&
        integerField(quote.feeSats, "transaction fee") <= held.review.feeSats,
        "The balance or fee changed. Review this max payment again.", "QUOTE_EXPIRED");
      // A lower fee does not increase the reviewed recipient amount.
      held.body = { ...held.body, feeratePerkw };
    }
    // A concurrent send may have consumed the review during the quote read.
    requires(this._sendReviews.get(review.id) === held,
      "Review this payment again before sending.", "INVALID_REVIEW");
    requires(held.review.expiresAt > this._now(),
      "This fee quote expired. Review the payment again.", "QUOTE_EXPIRED");
    this._sendReviews.delete(review.id);
    if (held.path === "/drain/send") {
      const result = await this._sendDrain(review, held);
      await this._recordSubmission(review, held, result);
      this._assertEpoch(epoch);
      return result;
    }
    // A snapshot releases the invoice's lock when its Lightning payment
    // fails, which says nothing about a funding, so a funding takes only its
    // envelope's lock.
    if (held.paymentHash && held.path !== "/direct-funding/send")
      this._paymentLocks.add(`${held.walletId}:${held.paymentHash}`);
    if (held.envelope)
      this._paymentLocks.add(`${held.walletId}:df:${held.envelope}`);
    if (held.path === "/direct-funding/send") {
      const result = await this._sendDirectFunding(review, held);
      await this._recordSubmission(review, held, result);
      return result;
    }
    let result;
    try {
      const response = await this._post(
        held.path,
        held.path === "/channel/splice-out"
          ? {
              ...held.body,
              requestId: review.id,
              quotedFeeSats: review.feeSats,
              description: boundedDescription(review.description),
            }
          : held.body,
      );
      const status =
        held.path === "/channel-send/execute"
          ? channelSendStatus(response?.stage)
          : held.path === "/channel/splice-out"
          ? response?.ok === false
            ? "failed"
            : response?.status
            ? activityStatus(response.status)
            : response &&
              (response.txid || response.spliceTxid || response.ok === true)
            ? "pending"
            : "uncertain"
          : response?.status
          ? activityStatus(response.status)
          : "uncertain";
      const composite =
        held.path === "/channel-send/execute" && held.review.channelSend
          ? { ...held.review.channelSend, id: channelSendId(response) || held.body.quoteId }
          : null;
      const payAll = payAllRecord(response?.payAll);
      if (held.path === "/invoice/pay-all")
        requires(payAll && payAll.debitMsat === held.body.debitMsat &&
          payAll.maxFeeMsat === held.body.maxFeeMsat,
          "The wallet did not confirm the reviewed pay-all budget. Check Activity.", "INVALID_RESPONSE");
      result = {
        id: review.id,
        status,
        amountSats: payAll ? msatFloor(BigInt(payAll.deliveredMsat)) : review.amountSats,
        feeSats:
          payAll ? msatCeil(BigInt(payAll.feeMsat)) : response?.feeSats == null
            ? review.feeSats
            : integerField(response.feeSats, "payment fee"),
        feeKnown: true,
        feeEstimated:
          payAll ? status !== "completed" : held.path === "/channel/splice-out" || held.path === "/channel-send/execute" || response?.feeSats == null,
        ...(payAll ? { payAll } : {}),
        ...(composite ? { channelSend: composite } : {}),
        ...(response?.paymentHash || held.paymentHash
          ? { paymentHash: response?.paymentHash || held.paymentHash }
          : {}),
        ...(response?.txid || response?.spliceTxid
          ? { txid: response.txid || response.spliceTxid }
          : {}),
        message:
          status === "completed"
            ? "Payment sent."
            : status === "pending"
            ? "Payment submitted. Follow its progress in Activity."
            : status === "failed"
            ? text(response?.failureDescription) || text(response?.reason) ||
              "The wallet declined this payment."
            : "The payment result is unknown. Check Activity before sending again.",
      };
    } catch (error) {
      if (held.review.max && error?.code === "PAY_ALL_REVIEW_EXPIRED") {
        this._paymentLocks.delete(`${held.walletId}:${held.paymentHash}`);
        throw new WalletError("The available balance changed. Review this max payment again.", "QUOTE_EXPIRED");
      }
      result = {
        id: review.id,
        status: knownRefusal(error) ? "failed" : "uncertain",
        amountSats: review.amountSats,
        feeSats: review.feeSats,
        feeKnown: true,
        feeEstimated: true,
        ...(held.paymentHash ? { paymentHash: held.paymentHash } : {}),
        message: knownRefusal(error)
          ? error.message
          : "The connection ended without a final result. The payment may still complete. Check Activity; do not send it again.",
      };
    }
    await this._recordSubmission(review, held, result);
    return result;
  }
  /**
   * Pay a direct-funding request once. The engine rejects only before the
   * witness leaves, so a coded refusal or a pre-witness status means nothing
   * was spent: the result is a failure, the envelope is remembered as declined,
   * and the next review of the same request quotes a plain address payment.
   * Any other throw is uncertain and keeps the request held.
   * The route is never changed inside this call; the user reviews the other
   * one. Anything after the witness is a payment out of our hands and is
   * shown as it stands.
   */
  async _sendDirectFunding(review, held) {
    let answer;
    try {
      answer = await this._post(held.path, {
        ...held.body,
        requestId: review.id,
        description: boundedDescription(review.description),
      });
    } catch (error) {
      // The invoice is paid or still on its way over Lightning. Nothing was
      // spent, but the address must not be offered in its place.
      if (error?.code === "DUPLICATE_PAYMENT") {
        this._paymentLocks.delete(`${held.walletId}:df:${held.envelope}`);
        throw new WalletError(
          "This invoice is paid or still on its way over Lightning. Nothing was sent.",
          "DUPLICATE_PAYMENT",
        );
      }
      // Only a coded refusal is certain. In-process the engine's refusals
      // carry their code, but the runtime also saves the engine's reply after
      // the funding is signed, and reports a failed save as RESULT_UNCERTAIN.
      // Over a host connection a lost response is the same.
      if (
        knownRefusal(error) ||
        (this.embedded && text(error?.code) && error.code !== "RESULT_UNCERTAIN")
      ) {
        answer = error instanceof Error ? error : new Error(String(error));
      } else {
        return {
          id: review.id,
          status: "uncertain",
          amountSats: review.amountSats,
          feeSats: review.feeSats,
          feeKnown: true,
          feeEstimated: true,
          message: this.embedded
            ? "The wallet did not confirm the result. The direct funding may still complete. Check Activity; do not send it again."
            : "The connection ended without a final result. The payment may still complete. Check Activity; do not send it again.",
        };
      }
    }
    const outcome = fundingOutcome(answer);
    if (outcome.kind === "fallback") {
      this._fundingDeclined.add(held.envelope);
      this._paymentLocks.delete(`${held.walletId}:df:${held.envelope}`);
      return {
        id: review.id,
        status: "failed",
        amountSats: review.amountSats,
        feeSats: review.feeSats,
        feeKnown: true,
        feeEstimated: true,
        message: `${outcome.reason.replace(/\.?$/, ".")} Nothing was sent. Review again to pay the address.`,
      };
    }
    const status = outcome.settled
      ? outcome.status === "CONFIRMED"
        ? "completed"
        : "pending"
      : outcome.failed
      ? "failed"
      : "pending";
    return {
      id: review.id,
      status,
      amountSats: review.amountSats,
      feeSats: review.feeSats,
      feeKnown: true,
      feeEstimated: true,
      ...(outcome.txid ? { txid: outcome.txid } : {}),
      message: describeFunding(outcome),
    };
  }
  async _recordSubmission(review, held, result) {
    // A funding never took the invoice's lock, so the one it finds belongs
    // to a Lightning payment sent while the funding was out.
    if (result.status === "failed" && held.paymentHash && held.path !== "/direct-funding/send")
      this._paymentLocks.delete(`${held.walletId}:${held.paymentHash}`);
    const reference = review.method === "drain" ? review.id
      : result.channelSend?.id || result.paymentHash || result.txid || review.id;
    const row = {
      walletId: held.walletId,
      id: review.method === "drain" ? `drain:${review.id}` : `submission:${review.id}`,
      kind: "sent",
      title:
        review.method === "drain" ? (result.status === "completed" ? "Wallet emptied" : result.status === "failed" ? "Wallet drain cancelled" : "Emptying wallet") :
        result.status === "uncertain"
          ? "Payment result unknown"
          : result.status === "failed"
          ? "Payment declined"
          : review.method === "direct-funding"
          ? "Direct funding sent"
          : "Payment sent",
      description: review.description || result.message,
      amountSats: result.amountSats,
      feeSats: result.feeSats,
      feeKnown: result.feeKnown,
      feeEstimated: result.feeEstimated,
      ...(result.payAll ? { payAll: result.payAll } : {}),
      ...(result.drain ? { drain: result.drain } : {}),
      ...(result.channelSend ? { channelSend: { kind: result.channelSend.kind, id: result.channelSend.id } } : {}),
      status: result.status,
      timestamp: this._now(),
      reference,
      ...(result.paymentHash ? { paymentHash: result.paymentHash } : {}),
      ...(result.txid ? { txid: result.txid } : {}),
    };
    this._localActivity.unshift(row);
    if (row.status === "completed" || row.drain) {
      await this._ledgerFor(held.walletId);
      const { walletId, ...saved } = row;
      await this._commitLedger(held.walletId, [saved]);
    }
  }
  /** The price of a request for exactly these units of the asset the wallet holds. */
  async _quoteUnits({ epoch, rec, unit, units, typed, description }) {
    const { walletId } = this.connection;
    checkRequestUnits(typed, units);
    const answer = await this._asset("/receive/quote", { body: { assetId: unit.assetId, amountUnits: units }, readOnly: true, walletId });
    this._assertEpoch(epoch);
    const read = readRequestQuote(answer, unit.assetId, units);
    requires(read, assetMessage("INVALID_RESPONSE"), "INVALID_RESPONSE");
    requires(this._isGood(read, answer.until), assetMessage("QUOTE_EXPIRED"), "QUOTE_EXPIRED");
    const { id, amountSats, openingFeeUnits, netUnits } = read;
    const quote = {
      id,
      amountSats,
      description,
      feeSats: 0,
      netSats: amountSats,
      unit, units, openingFeeUnits, netUnits,
      // The invoice ends with the price, so it is made while most of that is left.
      expiresAt: Math.min(this._now() + 60000, read.expiresAt),
      warnings: [],
    };
    const until = Math.min(this._steady() + 60000, answer.until);
    this._receiveQuotes.set(id, { quote: clone(quote), walletId, plan: "units", rec, assets: true, until });
    return quote;
  }
  /**
   * The invoice of a request in units, read here and by the engine before
   * anyone sees it. The module answers a quote with the same invoice again, so
   * one that got lost on the way is asked for again.
   */
  async _receiveUnits({ walletId, rec, quote }) {
    const epoch = this._epoch;
    const { id, amountSats, description, unit, units, openingFeeUnits } = quote;
    const answer = await this._asset("/receive", {
      body: { quoteId: id, description }, headers: { "X-Idempotency-Key": id }, readOnly: true, walletId,
    });
    this._assertEpoch(epoch);
    const parsed = parsePayment(answer?.bolt11, { network: rec.network, now: 0 });
    requires(parsed.kind === "bolt11" && answer.quoteId === id,
      "The wallet returned an invalid invoice. Ask for a new request.", "INVALID_RESPONSE");
    // The quote leaves out a part of a sat that the invoice asks for.
    requires(parsed.amountSats > 0 && parsed.amountSats - (parsed.amountMsat ? 1 : 0) === amountSats &&
      answer.assetId === unit.assetId && answer.amountUnits === units,
      "The invoice amount differs from your request. Do not share it.", "AMOUNT_CONFLICT");
    const decoded = await this._post("/invoice/decode", { bolt11: parsed.invoice }, true);
    this._assertEpoch(epoch);
    const paymentHash = text(decoded.paymentHash).toLowerCase();
    requires(HASH.test(paymentHash) && answer.paymentHash === paymentHash,
      "The wallet returned inconsistent payment details. Do not share this request.", "INVALID_RESPONSE");
    const createdAt = Number(decoded.timestamp) * 1000;
    const expiresAt = createdAt + Number(decoded.expiry ?? 3600) * 1000;
    requires(Number.isFinite(expiresAt) && expiresAt > this._now(),
      "The created request has expired. Create a new receive request.", "INVOICE_EXPIRED");
    // Until the module's history lists it, this says which unit it is in.
    this._rowsKnown(walletId).rows.set(paymentHash, {
      id, kind: "receive", phase: "waiting", at: createdAt, unit, units, feeUnits: openingFeeUnits, sats: amountSats, paymentHash, description, read: 0,
    });
    return {
      id,
      uri: parsed.invoice,
      bolt11: parsed.invoice,
      paymentHash,
      amountSats,
      unit, units, openingFeeUnits,
      description,
      feeSats: 0,
      createdAt,
      expiresAt,
      warnings: [],
      bitcoinTracking: "lightning-only",
      demo: false,
    };
  }
  async quoteReceive({ amountSats, amountUnits, description, mode, requestId, peer } = {}) {
    validateReceiveMode(mode);
    const namedPeer = peer === undefined || peer === null ? undefined : validatePubkey(peer);
    requires(requestId === undefined || (mode === "offline" && typeof requestId === "string" && /^[a-zA-Z0-9_-]{16,160}$/.test(requestId)),
      "A valid offline request ID is required.", "INVALID_PARAMS");
    const quoteId = requestId ?? uid();
    const previous = this._receiveQuotes.get(quoteId);
    requires(!previous?.inFlight, "This request is still being prepared.", "RECEIVE_BUSY");
    const epoch = this._epoch;
    const amount = amountOptional(amountSats);
    const units = unitsOptional(amountUnits);
    const requestedDescription = receiveDescription(description);
    requires(!previous || (previous.walletId === this.connection.walletId && previous.plan === "offline" && previous.quote.amountSats === amount && previous.quote.description === requestedDescription),
      "This request ID belongs to a different payment request.", "INVALID_REVIEW");
    const rec = await this._record();
    const assets = rec.assets === true;
    requires(units === null || assets, assetMessage("ASSETS_UNAVAILABLE"), "ASSETS_UNAVAILABLE");
    if (assets) {
      this._assertEpoch(epoch);
      // Receiving offline can ask the primary for a channel.
      requires(mode !== "offline", NOT_OFFLINE, "RECEIVE_UNAVAILABLE");
      const unit = await this._unitNow();
      if (unit) return this._quoteUnits({ epoch, rec, unit, units, typed: amount, description: requestedDescription });
      requires(units === null, IN_BITCOIN, "INVALID_AMOUNT");
    }
    const [channels, peers] = await Promise.all([
      this._get("/channels"),
      this._get("/peers"),
    ]);
    // With ranked primaries and no peer named, the engine steers the receive
    // (coreyphillips/beignet#1922): the query names no peer and the answer
    // says which primary took it. A named peer, or an engine with one
    // primary, is asked exactly as before.
    const keys = primaryKeys(rec.lfbw);
    const steering = Array.isArray(rec.lfbw.primaries) && keys.length > 0 && namedPeer === undefined;
    const target = namedPeer ?? (steering ? undefined : rec.lfbw.primaryPubkey);
    const connected = steering
      ? peers.some((p) => keys.includes(p.pubkey) && peerConnected(p))
      : peers.some((p) => p.pubkey === target && peerConnected(p));
    let plan = planInvoice({
      wantedSats: amount || 0,
      channels,
      primaryPubkey: steering ? keys : target,
      previousPrimary: retainedKeys(rec.lfbw),
      setup: rec.lfbw.setup,
      primaryConnected: connected,
      assets,
    });
    let offlineQuote;
    let steered;
    // Receiving offline is an opt-in, never the default, on every surface
    // (umbrel 0.23.1 made the same change). The default plan is a plain
    // invoice over existing inbound capacity, or a JIT invoice when the
    // primary has to provide the capacity: it funds on the first payment and
    // takes its fee then. The embedded client used to prefer the offline lane
    // whenever the engine advertised it, which asked the primary to fund a
    // channel ahead of any payment (a fee-free open a primary is never meant
    // to give) and failed every receive against a primary that offers no
    // offline settlement.
    if (mode === "offline") {
      const config = await this.getConfig();
      requires(
        config.offlineReceiveAvailable === true,
        NOT_OFFLINE,
        "RECEIVE_UNAVAILABLE",
      );
      requires(amount != null, "Enter an amount for this payment request.", "AMOUNT_REQUIRED");
      offlineQuote = await this._get(
        `/receive/quote?${target ? `peer=${encodeURIComponent(target)}&` : ""}amountSats=${amount}&requestId=${encodeURIComponent(quoteId)}`,
      );
      requires(offlineQuote?.available === true, "Your node cannot prepare this payment request right now. Try again shortly.", "RECEIVE_UNAVAILABLE");
      if (PUBKEY_RE.test(text(offlineQuote.peer))) steered = { peer: text(offlineQuote.peer).toLowerCase(), skipped: offlineQuote.skipped };
      // A host's daemon answers an amount no channel can hold offline with a
      // direct-funding plan (beignet #925), which would fail verification
      // after the review. Refuse it here instead.
      requires(
        offlineQuote.mode !== "direct-funding",
        "No channel can hold an offline receive right now. It needs remaining inbound capacity on an eligible channel with your primary node. Turn off Receive offline to create an ordinary payment request.",
        "RECEIVE_UNAVAILABLE",
      );
      plan = { kind: "offline" };
    }
    requires(
      plan.kind !== "refuse",
      plan.code === "PRIMARY_DOWN"
        ? "Your primary node needs to reconnect before creating this request."
        : ["INSUFFICIENT_INBOUND", "NO_CHANNEL"].includes(plan.code)
        ? assetMessage(plan.code)
        : "Your wallet is still getting ready. Retry setup from Settings.",
      plan.code || "NOT_READY",
    );
    let feeSats = 0;
    let feePolicy;
    let channelHold = null;
    const warnings = [];
    if (plan.kind === "jit") {
      requires(
        amount != null,
        "Enter an amount so your primary node can quote the receive fee.",
        "AMOUNT_REQUIRED",
      );
      const query = `?${target ? `lspPubkey=${encodeURIComponent(target)}&` : ""}amountSats=${amount}&targetRemainingInboundSat=${INBOUND_HEADROOM_SATS}`;
      let quote;
      try {
        quote = await this._get("/jit/quote" + query);
      } catch (error) {
        throw jitReceiveError(error, "quote");
      }
      if (PUBKEY_RE.test(text(quote?.lspPubkey))) steered = { peer: text(quote.lspPubkey).toLowerCase(), skipped: quote.skipped };
      else if (target) steered = { peer: target };
      // A channel with that primary is made bigger where it has too little room.
      // One that takes no payments is not, so the primary opens another.
      if (!homeChannel(channels, steered?.peer ?? keys)) channelHold = holdState(bitcoinChannels(channels));
      if (channelHold) warnings.push(heldReceiveMessage(channelHold));
      requires(
        quote.accepted === true && quote.withinCeilings === true,
        [...warnings, quote.reason ||
          "The primary node cannot provide capacity for this amount within your fee limit."].join(" "),
        "RECEIVE_UNAVAILABLE",
      );
      feeSats = integerField(
        quote.feeSats ?? receiveFee(amount, quote.flatFeeSat, quote.feePpm),
        "receive fee",
      );
      feePolicy = {
        maxFlatFeeSat: integerField(quote.flatFeeSat, "receive fee"),
        maxFeePpm: integerField(quote.feePpm, "receive fee rate"),
      };
      requires(
        feeSats < amount,
        "The receive fee would use the entire amount. Request more sats.",
        "RECEIVE_FEE_TOO_HIGH",
      );
      if (feeSats > 0)
        warnings.push(
          `${formatSats(
            feeSats,
          )} sats are deducted if your primary provides new capacity.`,
        );
    }
    this._assertEpoch(epoch);
    // The primaries passed over on the way to the one that took it, as the
    // engine lists them, each said once so the app can show why.
    const skipped = Array.isArray(steered?.skipped)
      ? steered.skipped
          .filter((skip) => skip && PUBKEY_RE.test(text(skip.pubkey)) && Number.isSafeInteger(skip.rank))
          .map((skip) => ({
            pubkey: text(skip.pubkey).toLowerCase(),
            rank: skip.rank,
            stage: ["connect", "attempt", "budget"].includes(skip.stage) ? skip.stage : "attempt",
            code: text(skip.code).slice(0, 64),
            message: text(skip.message).slice(0, 512),
          }))
      : [];
    for (const skip of skipped)
      warnings.push(`Primary ${skip.rank} was passed over: ${skip.message || skip.code || "it did not answer"}`.slice(0, 512));
    const quote = {
      id: quoteId,
      amountSats: amount,
      description: receiveDescription(description),
      feeSats,
      netSats: amount == null ? null : amount - feeSats,
      expiresAt: this._now() + 60000,
      warnings,
      ...(mode === "offline" ? { mode: "offline", ...(offlineQuote.concurrentVersion ? { concurrentVersion: offlineQuote.concurrentVersion } : {}) } : {}),
      ...(steered?.peer && plan.kind !== "plain" ? { peer: steered.peer } : {}),
      ...(skipped.length > 0 ? { skipped } : {}),
    };
    this._receiveQuotes.set(quote.id, {
      quote: clone(quote),
      walletId: this.connection.walletId,
      plan: plan.kind,
      rec,
      peer: steered?.peer,
      feePolicy,
      offlineQuote,
      channelHold,
      ...(assets ? { assets } : {}),
      ...(previous?.walletId === this.connection.walletId && previous.plan === "offline" ? { preparedRequest: previous.preparedRequest } : {}),
    });
    return quote;
  }
  async receive(quote) {
    const epoch = this._epoch;
    const held = this._receiveQuotes.get(quote?.id);
    requires(
      held && held.walletId === this.connection.walletId,
      "Review this receive request again.",
      "INVALID_REVIEW",
    );
    requires(
      JSON.stringify(quote) === JSON.stringify(held.quote),
      "The receive request changed. Review it again.",
      "REVIEW_CHANGED",
    );
    requires(
      this._isGood(quote, held.until),
      "The receive quote expired. Review the request again.",
      "QUOTE_EXPIRED",
    );
    requires(!held.inFlight, "This request is still being prepared.", "RECEIVE_BUSY");
    held.inFlight = true;
    if (held.plan !== "offline" && held.plan !== "units") this._receiveQuotes.delete(quote.id);
    try {
    // The wallet may have switched since the quote, or be about to.
    if (held.assets) {
      const unit = await this._unitNow();
      requires(unit?.assetId === quote.unit?.assetId, "The wallet holds another unit now. Review this receive request again.", "INVALID_REVIEW");
    }
    if (held.plan === "units") {
      const request = await this._receiveUnits(held);
      this._receiveQuotes.delete(quote.id);
      return request;
    }
    if (held.plan === "offline") {
      const validateRetry = async request => {
        requires(request.expiresAt > this._now(), "The created request has expired. Create a new receive request.", "INVOICE_EXPIRED");
        const invoice = await this._post("/receive/invoice", {
          amountSats: quote.amountSats, description: quote.description, expirySecs: 600,
          peer: held.peer ?? held.rec.lfbw.primaryPubkey, requestId: quote.id, quote: held.offlineQuote,
        });
        this._assertEpoch(epoch);
        requires(invoice?.offlineReceive === true && invoice.bolt11 === request.bolt11 && invoice.paymentHash === request.paymentHash,
          "The saved payment request could not be verified. Check Activity before sharing it.", "INVALID_RESPONSE");
      };
      const existing = await this._get("/receive/requests");
      this._assertEpoch(epoch);
      requires(Array.isArray(existing?.requests), "Stored receive requests could not be read. Reconnect before retrying.", "INVALID_RESPONSE");
      const saved = existing.requests.find(request => request.id === quote.id);
      if (saved) {
        requires(saved.offlineReceive === true && saved.amountSats === quote.amountSats && receiveDescription(saved.description) === quote.description,
          "This request ID belongs to a different payment request.", "INVALID_REVIEW");
        const result = publicStoredRequest(saved);
        await validateRetry(result);
        this._receiveQuotes.delete(quote.id);
        return result;
      }
      if (held.preparedRequest) {
        await validateRetry(held.preparedRequest);
        const saved = await this._post("/receive/requests", { request: held.preparedRequest });
        this._assertEpoch(epoch);
        const result = publicStoredRequest(saved?.request);
        this._receiveQuotes.delete(quote.id);
        return result;
      }
    }
    const amount = quote.amountSats;
    let address;
    // A coin sent to an address of a wallet with assets never enters its channel.
    let lightningOnly = held.assets === true;
    if (!lightningOnly) try {
      const addressResult = await this._post("/address/new", {});
      this._assertEpoch(epoch);
      address = addressResult?.address;
      requires(
        parsePayment(address, { network: held.rec.network }).kind === "onchain",
        "The wallet returned an invalid receive address.",
        "INVALID_RESPONSE",
      );
    } catch (error) {
      if (error?.code !== "RECEIVE_ADDRESS_LIMIT") throw error;
      this._assertEpoch(epoch);
      lightningOnly = true;
    }
    const body = {
      ...(amount != null ? { amountSats: amount } : {}),
      description: quote.description,
      expirySecs: 600,
    };
    let invoice;
    try {
      invoice = await this._post(
        held.plan === "offline" ? "/receive/invoice" : held.plan === "jit" ? "/jit/invoice" : "/invoice/create",
        held.plan === "offline"
          ? { ...body, peer: held.peer ?? held.rec.lfbw.primaryPubkey, requestId: quote.id, quote: held.offlineQuote }
          : held.plan === "jit"
          ? {
              ...body,
              // The primary the quote was priced at, so quote and create
              // agree on the peer and its fee (steered or named).
              lspPubkey: held.peer ?? held.rec.lfbw.primaryPubkey,
              targetRemainingInboundSat: INBOUND_HEADROOM_SATS,
              // Beignet 0.15.0 collects an opening fee two ways. `skim` takes it
              // out of the delivery, which is what quoteReceive priced and what
              // netSats reports. `hop` instead bills the sender through the
              // invoice hint. Name the mode rather than inherit a default.
              feeMode: "skim",
              ...held.feePolicy,
            }
          : body,
      );
    } catch (error) {
      // The engine creates the invoice only after the JIT authorization ACK.
      // An untyped lost response remains uncertain and is never rewritten here.
      throw held.plan === "jit" ? jitReceiveError(error, "invoice") : error;
    }
    this._assertEpoch(epoch);
    requires(held.plan !== "offline" || invoice?.offlineReceive === true, "Your payment request could not be verified. Check Activity before trying again.", "INVALID_RESPONSE");
    const parsed = parsePayment(invoice?.bolt11, { network: held.rec.network });
    requires(
      parsed.kind === "bolt11",
      "The wallet returned an invalid invoice. Check Activity before creating another request.",
      "INVALID_RESPONSE",
    );
    requires(
      parsed.amountSats == null || (parsed.amountSats === amount && !parsed.amountMsat),
      "The invoice amount differs from your request. Do not share it.",
      "AMOUNT_CONFLICT",
    );
    const decoded = await this._post(
      "/invoice/decode",
      { bolt11: invoice.bolt11 },
      true,
    );
    this._assertEpoch(epoch);
    requires(
      typeof decoded.paymentHash === "string" &&
        (!invoice.paymentHash || invoice.paymentHash === decoded.paymentHash),
      "The wallet returned inconsistent payment details. Do not share this request.",
      "INVALID_RESPONSE",
    );
    // An engine that takes the channel on hold for one that receives leaves out
    // the way to a new one, and then nobody can pay this.
    requires(!held.channelHold || leadsThrough(decoded.routingHints, held.peer ?? held.rec.lfbw.primaryPubkey),
      heldUnpayableMessage(held.channelHold), "RECEIVE_UNAVAILABLE");
    const invoiceExpiry =
      (Number(decoded.timestamp) + Number(decoded.expiry ?? 3600)) * 1000;
    requires(
      Number.isFinite(invoiceExpiry) && invoiceExpiry > this._now(),
      "The created request has expired. Create a new receive request.",
      "INVOICE_EXPIRED",
    );
    const actualFee =
      held.plan === "jit"
        ? receiveFee(amount, invoice.flatFeeSat, invoice.feePpm)
        : 0;
    requires(
      actualFee <= quote.feeSats,
      "The primary node changed its fee. This request was created but should not be shared; review a new quote.",
      "FEE_CHANGED",
    );
    // A daemon older than 0.15.0 reports no mode at all, which can only be skim.
    requires(
      held.plan !== "jit" ||
        invoice.feeMode == null ||
        invoice.feeMode === "skim",
      "The primary node changed how it collects its fee. This request was created but should not be shared; review a new quote.",
      "FEE_MODE_CHANGED",
    );
    let funding;
    let fundingExpires;
    const warnings = [...quote.warnings];
    if (lightningOnly && !held.assets)
      warnings.push(
        "This request accepts Lightning. Bitcoin receiving will be available again after an existing Bitcoin receive address is used.",
      );
    else if (!lightningOnly && held.plan !== "offline")
      try {
        const { network, lfbw } = held.rec;
        const publicPrimary =
          network === "mainnet" &&
          (lfbw?.primaryUri === DEFAULT_IROH_PRIMARY_URI ||
            lfbw?.primaries?.some((p) => p.uri === DEFAULT_IROH_PRIMARY_URI));
        const f = await this._post("/direct-funding/request", {
          ...(publicPrimary ? { publicIrohUri: DEFAULT_IROH_PRIMARY_URI } : {}),
          ...(amount != null ? { amountSats: amount } : {}),
          ...(held.rec.reach?.host
            ? { host: held.rec.reach.host, port: held.rec.reach.port }
            : {}),
        });
        if (typeof f?.request === "string" && f.expiresAt > this._now()) {
          funding = f.request;
          fundingExpires = f.expiresAt;
        } else
          warnings.push(
            "Direct funding was unavailable; this request supports ordinary Bitcoin and Lightning payments.",
          );
      } catch {
        warnings.push(
          "Direct funding was unavailable; this request supports ordinary Bitcoin and Lightning payments.",
        );
      }
    this._assertEpoch(epoch);
    const expiresAt = Math.min(invoiceExpiry, fundingExpires || Infinity);
    requires(
      expiresAt > this._now(),
      "The created request expired while waiting for your host. Create a new request.",
      "INVOICE_EXPIRED",
    );
    const request = {
      id: quote.id,
      uri: lightningOnly
        ? invoice.bolt11
        : buildBip21({
            address,
            amountSats: amount || undefined,
            message: quote.description,
            lightning: invoice.bolt11,
            funding,
          }),
      ...(address ? { address } : {}),
      ...(lightningOnly ? { bitcoinTracking: "lightning-only" } : {}),
      bolt11: invoice.bolt11,
      ...(invoice.offlineReceive === true ? { offlineReceive: true } : {}),
      paymentHash: decoded.paymentHash,
      amountSats: amount,
      description: quote.description,
      feeSats: actualFee,
      expiresAt,
      warnings,
      demo: false,
    };
    if (held.plan === "offline") held.preparedRequest = clone(request);
    try {
      const saved = await this._post("/receive/requests", { request });
      this._assertEpoch(epoch);
      const result = publicStoredRequest(saved?.request);
      this._receiveQuotes.delete(quote.id);
      return held.peer && held.plan !== "plain" ? { ...result, peer: held.peer } : result;
    } catch (error) {
      if (error?.code === "WALLET_CHANGED") throw error;
      throw new WalletError(
        "The invoice was created, but its full request could not be saved. Check Activity before creating another request.",
        "REQUEST_SAVE_FAILED",
        error?.status,
      );
    }
    } finally {
      held.inFlight = false;
    }
  }
  async importReceiveRequest(uri, expectedPaymentHash) {
    const epoch = this._epoch;
    const record = await this._record();
    this._assertEpoch(epoch);
    const parsed = parsePayment(uri, { network: record.network, now: 0 });
    requires(
      parsed.kind === "onchain" && parsed.lightning?.kind === "bolt11",
      "Paste the original request containing both its Bitcoin address and Lightning invoice.",
      "INVALID_REQUEST",
    );
    const decoded = await this._post(
      "/invoice/decode",
      { bolt11: parsed.lightning.invoice },
      true,
    );
    this._assertEpoch(epoch);
    const hash = text(decoded.paymentHash).toLowerCase();
    requires(
      /^[a-f0-9]{64}$/.test(hash),
      "The original request has an invalid invoice.",
      "INVALID_REQUEST",
    );
    requires(
      expectedPaymentHash == null ||
        hash === text(expectedPaymentHash).toLowerCase(),
      "This request belongs to a different invoice. Paste the original request for this activity.",
      "REQUEST_MISMATCH",
    );
    const invoices = await this._get("/invoices");
    this._assertEpoch(epoch);
    requires(
      Array.isArray(invoices) &&
        invoices.some(
          (invoice) =>
            text(invoice.paymentHash).toLowerCase() === hash &&
            text(invoice.bolt11).toLowerCase() ===
              parsed.lightning.invoice.toLowerCase(),
        ),
      "This invoice was not issued by the selected wallet.",
      "REQUEST_NOT_OWNED",
    );
    const amount = amountOptional(decoded.amountSats);
    requires(
      parsed.amountSats == null || parsed.amountSats === amount,
      "The request and invoice amounts differ.",
      "AMOUNT_CONFLICT",
    );
    const request = {
      id: `import-${hash}`,
      uri: text(uri).trim(),
      address: parsed.address,
      bolt11: parsed.lightning.invoice,
      paymentHash: hash,
      amountSats: amount,
      description: boundedDescription(parsed.message || decoded.description),
      feeSats: 0,
      expiresAt:
        (Number(decoded.timestamp) + Number(decoded.expiry ?? 3600)) * 1000,
      warnings: [],
      demo: false,
    };
    const saved = await this._post("/receive/requests", { request });
    this._assertEpoch(epoch);
    const canonical = publicStoredRequest(saved?.request);
    this._receiveStatusCache.delete(hash);
    return canonical;
  }
  async _reconcileReceiveActivity({
    activity,
    savedRequests,
    payments,
    invoices,
    fundings = { receipts: new Map(), channels: [] },
    notes,
  }) {
    const epoch = this._epoch;
    let registryUnavailable = false;
    try {
      this._savedReceiveRequests = publicStoredRequests(savedRequests);
      this._receiveRegistryRead = true;
    } catch {
      registryUnavailable = true;
    }
    let anyUnavailable = registryUnavailable;
    const requests = this._savedReceiveRequests;
    const cache = this._receiveStatusCache;
    const now = this._now();
    for (const request of requests) {
      if (
        request.bitcoinTracking === "ambiguous" &&
        cache.get(request.paymentHash)?.status?.method === "bitcoin"
      )
        cache.delete(request.paymentHash);
      const paid = activity.find(
        (row) =>
          row.paymentHash === request.paymentHash &&
          row.kind === "received" &&
          row.status === "completed" &&
          !row.txid,
      );
      // A remembered receipt keeps the way it was paid: one paid by direct
      // funding went into the channel, not over Lightning.
      if (
        paid?.receiveStatus?.method === "direct-funding" &&
        paid.receiveStatus.phase === "completed"
      )
        cache.set(request.paymentHash, {
          checkedAt: now,
          status: { ...paid.receiveStatus, paymentHash: request.paymentHash },
        });
      else if (paid)
        cache.set(request.paymentHash, {
          checkedAt: now,
          status: {
            phase: "completed",
            receivedSats: paid.amountSats,
            confirmedSats: paid.amountSats,
            pendingSats: 0,
            method: "lightning",
            paymentHash: request.paymentHash,
            activityId: paid.id,
            txids: [],
          },
        });
    }
    // A request paid by direct funding settles no invoice and pays no address,
    // so its status comes from the engine's record of the payment and the
    // channels, both read with this refresh (wallet-core #38). It needs no
    // lookup of its own, and once completed it stays completed.
    for (const request of requests) {
      const previous = cache.get(request.paymentHash)?.status;
      // A deposit that can no longer confirm did not pay it after all.
      if (previous?.method === "direct-funding" && fundings.cancelled?.has(previous.fundingTxid)) {
        cache.delete(request.paymentHash);
        continue;
      }
      if (previous?.phase === "completed") continue;
      const receiptHash = fundingReceiptHash(request);
      // A splice the payer undid by spending its coin elsewhere: the request
      // was not paid after all, and its address is watched again.
      if (
        previous?.method === "direct-funding" &&
        receiptHash &&
        fundings.receipts?.get(receiptHash)?.status === "REVERTED"
      ) {
        cache.delete(request.paymentHash);
        continue;
      }
      const status = directFundingStatus(
        request,
        fundings.receipts,
        fundings.channels,
        fundings.cancelled,
      );
      if (status) cache.set(request.paymentHash, { checkedAt: now, status });
    }
    for (const request of requests) {
      if (
        request.bitcoinTracking === "lightning-only" &&
        !cache.has(request.paymentHash)
      )
        cache.set(request.paymentHash, {
          checkedAt: now,
          status: {
            phase: "waiting",
            receivedSats: 0,
            confirmedSats: 0,
            pendingSats: 0,
            method: "lightning",
            paymentHash: request.paymentHash,
            txids: [],
          },
        });
    }
    // A full wallet refresh checks at most two address histories concurrently.
    // Oldest observations rotate first; foreground request tracking stays fresh.
    const due = requests
      .filter((request) => {
        if (
          registryUnavailable ||
          request.bitcoinTracking === "ambiguous" ||
          request.bitcoinTracking === "lightning-only"
        )
          return false;
        const previous = cache.get(request.paymentHash);
        // A receipt settled over Lightning is final. No address history can
        // revise it, and a later coin on that address is its own receive.
        if (
          previous?.status?.method === "lightning" &&
          previous.status.phase === "completed"
        )
          return false;
        // Paid by direct funding: the read above keeps it current, and its
        // address was never what paid it. Unless the engine no longer lists
        // the payment, when the address is watched again (see below).
        const receiptHash = fundingReceiptHash(request);
        if (
          previous?.status?.method === "direct-funding" &&
          !(
            previous.status.phase !== "completed" &&
            fundings.receipts &&
            receiptHash &&
            !fundings.receipts.has(receiptHash)
          )
        )
          return false;
        const ttl = previous?.failed
          ? 60000
          : previous?.status?.phase === "completed"
          ? 300000
          : 30000;
        return !previous || now - previous.checkedAt >= ttl;
      })
      .sort(
        (a, b) =>
          (cache.get(a.paymentHash)?.checkedAt ?? 0) -
            (cache.get(b.paymentHash)?.checkedAt ?? 0) ||
          (b.createdAt ?? 0) - (a.createdAt ?? 0),
      )
      .slice(0, 2);
    await Promise.all(
      due.map(async (request) => {
        try {
          const status = await this._receiveStatusFor(
            request,
            payments,
            invoices,
            true,
            fundings,
          );
          this._assertEpoch(epoch);
          cache.set(request.paymentHash, { status, checkedAt: now });
        } catch {
          if (epoch === this._epoch)
            cache.set(request.paymentHash, {
              ...cache.get(request.paymentHash),
              failed: true,
              checkedAt: now,
            });
        }
      }),
    );
    this._assertEpoch(epoch);
    const replacements = new Map();
    const covered = new Map();
    for (const request of requests) {
      let existing = activity.find(
        (row) => row.paymentHash === request.paymentHash,
      );
      // Self-pay/outgoing records remain separate; never relabel them as income.
      // Nor units that have not come yet, or that their payer took back,
      // whatever the engine's record says.
      if (existing?.kind === "sent" || existing?.asset?.lost || (unitsKnown(existing) && existing.status !== "completed")) continue;
      const observation = cache.get(request.paymentHash);
      const status = observation?.status;
      const received = status && status.phase !== "waiting";
      const unavailable =
        !observation ||
        observation.failed ||
        registryUnavailable ||
        // A shared address cannot say which request a coin paid, but an invoice
        // or a direct-funding receipt names its request.
        (request.bitcoinTracking === "ambiguous" &&
          status?.method !== "lightning" &&
          status?.method !== "direct-funding");
      // Nothing else paid it, so what is left to show is the cancelled deposit.
      const deposit = received ? null : cancelledDepositRow({
        request, known: existing, cancelled: fundings.cancelled, receipt: fundings.receipts?.get(fundingReceiptHash(request)),
      });
      if (deposit) {
        replacements.set(request.paymentHash, { ...deposit, id: `payment:${request.paymentHash}`,
          reference: request.paymentHash, paymentHash: request.paymentHash, address: request.address, receiveRequest: request });
        continue;
      }
      // Something else did, and that row says nothing of the deposit.
      if (existing && isCancelledDeposit(existing)) existing = undefined;
      // A receipt the wallet already showed as complete stays complete when
      // this read and its lookup show less: a lookup that failed or has not
      // run yet since a relaunch, or an engine that forgot the payment.
      if (
        existing?.kind === "received" &&
        existing.status === "completed" &&
        status?.phase !== "completed"
      ) {
        const remembered = {
          ...existing,
          receiveRequest: request,
          ...(unavailable ? { receiveStatusUnavailable: true } : {}),
        };
        if (remembered.receiveStatusUnavailable) anyUnavailable = true;
        replacements.set(request.paymentHash, remembered);
        if (existing.receiveStatus?.method === "bitcoin")
          for (const tx of existing.receiveStatus.transactions ?? [])
            covered.set(tx.txid, (covered.get(tx.txid) || 0) + tx.amountSats);
        continue;
      }
      const row = {
        ...(existing || {}),
        id: existing?.id || `payment:${request.paymentHash}`,
        kind: received ? "received" : "request",
        title: received
          ? status.phase === "partial"
            ? "Partial payment received"
            : "Payment received"
          : "Payment request",
        description: request.description || existing?.description || "",
        amountSats: received ? status.receivedSats : request.amountSats ?? 0,
        feeSats: status?.method === "lightning" ? existing?.feeSats ?? 0 : 0,
        feeKnown:
          status?.method === "lightning" ? existing?.feeKnown ?? false : false,
        feeEstimated: false,
        status: received
          ? status.phase === "completed"
            ? "completed"
            : "pending"
          : request.expiresAt <= now
          ? "expired"
          : "pending",
        timestamp: existing?.timestamp || request.createdAt || 0,
        reference: request.paymentHash,
        paymentHash: request.paymentHash,
        address: request.address,
        receiveRequest: request,
        ...(status ? { receiveStatus: status } : {}),
        ...(status?.txid ? { txid: status.txid } : {}),
        ...(unavailable ? { receiveStatusUnavailable: true } : {}),
      };
      if (row.receiveStatusUnavailable) anyUnavailable = true;
      replacements.set(request.paymentHash, row);
      if (status?.method === "bitcoin")
        for (const tx of status.transactions ?? [])
          covered.set(tx.txid, (covered.get(tx.txid) || 0) + tx.amountSats);
    }
    // A request paid twice, by direct funding and some other way (two payers
    // on one QR): it shows one receipt, and the direct-funding payment keeps a
    // row of its own, so the money it brought stays in history.
    const ledger = this._ledgers.get(this.connection.walletId);
    const extras = [];
    for (const request of requests) {
      const shown = replacements.get(request.paymentHash);
      if (!shown || shown.receiveStatus?.method === "direct-funding") continue;
      const remembered = ledger?.get(`payment:${request.paymentHash}`);
      const deposit = cancelledDepositRow({
        request, known: remembered, cancelled: fundings.cancelled, receipt: fundings.receipts?.get(fundingReceiptHash(request)),
      });
      if (deposit) {
        const id = `funding:${deposit.receiveStatus.fundingTxid}`;
        if (!activity.some((row) => row.id === id)) extras.push({ ...deposit, id, reference: id });
        continue;
      }
      const funded =
        remembered?.receiveStatus?.method === "direct-funding" &&
        remembered.receiveStatus.phase === "completed"
          ? remembered.receiveStatus
          : directFundingStatus(request, fundings.receipts, fundings.channels, fundings.cancelled);
      if (funded?.phase !== "completed" || !funded.fundingTxid) continue;
      const id = `funding:${funded.fundingTxid}`;
      if (activity.some((row) => row.id === id)) continue;
      const receipt = fundings.receipts?.get(fundingReceiptHash(request));
      extras.push({
        id,
        kind: "received",
        title: "Payment received",
        description: request.description || "",
        amountSats: funded.receivedSats,
        feeSats: 0,
        feeKnown: false,
        feeEstimated: false,
        status: "completed",
        timestamp:
          (remembered?.receiveStatus?.method === "direct-funding" &&
            remembered.timestamp) ||
          receipt?.paidAt ||
          now,
        // Not the bare txid an on-chain row carries, which would take this
        // row's place when the ledger is restored.
        reference: id,
        receiveStatus: { ...funded, paymentHash: request.paymentHash },
      });
    }
    const result = activity
      .filter((row) => !replacements.has(row.paymentHash))
      .flatMap((row) => {
        if (row.kind !== "received" || !row.txid || !covered.has(row.txid))
          return [row];
        const remainder = row.amountSats - covered.get(row.txid);
        // A batch can also pay other wallet addresses. Keep that unlinked value
        // instead of duplicating all the already-attributed request outputs.
        return remainder > 0 ? [{ ...row, amountSats: remainder }] : [];
      });
    if (anyUnavailable)
      notes.push(
        "Some receive requests are still being checked. Their last known status is shown.",
      );
    return [...result, ...replacements.values(), ...extras];
  }
  /**
   * The engine's direct-funding payments received, by receipt hash, or null
   * when they could not be read (wallet-core #38). An engine older than the
   * route answers NOT_FOUND, which is no payments, and is asked again only
   * after ten minutes or once the wallet changes, so an engine upgraded
   * under an open client is still picked up.
   */
  async _directFundingReceived() {
    const epoch = this._epoch;
    const missing = this._fundingRouteMissing;
    if (missing?.epoch === epoch && this._now() - missing.at < 600000)
      return new Map();
    try {
      return directFundingReceipts(await this._get("/direct-funding/received"));
    } catch (error) {
      if (error?.code !== "NOT_FOUND") return null;
      if (epoch === this._epoch)
        this._fundingRouteMissing = { epoch, at: this._now() };
      return new Map();
    }
  }
  /** How a request in units stands. The module says it, and Activity once the module has dropped the request. */
  async _unitsStatus({ paymentHash: hash, unit, amountSats, demo }) {
    const epoch = this._epoch;
    const { walletId } = this.connection;
    const paymentHash = text(hash).toLowerCase();
    requires(!demo && HASH.test(paymentHash) && readAsset(unit),
      "Check the original receive request before tracking this payment.", "INVALID_REQUEST");
    let read;
    try {
      read = readRequest(await this._asset(`/receive?paymentHash=${paymentHash}`, { walletId }), paymentHash);
    } catch (error) {
      if (!unknownToModule(error)) throw error;
      const { asset } = (await this._ledgerFor(walletId)).get(`payment:${paymentHash}`) ?? {};
      requires(asset, "This wallet knows no such request.", "NOT_FOUND");
      read = { phase: asset.lost ? "lost" : "paid", units: asset.units };
    }
    this._assertEpoch(epoch);
    requires(read, assetMessage("INVALID_RESPONSE"), "INVALID_RESPONSE");
    return requestStatus({ paymentHash, unit, amountSats }, read);
  }
  async getReceiveStatus(request) {
    if (request?.unit) return this._unitsStatus(request);
    const epoch = this._epoch;
    const [payments, invoices] = await Promise.all([
      this._get("/payments"),
      this._get("/invoices"),
      this._ledgerFor(this.connection.walletId),
    ]);
    this._assertEpoch(epoch);
    const status = await this._receiveStatusFor(request, payments, invoices);
    this._assertEpoch(epoch);
    this._receiveStatusCache.set(request.paymentHash.toLowerCase(), {
      status,
      checkedAt: this._now(),
    });
    return status;
  }
  async _receiveStatusFor(
    request,
    payments,
    invoices,
    registered = false,
    fundings = null,
  ) {
    const epoch = this._epoch;
    const lightningOnly = request?.bitcoinTracking === "lightning-only";
    const parsed = parsePayment(request?.address);
    const paymentHash = text(request?.paymentHash).toLowerCase();
    requires(
      !request?.demo &&
        (lightningOnly
          ? !request.address &&
            parsePayment(request.uri, { now: 0 }).kind === "bolt11"
          : parsed.kind === "onchain") &&
        /^[a-f0-9]{64}$/.test(paymentHash),
      "Check the original receive request before tracking this payment.",
      "INVALID_REQUEST",
    );
    const amount = amountOptional(request.amountSats);
    const address = parsed.address;
    this._assertEpoch(epoch);
    requires(
      !this._closed,
      "Unlock your local wallet before continuing.",
      "ENGINE_CLOSED",
    );
    requires(
      Array.isArray(payments) && Array.isArray(invoices),
      "The wallet returned incomplete receive tracking details.",
      "INVALID_RESPONSE",
    );
    const matchesHash = (entry) =>
      text(entry?.paymentHash).toLowerCase() === paymentHash;
    const remembered = [
      ...(this._ledgers.get(this.connection.walletId)?.values() ?? []),
    ].filter(
      (entry) =>
        entry.kind === "received" &&
        entry.status === "completed" &&
        !entry.txid &&
        text(entry.paymentHash).toLowerCase() === paymentHash,
    );
    const lightning = mergeActivity(
      {
        payments: payments
          .filter(matchesHash)
          .map((entry) => ({ ...entry, paymentHash })),
        invoices: invoices
          .filter(matchesHash)
          .map((entry) => ({ ...entry, paymentHash })),
      },
      this._now(),
    ).find(
      (entry) => entry.kind === "received" && entry.status === "completed",
    ) ||
      // A receipt the wallet already showed as settled over Lightning stays
      // settled when the engine's lists no longer carry the payment.
      remembered.find(
        (entry) => entry.receiveStatus?.method !== "direct-funding",
      );
    // A settled invoice proves fulfillment even when JIT fees make its actual
    // receipt smaller than the requested face amount. Never infer this from a
    // same-amount payment, an issued invoice, or a pending incoming HTLC.
    if (lightning)
      return {
        phase: "completed",
        receivedSats: lightning.amountSats,
        confirmedSats: lightning.amountSats,
        pendingSats: 0,
        method: "lightning",
        paymentHash,
        activityId: lightning.id,
        txids: [],
      };
    if (lightningOnly)
      return {
        phase: "waiting",
        receivedSats: 0,
        confirmedSats: 0,
        pendingSats: 0,
        method: "lightning",
        paymentHash,
        txids: [],
      };
    // A payer may fund this wallet's channel instead, which settles no invoice
    // and pays no address (wallet-core #38). Asked before the address, which
    // that payment never touched, and whatever the address is shared with.
    const receiptHash = fundingReceiptHash(request);
    if (receiptHash) {
      const known = remembered.find(
        (entry) =>
          entry.receiveStatus?.method === "direct-funding" &&
          entry.receiveStatus.phase === "completed" &&
          !fundings?.cancelled?.has(entry.receiveStatus.fundingTxid),
      );
      if (known) return { ...known.receiveStatus, paymentHash };
      // What this wallet last showed: a read that fails keeps it, and one
      // completed is final, saved to the ledger or not yet.
      const cached = this._receiveStatusCache.get(paymentHash)?.status;
      const shown = cached?.method === "direct-funding" ? cached : null;
      if (shown?.phase === "completed") return { ...shown, paymentHash };
      let funded = null;
      let receipts = fundings?.receipts;
      if (fundings) {
        funded = directFundingStatus(
          request,
          fundings.receipts,
          fundings.channels,
          fundings.cancelled,
        );
      } else if (cached?.phase !== "completed") {
        // A request settled some other way needs no read here. Otherwise the
        // channels are read only for a payment the engine has a record of.
        const received = await this._directFundingReceived();
        this._assertEpoch(epoch);
        receipts = received;
        if (!received && shown) return { ...shown, paymentHash };
        if (received?.get(receiptHash)?.status === "PAID") {
          const channels = await this._get("/channels").catch(() => null);
          this._assertEpoch(epoch);
          if (!channels && shown) return { ...shown, paymentHash };
          funded = directFundingStatus(request, received, channels ?? [], cancelledDeposits({
            channels: channels ?? [], receipts: received, rows: this._ledgers.get(this.connection.walletId)?.values() ?? [],
          }));
        }
      }
      if (funded) return funded;
      // A pending payment the engine no longer lists, read without error:
      // what became of it is not known, so it stands, but the address is
      // watched again and a payment to it takes its place. Read with no
      // receipts, so this is not asked again. A shared address cannot say
      // which request a coin paid, so there it simply stands.
      if (shown && receipts && !receipts.has(receiptHash)) {
        if (request.bitcoinTracking === "ambiguous")
          return { ...shown, paymentHash };
        const viaAddress = await this._receiveStatusFor(
          request,
          payments,
          invoices,
          registered,
          { receipts: null, channels: [] },
        );
        return viaAddress.phase === "waiting"
          ? { ...shown, paymentHash }
          : viaAddress;
      }
    }
    if (!registered) {
      // Another client can register a second invoice using an old host's
      // reused address. Never rely on the QR's original uniqueness flag.
      const registry = publicStoredRequests(
        await this._get("/receive/requests"),
      );
      this._assertEpoch(epoch);
      const known = registry.find((entry) => entry.paymentHash === paymentHash);
      requires(
        !known || known.address === address,
        "The saved request has a different Bitcoin address.",
        "REQUEST_MISMATCH",
      );
      requires(
        !registry.some(
          (entry) =>
            entry.address === address &&
            (entry.bitcoinTracking === "ambiguous" ||
              entry.paymentHash !== paymentHash),
        ),
        "This Bitcoin address was used for more than one request. Its Bitcoin payments cannot be assigned to a specific request; check Bitcoin Activity. Lightning payments are still tracked by invoice.",
        "AMBIGUOUS_RECEIVE_ADDRESS",
      );
    }
    requires(
      request.bitcoinTracking !== "ambiguous",
      "This Bitcoin address was used for more than one request. Its Bitcoin payments cannot be assigned to a specific request; check Bitcoin Activity. Lightning payments are still tracked by invoice.",
      "AMBIGUOUS_RECEIVE_ADDRESS",
    );
    // A settled Lightning payment must not wait for a separate Electrum read.
    const receipt = await this._get(
      `/receive/onchain?address=${encodeURIComponent(address)}`,
    );
    this._assertEpoch(epoch);
    requires(
      !this._closed,
      "Unlock your local wallet before continuing.",
      "ENGINE_CLOSED",
    );
    requires(
      receipt?.address === address && Array.isArray(receipt.transactions),
      "The wallet returned incomplete address receipt details.",
      "INVALID_RESPONSE",
    );
    const transactions = new Map();
    for (const tx of receipt.transactions) {
      const txid = text(tx?.txid).toLowerCase();
      requires(
        /^[a-f0-9]{64}$/.test(txid) && typeof tx?.confirmed === "boolean",
        "The wallet returned invalid address receipt details.",
        "INVALID_RESPONSE",
      );
      const amountSats = integerField(tx.amountSats, "address receipt amount");
      const previous = transactions.get(txid);
      requires(
        !previous ||
          (previous.amountSats === amountSats &&
            previous.confirmed === tx.confirmed),
        "The wallet returned conflicting address receipt details.",
        "INVALID_RESPONSE",
      );
      transactions.set(txid, { txid, amountSats, confirmed: tx.confirmed });
    }
    let receivedSats = 0;
    let confirmedSats = 0;
    for (const tx of transactions.values()) {
      receivedSats = integerField(
        receivedSats + tx.amountSats,
        "received total",
      );
      if (tx.confirmed)
        confirmedSats = integerField(
          confirmedSats + tx.amountSats,
          "confirmed receipt total",
        );
    }
    const txids = [...transactions.values()]
      .filter((tx) => tx.amountSats > 0)
      .map((tx) => tx.txid)
      .sort();
    const phase =
      receivedSats === 0
        ? "waiting"
        : amount != null && receivedSats < amount
        ? "partial"
        : confirmedSats >= (amount ?? receivedSats)
        ? "completed"
        : "pending";
    return {
      phase,
      receivedSats,
      confirmedSats,
      pendingSats: receivedSats - confirmedSats,
      transactions: [...transactions.values()].filter(
        (tx) => tx.amountSats > 0,
      ),
      txids,
      ...(txids.length
        ? {
            method: "bitcoin",
            txid: txids[0],
            activityId: `transaction:${txids[0]}`,
          }
        : {}),
    };
  }
  async updatePrimary(uri, fallbackUri) {
    const epoch = this._epoch;
    const primaryUri = validatePrimaryUri(uri);
    const primaryFallbackUri = validatePrimaryFallback(primaryUri, fallbackUri);
    const rec = await this._record();
    this._assertEpoch(epoch);
    const result = await this._request(
      `/api/wallets/${encodeURIComponent(rec.id)}`,
      "PATCH",
      {
        lfbw: {
          enabled: true,
          primaryUri,
          primaryFallbackUri,
          trusted: true,
          initialChannelSats: 0,
        },
        ...(primaryUri.includes(".onion:") || primaryFallbackUri
          ? { tor: true }
          : {}),
      },
    );
    this._sendReviews.clear();
    this._receiveQuotes.clear();
    this._conversionReviews.clear();
    return publicWallet(result);
  }
  async retrySetup() {
    await this._request(this._managerWalletPath("/lfbw/setup"), "POST", {});
  }
  async _requirePrimariesAvailable() {
    const config = await this._hostConfig();
    requires(
      config?.primariesAvailable === true,
      "This wallet keeps one primary node. Update the wallet engine to rank several.",
      "PRIMARIES_UNAVAILABLE",
    );
  }
  /**
   * The ranked primaries policy (coreyphillips/beignet#1924): the engine's
   * list with each primary's figures and receive order, merged with what the
   * record and the peer list know of it. A stopped engine answers from the
   * record's mirror alone, nothing connected.
   */
  async listPrimaries() {
    const epoch = this._epoch;
    await this._requirePrimariesAvailable();
    const rec = await this._record();
    const [peers, offline] = await Promise.all([
      this._get("/peers").catch(() => null),
      this._get("/receive/offline").catch(() => null),
    ]);
    const policy = await this._primariesPolicy(rec, peers, offline, { force: true });
    this._assertEpoch(epoch);
    requires(policy, "The wallet did not return its primaries.", "PRIMARIES_UNAVAILABLE");
    return policy;
  }
  /**
   * The assets this wallet can switch to, as its primary offers them. Two
   * assets can share a name, so only an ID says which one is meant.
   */
  async listAssets() {
    const epoch = this._epoch;
    await this._requireAssets();
    const answer = await this._asset("/assets");
    this._assertEpoch(epoch);
    requires(Array.isArray(answer) || Array.isArray(answer?.assets), assetMessage("INVALID_RESPONSE"), "INVALID_RESPONSE");
    const assets = new Map();
    for (const unit of listOf(answer, "assets").map(readAsset))
      if (unit && !assets.has(unit.assetId)) {
        assets.set(unit.assetId, unit);
        learnAsset(unit, this._knownAssets);
      }
    return [...assets.values()];
  }
  /** Refuses a wallet whose engine has no asset module, before anything is asked of one. */
  async _requireAssets() {
    const epoch = this._epoch;
    const rec = await this._record();
    this._assertEpoch(epoch);
    requires(rec.assets === true, assetMessage("ASSETS_UNAVAILABLE"), "ASSETS_UNAVAILABLE");
  }
  /** Whether the wallet can switch now, to bitcoin with null or to an asset by its ID, and what stops it. */
  async canConvert(to) {
    const target = switchTarget(to);
    const epoch = this._epoch;
    await this._requireAssets();
    const check = readCheck(await this._asset(`/switch?to=${target ?? "bitcoin"}`), this._now());
    this._assertEpoch(epoch);
    requires(check, assetMessage("INVALID_RESPONSE"), "INVALID_RESPONSE");
    return check;
  }
  /**
   * The price of a switch, as the review that `convert` takes. A fee above a
   * tenth of the amount can be refused with SWITCH_FEE_HIGH. Asked again with
   * the `satPerVbyte` of that error, the switch has its price.
   */
  async quoteConversion({ to, satPerVbyte } = {}) {
    const target = switchTarget(to);
    const epoch = this._epoch;
    await this._requireAssets();
    const answer = await this._asset("/switch/quote", {
      body: { to: target ?? "bitcoin", ...(satPerVbyte == null ? {} : { satPerVbyte }) }, readOnly: true,
    });
    this._assertEpoch(epoch);
    const review = readQuote(answer, target);
    requires(review, assetMessage("INVALID_RESPONSE"), "INVALID_RESPONSE");
    requires(this._isGood(review, answer.until), assetMessage("QUOTE_EXPIRED"), "QUOTE_EXPIRED");
    for (const side of ["gives", "getsAbout"]) review[side] = nameAsset(review[side], this._knownAssets);
    // The module gives a price again while it is good. By the clock here it has
    // another end each time, since no two answers take as long.
    const ends = [...(this._conversionReviews.get(review.id)?.ends ?? []), review.expiresAt];
    this._conversionReviews.set(review.id, { walletId: this.connection.walletId, review: clone(review), until: answer.until, ends });
    return review;
  }
  /**
   * Starts the reviewed switch, once. The review's ID is the quote's own: it is
   * the key of the request and what the switch is found by when the answer is
   * lost. An error says that no switch by that ID started, or still can.
   * Whatever may have started is answered, as `uncertain` where nobody can tell
   * yet.
   */
  async convert(review) {
    const { walletId } = this.connection;
    // One at a time: a second could be refused while the first begins the same switch.
    requireNoSwitch(this._switchStarts.has(walletId));
    const held = this._conversionReviews.get(review?.id);
    const usable = held?.walletId === walletId && this._isGood(held.review, held.until);
    // A review that was sent before is answered with its switch: an error would say that none started.
    const sent = this._knownSwitch(walletId, review?.id);
    if (!usable && sent) return clone(sent.conversion);
    requires(held?.walletId === walletId, "Ask for the price of this switch again before you start it.", "INVALID_REVIEW");
    const { expiresAt } = held.review;
    requires(held.ends.includes(review.expiresAt) && JSON.stringify({ ...review, expiresAt }) === JSON.stringify(held.review),
      "The switch changed. Review it again before you start it.", "REVIEW_CHANGED");
    requires(usable, assetMessage("QUOTE_EXPIRED"), "QUOTE_EXPIRED");
    this._switchStarts.add(walletId);
    try {
      // Nor does another one take the place of a switch that runs, or may.
      requireNoSwitch(await this._switchRuns(walletId, review.id));
      // Another wallet or primary may have been chosen meanwhile.
      requires(this._conversionReviews.get(review.id) === held,
        "Ask for the price of this switch again before you start it.", "INVALID_REVIEW");
      this._conversionReviews.delete(review.id);
      return await this._startSwitch(walletId, held);
    } finally {
      this._switchStarts.delete(walletId);
    }
  }
  async _startSwitch(walletId, { review: { id, gives, getsAbout: gets, feeSats, feeFromBalanceSats }, until }) {
    const reviewed = { id, phase: "uncertain", gives, gets, feeSats, feeFromBalanceSats };
    // A quote that was not used can come again. How its last start ended says
    // nothing about this one.
    if (this._knownSwitch(walletId, id)?.conversion.phase === "returned") this._switches.delete(walletId);
    const ask = async (path, options) =>
      this._hearSwitch(walletId, fillConversion(await this._askSwitch(walletId, id, path, options), reviewed));
    try {
      return await ask("/switch/start", {
        // Not every transport carries a header. The module takes the ID from
        // the body as well, and starts a quote once.
        body: { quoteId: id },
        headers: { "X-Idempotency-Key": id },
      });
    } catch (problem) {
      // A refusal is no word on an earlier start of the same quote.
      const before = this._knownSwitch(walletId, id);
      if (!before && knownRefusal(problem)) throw problem;
      try {
        return await ask();
      } catch (error) {
        // The module writes a switch down before it starts it, so after its own
        // refusal one it does not know never began. After any other error the
        // request may still be on its way.
        if (!before && problem.refused && unknownToModule(error)) throw problem;
        const known = this._knownSwitch(walletId, id);
        // A snapshot may have heard of it meanwhile.
        if (known && !known.mayStartUntil) return clone(known.conversion);
        const conversion = readConversion({ ...reviewed, reason: problem.refused ? problem.code : undefined });
        const mayStartUntil = until + START_MARGIN_MS;
        this._switches.set(walletId, { at: known?.at ?? this._now(), mayStartUntil, conversion: clone(conversion) });
        return conversion;
      }
    }
  }
  /** A switch by the ID of its review: how it stands now. */
  async getConversion(id) {
    requires(idOrNull(id), "Choose a switch by its ID.", "INVALID_PARAMS");
    const epoch = this._epoch;
    await this._requireAssets();
    try {
      const conversion = await this._findSwitch(this.connection.walletId, id);
      this._assertEpoch(epoch);
      return conversion;
    } catch (error) {
      throw unknownToModule(error) ? new WalletError("This wallet knows no such switch.", error.code, error.status) : error;
    }
  }
  async _writePrimaries(path, body) {
    const epoch = this._epoch;
    await this._requirePrimariesAvailable();
    await this._record();
    this._assertEpoch(epoch);
    await this._post(path, body);
    this._assertEpoch(epoch);
    // A quote or review priced against the old list no longer holds.
    this._sendReviews.clear();
    this._receiveQuotes.clear();
    this._conversionReviews.clear();
    return this.listPrimaries();
  }
  /** Rank a primary: by its URI, with an optional same-key onion fallback for an Iroh one, at `rank` (default last). */
  async addPrimary({ uri, fallbackUri, rank } = {}) {
    const primaryUri = validatePrimaryUri(uri);
    const primaryFallbackUri = validatePrimaryFallback(primaryUri, fallbackUri);
    requires(
      rank === undefined || rank === null || (Number.isSafeInteger(rank) && rank >= 1),
      "Choose a rank of 1 or more.",
      "INVALID_PARAMS",
    );
    const parsed = parsePrimaryUri(primaryUri);
    return this._writePrimaries("/primaries/add", {
      pubkey: parsed.pubkey,
      ...(parsed.transport ? { uri: parsed.uri } : { host: parsed.host, port: parsed.port }),
      ...(primaryFallbackUri ? { fallbackUri: primaryFallbackUri } : {}),
      trusted: true,
      ...(rank ? { rank } : {}),
    });
  }
  /** Drop a primary from the ranking. Its channels and funds stay. */
  async removePrimary(pubkey) {
    return this._writePrimaries("/primaries/remove", { pubkey: validatePubkey(pubkey) });
  }
  /** Re-rank: every primary once, highest rank first. */
  async reorderPrimaries(pubkeys) {
    requires(Array.isArray(pubkeys) && pubkeys.length > 0, "Name every primary node once, highest rank first.", "INVALID_PARAMS");
    const order = pubkeys.map(validatePubkey);
    requires(new Set(order).size === order.length, "Name every primary node once, highest rank first.", "INVALID_PARAMS");
    return this._writePrimaries("/primaries/reorder", { order });
  }
  /** The soft fill target in whole sats, or null for none (the first-ranked primary always takes the receive). */
  async setPrimariesThreshold(sats) {
    requires(
      sats === null || (Number.isSafeInteger(sats) && sats >= 0),
      "Enter a whole number of sats for the fill target, or clear it.",
      "INVALID_THRESHOLD",
    );
    return this._writePrimaries("/primaries/threshold", { fillThresholdSat: sats });
  }
}

// Preview runs wholly in memory and never touches a transport or real wallet.
// The preview's fee estimates, whole sats per virtual byte, and the weight
// of its splice: about 117 vB, so 350 sats at the preview's normal rate.
const DEMO_FEE_RATES = { fast: 4, normal: 3, slow: 2, minimum: 1 };
const DEMO_SPLICE_WEIGHT = 466;
/** What the preview can receive in bitcoin. */
const DEMO_RECEIVABLE_SATS = 715350;
export class DemoWalletClient {
  /**
   * `unit` previews a wallet that can hold assets: one of DEMO_ASSETS by its
   * ID, or null for bitcoin. Left out, the preview knows no assets. A switch
   * and a request in units go through their phases by the clock `now`, and end as
   * `switchEnds` and `receiveEnds` say. `sendEnds` says how a payment in units ends.
   */
  constructor({ unit, now = () => Date.now(), switchEnds = "done", sendEnds = "paid", receiveEnds = "paid" } = {}) {
    requires(demoEnds(switchEnds), "Choose a way for the preview's switch to end.", "INVALID_PARAMS");
    requires(DEMO_SEND_ENDS.has(sendEnds) && DEMO_RECEIVE_ENDS.has(receiveEnds),
      "Choose a way for the preview's payments to end.", "INVALID_PARAMS");
    this.demo = true;
    this._now = now;
    this._switchEnds = switchEnds;
    this._sendEnds = sendEnds;
    this._receiveEnds = receiveEnds;
    this._switch = null;
    // The requests in units and how each stands.
    this._requests = [];
    this.connection = { url: "demo:", token: "", walletId: "demo-wallet" };
    this.wallet = {
      id: "demo-wallet",
      name: "Everyday wallet",
      network: "mainnet",
      status: "running",
      lfbw: {
        enabled: true,
        setup: "ready",
        primaryUri: DEFAULT_PRIMARY_URI,
        primaryPubkey: DEFAULT_PRIMARY_URI.split("@")[0],
        primaries: [
          {
            pubkey: DEFAULT_PRIMARY_URI.split("@")[0],
            uri: DEFAULT_PRIMARY_URI,
            trusted: true,
            setup: "ready",
            connected: true,
          },
        ],
        primariesThresholdSat: null,
        retainedPeers: [],
      },
    };
    this._balance = 284650;
    this._looseBalance = 50000;
    this._drains = new Map();
    this._sendReviews = new Map();
    this._receiveQuotes = new Map();
    this._conversionReviews = new Map();
    this._activity = [
      {
        id: "demo-1",
        kind: "received",
        title: "Payment received",
        description: "Friday funds",
        amountSats: 150000,
        feeSats: 0,
        status: "completed",
        timestamp: this._now() - 3600000,
        reference: "demo-received-1",
      },
      {
        id: "demo-2",
        kind: "sent",
        title: "Payment sent",
        description: "Morning coffee",
        amountSats: 4200,
        feeSats: 2,
        status: "completed",
        timestamp: this._now() - 86400000,
        reference: "demo-sent-2",
      },
      {
        id: "demo-3",
        kind: "received",
        title: "Bitcoin received",
        description: "Savings top-up",
        amountSats: 50000,
        feeSats: 0,
        status: "pending",
        timestamp: this._now() - 172800000,
        reference: "demo-received-3",
      },
      {
        id: "demo-4",
        kind: "sent",
        title: "Payment sent",
        description: "Lunch with Alex",
        amountSats: 18450,
        feeSats: 4,
        status: "completed",
        timestamp: this._now() - 259200000,
        reference: "demo-sent-4",
      },
    ];
    if (unit !== undefined) this._previewAssets(unit);
  }
  _previewAssets(assetId) {
    this._unit = assetId === null ? null : DEMO_ASSETS.find((asset) => asset.assetId === assetId);
    requires(this._unit !== undefined, "Choose one of the preview's assets.", "INVALID_PARAMS");
    this.wallet.assets = true;
    if (!this._unit) return;
    const { balance, rows } = demoHolding(this._unit, this._now());
    this._assetBalance = balance;
    this._balance = 0;
    this._looseBalance = 0;
    const bought = rows[rows.length - 1].timestamp;
    this._activity = [...rows, ...this._activity.filter((row) => row.timestamp < bought)];
  }
  async listAssets() {
    this._requireAssets();
    return clone(DEMO_ASSETS);
  }
  _requireAssets() {
    requires(this.wallet.assets, assetMessage("ASSETS_UNAVAILABLE"), "ASSETS_UNAVAILABLE");
  }
  /** The preview's price of a switch, or the code of what stops it. */
  _priceSwitch(to) {
    this._requireAssets();
    const target = switchTarget(to);
    const unit = target && DEMO_ASSETS.find((asset) => asset.assetId === target);
    requires(unit !== undefined, "Choose one of the preview's assets.", "INVALID_PARAMS");
    if (this._moveSwitch()) return "SWITCH_IN_PROGRESS";
    const held = this._unit ? { unit: this._unit, units: this._assetBalance.totalUnits } : { sats: this._balance };
    if (target === (held.unit?.assetId ?? null)) return "SWITCH_NOTHING";
    if (unit && held.unit) return "SWITCH_NOT_OFFERED";
    return demoQuote(uid(), held, unit, this._now()) ?? "SWITCH_NOTHING";
  }
  async canConvert(to) {
    const priced = this._priceSwitch(to);
    return readCheck(typeof priced === "string" ? { can: false, reason: priced } : { can: true });
  }
  async quoteConversion({ to } = {}) {
    const review = this._priceSwitch(to);
    requires(typeof review !== "string", assetMessage(review), review);
    this._conversionReviews.set(review.id, clone(review));
    return review;
  }
  async convert(review) {
    const held = this._conversionReviews.get(review?.id);
    if (!held && this._activity.some(({ id }) => id === `switch:${review?.id}`)) return this.getConversion(review.id);
    requires(held, "Ask for the price of this switch again before you start it.", "INVALID_REVIEW");
    requires(JSON.stringify(review) === JSON.stringify(held),
      "The switch changed. Review it again before you start it.", "REVIEW_CHANGED");
    requires(held.expiresAt > this._now(), assetMessage("QUOTE_EXPIRED"), "QUOTE_EXPIRED");
    // What was reviewed against the old balance goes with it.
    this._sendReviews.clear();
    this._receiveQuotes.clear();
    this._conversionReviews.clear();
    const txid = Array.from({ length: 64 }, () => Math.floor(Math.random() * 16).toString(16)).join("");
    this._switch = { review: held, ends: this._switchEnds, txid, at: this._now() };
    return clone(this._moveSwitch());
  }
  async getConversion(id) {
    this._requireAssets();
    this._moveSwitch();
    const row = this._activity.find((entry) => entry.id === `switch:${id}`);
    requires(row, "This wallet knows no such switch.", "NOT_FOUND");
    return clone(row.conversion);
  }
  _requireNoSwitch() {
    requires(!this._moveSwitch(), assetMessage("SWITCH_IN_PROGRESS"), "SWITCH_IN_PROGRESS");
  }
  /** Brings the preview up to its clock, and answers its switch. Null once that has ended: the wallet then holds what it got. */
  _moveSwitch() {
    if (!this._switch) {
      this._moveRequests();
      return null;
    }
    const conversion = demoSwitch(this._switch, this._now());
    const row = switchRow(conversion);
    const index = this._activity.findIndex(({ id }) => id === row.id);
    if (index < 0) this._activity.unshift(row);
    else this._activity[index] = row;
    if (isUnderWay(conversion)) return conversion;
    if (conversion.phase === "done") {
      const { unit, units, sats } = conversion.gets;
      this._unit = unit;
      this._assetBalance = unit ? demoBalance(units, this._switch.review.receiveUnits) : undefined;
      this._balance = unit ? 0 : sats;
    }
    this._switch = null;
    return null;
  }
  _moveRequests() {
    for (const request of this._requests) {
      const { receiveRequest: { unit, units }, phase: before } = request;
      // Once the wallet holds another unit nobody can pay it, or take it back.
      const held = this._unit?.assetId === unit.assetId;
      if (before === "expired" || (!held && before !== "waiting")) continue;
      const unpaid = demoRequest({ ...request, ends: "expired" }, this._now());
      let phase = held ? demoRequest(request, this._now()) : unpaid;
      const [was, is] = [before, phase].map((at) => at === "paid");
      if (was !== is && !this._moveUnits(is ? BigInt(units) : -BigInt(units))) {
        if (was) continue;
        phase = unpaid;
      }
      request.phase = phase;
      this._showRequest(request);
    }
  }
  /** Moves units into the preview's channel, or out of it, as far as each side has them. */
  _moveUnits(units) {
    const total = BigInt(this._assetBalance.totalUnits) + units;
    const room = BigInt(this._assetBalance.receivableUnits) - units;
    if (total < 0n || room < 0n) return false;
    this._assetBalance = demoBalance(String(total), String(room));
    return true;
  }
  _showRequest({ receiveRequest, phase }) {
    const { paymentHash, description, amountSats, createdAt, unit, units } = receiveRequest;
    const lost = phase === "lost";
    const row = demoRow({
      id: `payment:${paymentHash}`, kind: phase === "paid" || lost ? "received" : "request", status: paymentStatus(phase),
      description, amountSats, timestamp: createdAt, paymentHash, receiveRequest,
      asset: { unit, units, feeUnits: "0", ...(lost ? { lost } : {}) },
    });
    const index = this._activity.findIndex(({ id }) => id === row.id);
    if (index < 0) this._activity.unshift(row);
    else this._activity[index] = row;
  }
  async getConfig() {
    return {
      defaultNetwork: "mainnet",
      defaultElectrum: null,
      hasDefaultElectrum: false,
      supportedNetworks: ["mainnet", "testnet", "regtest"],
      electrumPresets: [],
      torAvailable: true,
      lfbwAvailable: true,
      drainAvailable: true,
      jitQuoteAvailable: true,
      recoveryAvailable: true,
      primariesAvailable: true,
      channelSendAvailable: true,
    };
  }
  /**
   * The preview's ranked primaries as a policy: the first entry holds the
   * preview balance and is the receive target under the engine's rule (the
   * first below the fill threshold in rank order, else the lowest balance).
   */
  _policy() {
    const entries = this.wallet.lfbw.primaries;
    const threshold = this.wallet.lfbw.primariesThresholdSat;
    const balanceOf = (index) => (index === 0 ? this._balance : 0);
    const order = entries
      .map((entry, index) => ({ index, balanceSat: balanceOf(index), below: threshold === null || balanceOf(index) < threshold }))
      .sort((a, b) => (a.below !== b.below ? (a.below ? -1 : 1) : a.below ? a.index - b.index : a.balanceSat - b.balanceSat || a.index - b.index));
    const position = new Map(order.map((o, at) => [o.index, at]));
    const primaries = entries.map((entry, index) => ({
      pubkey: entry.pubkey,
      rank: index + 1,
      uri: entry.uri,
      fallbackUri: entry.fallbackUri ?? null,
      connected: true,
      setup: "ready",
      trusted: true,
      balanceSat: balanceOf(index),
      channelCount: index === 0 ? 1 : 0,
      belowThreshold: order[position.get(index)].below,
      isReceiveTarget: position.get(index) === 0,
      selectionOrder: position.get(index) + 1,
      offlineReceiveAvailable: index === 0,
    }));
    return {
      thresholdSat: threshold,
      receiveTarget: primaries.find((p) => p.isReceiveTarget)?.pubkey ?? null,
      primaries,
    };
  }
  _syncPrimaryMirror() {
    const first = this.wallet.lfbw.primaries[0];
    this.wallet.lfbw.primaryUri = first ? first.uri : null;
    this.wallet.lfbw.primaryFallbackUri = first ? first.fallbackUri : undefined;
    this.wallet.lfbw.primaryPubkey = first ? first.pubkey : null;
  }
  async listPrimaries() {
    return this._policy();
  }
  async addPrimary({ uri, fallbackUri, rank } = {}) {
    const primaryUri = validatePrimaryUri(uri);
    const primaryFallbackUri = validatePrimaryFallback(primaryUri, fallbackUri);
    requires(rank === undefined || rank === null || (Number.isSafeInteger(rank) && rank >= 1), "Choose a rank of 1 or more.", "INVALID_PARAMS");
    const entries = this.wallet.lfbw.primaries;
    const pubkey = parsePrimaryUri(primaryUri).pubkey;
    requires(!entries.some((entry) => entry.pubkey === pubkey), "That node is already one of your primaries.", "INVALID_PARAMS");
    requires(entries.length < 32, "At most 32 primary nodes can be ranked.", "INVALID_PARAMS");
    const entry = { pubkey, uri: primaryUri, fallbackUri: primaryFallbackUri ?? undefined, trusted: true, setup: "ready", connected: true };
    const at = Math.min(rank ? rank - 1 : entries.length, entries.length);
    entries.splice(at, 0, entry);
    this._syncPrimaryMirror();
    this._sendReviews.clear();
    this._receiveQuotes.clear();
    this._conversionReviews.clear();
    return this._policy();
  }
  async removePrimary(pubkey) {
    const key = validatePubkey(pubkey);
    const entries = this.wallet.lfbw.primaries;
    requires(entries.some((entry) => entry.pubkey === key), "That node is not one of your primaries.", "INVALID_PARAMS");
    this.wallet.lfbw.primaries = entries.filter((entry) => entry.pubkey !== key);
    this._syncPrimaryMirror();
    this._sendReviews.clear();
    this._receiveQuotes.clear();
    this._conversionReviews.clear();
    return this._policy();
  }
  async reorderPrimaries(pubkeys) {
    requires(Array.isArray(pubkeys) && pubkeys.length > 0, "Name every primary node once, highest rank first.", "INVALID_PARAMS");
    const order = pubkeys.map(validatePubkey);
    const entries = this.wallet.lfbw.primaries;
    requires(
      new Set(order).size === order.length && order.length === entries.length && order.every((key) => entries.some((entry) => entry.pubkey === key)),
      "Name every primary node once, highest rank first.",
      "INVALID_PARAMS",
    );
    this.wallet.lfbw.primaries = order.map((key) => entries.find((entry) => entry.pubkey === key));
    this._syncPrimaryMirror();
    this._sendReviews.clear();
    this._receiveQuotes.clear();
    this._conversionReviews.clear();
    return this._policy();
  }
  async setPrimariesThreshold(sats) {
    requires(sats === null || (Number.isSafeInteger(sats) && sats >= 0), "Enter a whole number of sats for the fill target, or clear it.", "INVALID_THRESHOLD");
    this.wallet.lfbw.primariesThresholdSat = sats;
    return this._policy();
  }
  async getRecoveryPhrase() {
    throw new WalletError(
      "Preview wallets have no recovery phrase.",
      "DEMO_ONLY",
    );
  }
  async getRecoveryStatus() {
    return {
      mode: "off", state: "disabled", importPending: false, importComplete: false,
      autoApply: { enabled: false, phase: "idle", lastReason: null },
      capsuleCount: 0, backupChannelCount: null, channels: [],
    };
  }
  async listWallets() {
    return [clone(this.wallet)];
  }
  selectWallet(id) {
    requires(id === this.wallet.id, "Choose the preview wallet.", "NO_WALLET");
  }
  async createWallet({ name, network = "mainnet", primaryUri, mnemonic, recoveryAutoApply } = {}) {
    requires(mnemonic === undefined && recoveryAutoApply !== true,
      "Recovery phrases cannot be imported into a preview wallet.", "DEMO_ONLY");
    this.wallet = {
      ...this.wallet,
      name: boundedDescription(name) || "My wallet",
      network,
      lfbw: {
        ...this.wallet.lfbw,
        primaryUri: validatePrimaryUri(primaryUri || DEFAULT_PRIMARY_URI),
        primaryPubkey: parsePrimaryUri(primaryUri || DEFAULT_PRIMARY_URI).pubkey,
        primaries: [
          {
            pubkey: parsePrimaryUri(primaryUri || DEFAULT_PRIMARY_URI).pubkey,
            uri: validatePrimaryUri(primaryUri || DEFAULT_PRIMARY_URI),
            trusted: true,
            setup: "ready",
            connected: true,
          },
        ],
      },
    };
    return clone(this.wallet);
  }
  async snapshot() {
    const conversion = clone(this._moveSwitch());
    const stopped = conversion && { maxUnits: "0", reason: "SWITCH_IN_PROGRESS" };
    const policy = this._policy();
    const held = this._unit ? this._assetBalance : null;
    return {
      wallet: clone(this.wallet),
      balance: {
        totalSats: this._balance + this._looseBalance,
        availableSats: this._balance,
        pendingSats: this._looseBalance,
        pending: {
          unconfirmedSats: 0,
          confirmedSats: this._looseBalance,
          openingSats: 0,
          splicingSats: 0,
          closingSats: 0,
          erroredSats: 0,
        },
        receivableSats: held ? 0 : DEMO_RECEIVABLE_SATS,
      },
      activity: clone(this._activity),
      primary: {
        uri: this.wallet.lfbw.primaryUri,
        ...(this.wallet.lfbw.primaryFallbackUri ? { fallbackUri: this.wallet.lfbw.primaryFallbackUri } : {}),
        connected: true,
        setup: "ready",
      },
      primaries: policy.primaries,
      primariesThresholdSat: policy.thresholdSat,
      primariesReceiveTarget: policy.receiveTarget,
      ...(this.wallet.assets ? { unit: clone(this._unit), conversion } : {}),
      ...(held ? {
        assetBalance: clone(held),
        assetSend: stopped ?? { maxUnits: held.availableUnits },
        assetReceive: stopped ?? { maxUnits: held.receivableUnits },
      } : {}),
      notes: [
        ...(this._looseBalance ? [
          this.wallet.assets ? onChainNote(this._looseBalance)
            : `${formatSats(this._looseBalance)} sats are arriving. They will become available after confirmation.`,
        ] : []),
        ...(held && this._unit.decimals === null ? [WHOLE_UNITS_NOTE] : []),
      ],
      updatedAt: this._now(),
      demo: true,
    };
  }
  async quoteMax({ request, feeRate } = {}) {
    const review = await this._prepareSend({ request, max: true, feeRate }, false);
    return { amountSats: review.amountSats, keptSats: review.keptSats, keptReason: review.keptReason };
  }
  async prepareSend(input = {}) {
    return this._prepareSend(input, true);
  }
  async prepareDrain({ address } = {}) {
    this._requireNoSwitch();
    if (this.wallet.assets) throw noDrain(this._unit);
    const parsed = parsePayment(address, { network: this.wallet.network });
    requires(parsed.kind === "onchain", parsed.message || "Enter a Bitcoin address.", parsed.code || "INVALID_REQUEST");
    requires(parsed.amountSats == null, "Use an address without a requested amount to empty this wallet.", "FIXED_AMOUNT");
    const closeFeeSats = this._balance ? 400 : 0;
    const sweepFeeSats = this._looseBalance ? 200 : 0;
    requires(this._balance + this._looseBalance > closeFeeSats + sweepFeeSats,
      "There is nothing available to send.", "INSUFFICIENT_BALANCE");
    const progress = { requestId: uid(), revision: 1, address: parsed.address, phase: "review",
      closeAmountSats: this._balance - closeFeeSats, closeFeeSats,
      sweepAmountSats: this._looseBalance - sweepFeeSats, sweepFeeSats,
      amountSats: this._balance + this._looseBalance - closeFeeSats - sweepFeeSats,
      feeSats: closeFeeSats + sweepFeeSats, debitSats: this._balance + this._looseBalance,
      reviewedDebitSats: this._balance + this._looseBalance, feeEstimated: true,
      txids: [], createdAt: this._now(), expiresAt: this._now() + 120000 };
    const review = {id: progress.requestId, destination: progress.address,
      description: "Empty wallet to an address", amountSats: progress.amountSats,
      feeSats: progress.feeSats, totalSats: progress.debitSats,
      feeLabel: "Estimated network fees", route: "bitcoin", method: "drain",
      drain: progress, expiresAt: progress.expiresAt,
      warnings: ["Your home channel closes cooperatively. The next receive can open a new channel.",
        "Preview only. No real money moves."]};
    this._drains.set(review.id, clone(progress));
    this._sendReviews.set(review.id, clone(review));
    return review;
  }
  async getDrain(requestId) {
    const progress = this._drains.get(requestId);
    requires(progress, "Wallet drain not found.", "NOT_FOUND");
    return clone(progress);
  }
  async cancelDrain(requestId) {
    const progress = await this.getDrain(requestId);
    requires(["review", "cancelled"].includes(progress.phase), "The drain has already started.", "DRAIN_ALREADY_COMMITTED");
    progress.phase = "cancelled";
    progress.revision++;
    this._drains.set(requestId, progress);
    this._sendReviews.delete(requestId);
    return clone(progress);
  }
  /** The preview's review of an invoice that is paid with the asset it holds. */
  _reviewUnits({ parsed, preview, typed, units: typedUnits, max }) {
    const fixed = (parsed.lightning ?? parsed).amountSats || null;
    const coffee = preview && typed === null && typedUnits === null && !max;
    if (!coffee) checkUnits({ parsed, fixed, typed, units: typedUnits, max });
    const price = demoPrice(this._unit, coffee ? { sats: 4200 } : fixed ? { sats: fixed } : { units: typedUnits });
    requires(BigInt(price.totalUnits) <= BigInt(this._assetBalance.availableUnits), assetMessage("INSUFFICIENT_OUTBOUND"), "INSUFFICIENT_OUTBOUND");
    const { amountSats, units, feeUnits, totalUnits, carrierSats } = price;
    const id = uid();
    const review = {
      id,
      destination: preview ? "Preview recipient" : (parsed.lightning ?? parsed).invoice,
      description: preview ? "Coffee with a friend" : parsed.message || "Preview payment",
      amountSats,
      feeSats: 0,
      feeLabel: "Maximum fee",
      totalSats: amountSats,
      unit: clone(this._unit), units, feeUnits, totalUnits, carrierSats,
      route: "lightning",
      paymentHash: `demo:${id}`,
      expiresAt: this._now() + 60000,
      warnings: ["Preview only. No real money will move."],
    };
    this._sendReviews.set(id, clone(review));
    return review;
  }
  async _sendUnits(review) {
    const id = `payment:${review.paymentHash}`;
    const sent = this._activity.find((row) => row.id === id);
    if (sent) return sentUnits(review, sent.status, { ...sent.asset, sats: sent.amountSats });
    const held = this._sendReviews.get(review.id);
    requires(held, "Review this payment again before sending.", "INVALID_REVIEW");
    requires(JSON.stringify(review) === JSON.stringify(held), "The payment changed. Review it again before sending.", "REVIEW_CHANGED");
    requires(held.expiresAt > this._now(), "This fee quote expired. Review the payment again.", "QUOTE_EXPIRED");
    this._sendReviews.delete(review.id);
    const status = DEMO_SEND_ENDS.get(this._sendEnds);
    requires(status, assetMessage("QUOTE_CHANGED"), "QUOTE_CHANGED");
    const { unit, units, feeUnits, totalUnits, amountSats, description, paymentHash } = held;
    requires(status === "failed" || this._moveUnits(-BigInt(totalUnits)), assetMessage("INSUFFICIENT_OUTBOUND"), "INSUFFICIENT_OUTBOUND");
    const row = demoRow({
      id, kind: "sent", status, description, amountSats, timestamp: this._now(), paymentHash, asset: { unit, units, feeUnits },
    });
    this._activity.unshift(row);
    return sentUnits(review, status, costOf(held));
  }
  async _prepareSend({ request, amountSats, amountUnits, max = false, feeRate } = {}, holdReview) {
    const parsed = parsePayment(request, { network: this.wallet.network });
    const preview = ["demo", "demo:coffee"].includes(
      text(request).trim().toLowerCase(),
    );
    if (this.wallet.assets && !preview) requireInvoice(parsed);
    this._requireNoSwitch();
    requires(
      preview || !["empty", "invalid"].includes(parsed.kind),
      parsed.message ||
        "Paste a request, or type demo to try a preview payment.",
      "INVALID_REQUEST",
    );
    const fixed = parsed.amountSats ?? parsed.lightning?.amountSats;
    const typed = amountOptional(amountSats);
    const units = unitsOptional(amountUnits);
    if (units !== null) this._requireAssets();
    requires(!max || fixed == null,
      "This payment request fixes its amount. Send that amount instead.", "MAX_FIXED_AMOUNT");
    requires(!max || typed == null,
      "Choose either an amount or send max.", "AMOUNT_CONFLICT");
    // Checked whatever the route: a rate outside what a splice can take is
    // the caller's mistake, not the engine's answer. Only a payment to a
    // Bitcoin address is priced by it; the other routes price themselves.
    const chosen = feeRateOptional(feeRate);
    requires(
      fixed == null || typed == null || fixed === typed,
      "The entered amount differs from the payment request.",
      "AMOUNT_CONFLICT",
    );
    if (this._unit) return this._reviewUnits({ parsed, preview, typed, units, max });
    requires(units === null, IN_BITCOIN, "INVALID_AMOUNT");
    const route =
      parsed.kind === "onchain" && !parsed.lightning ? "bitcoin" : "lightning";
    const rate = chosen ?? DEMO_FEE_RATES.normal;
    let amount = max ? this._balance : positiveSats(fixed ?? typed ?? (preview ? 4200 : null));
    const feeSats = route === "bitcoin"
      ? Math.ceil((DEMO_SPLICE_WEIGHT * perkw(rate)) / 1000)
      : max
      ? Math.min(Math.max(50, Math.ceil(amount / 100)), Math.max(0, amount - 1))
      : Math.max(1, Math.ceil(amount * 0.0005));
    if (max) amount = positiveSats(amount - feeSats);
    requires(
      amount + feeSats <= this._balance,
      "Your preview balance is too low.",
      "INSUFFICIENT_FUNDS",
    );
    const review = {
      id: uid(),
      destination: preview ? "Preview recipient" : request,
      description: preview
        ? "Coffee with a friend"
        : parsed.message || "Preview payment",
      amountSats: amount,
      feeSats,
      feeLabel:
        route === "lightning" ? "Maximum routing fee" : "Estimated network fee",
      totalSats: amount + feeSats,
      ...(max ? { max: true, keptSats: 0, keptReason: "none",
        ...(route === "lightning" ? { minRecipientSats: amount, maxFeeSats: feeSats,
          debitSats: this._balance, debitMsat: (BigInt(this._balance) * 1000n).toString(),
          maxFeeMsat: (BigInt(feeSats) * 1000n).toString() } : {}) } : {}),
      ...(route === "bitcoin"
        ? { feeRate: rate, feeRates: { ...DEMO_FEE_RATES } }
        : {}),
      route,
      expiresAt: this._now() + 60000,
      warnings: ["Preview only. No real money will move."],
    };
    if (holdReview) this._sendReviews.set(review.id, clone(review));
    return review;
  }
  async send(review) {
    if (review?.unit) return this._sendUnits(review);
    const held = this._sendReviews.get(review?.id);
    requires(
      held && JSON.stringify(held) === JSON.stringify(review),
      "Review this payment again.",
      "INVALID_REVIEW",
    );
    requires(
      held.expiresAt > this._now(),
      "The quote expired. Review again.",
      "QUOTE_EXPIRED",
    );
    if (review.method === "drain") {
      requires(review.totalSats <= this._balance + this._looseBalance,
        "The available balance changed. Review again.", "QUOTE_EXPIRED");
      this._sendReviews.delete(review.id);
      this._balance -= review.drain.closeAmountSats + review.drain.closeFeeSats;
      this._looseBalance -= review.drain.sweepAmountSats + review.drain.sweepFeeSats;
      const txid = () => Array.from({ length: 64 }, () => Math.floor(Math.random() * 16).toString(16)).join("");
      const progress = { ...clone(review.drain), revision: review.drain.revision + 1, phase: "pending", feeEstimated: false,
        startedAt: this._now(), txids: [review.drain.closeAmountSats ? txid() : null,
          review.drain.sweepAmountSats ? txid() : null].filter(Boolean) };
      this._drains.set(review.id, progress);
      this._activity.unshift({ id: `drain:${review.id}`, kind: "sent", title: "Emptying wallet",
        description: review.description, amountSats: progress.amountSats, feeSats: progress.feeSats,
        feeKnown: true, feeEstimated: false, status: "pending", timestamp: this._now(),
        reference: review.id, txid: progress.txids[0], drain: clone(progress) });
      return {id: review.id, status: "pending", amountSats: progress.amountSats,
        feeSats: progress.feeSats, feeKnown: true, feeEstimated: false, drain: clone(progress),
        txid: progress.txids[0], message: "Preview wallet drain is confirming. No real money moved."};
    }
    requires(review.totalSats <= this._balance,
      "The available balance changed. Review this payment again.", "QUOTE_EXPIRED");
    this._sendReviews.delete(review.id);
    this._balance -= review.totalSats;
    const status = review.route === "bitcoin" ? "pending" : "completed";
    const feeSats = review.debitMsat
      ? Math.min(review.feeSats, Math.max(1, Math.ceil(review.totalSats * 0.0005)))
      : review.feeSats;
    const amountSats = review.debitMsat ? review.totalSats - feeSats : review.amountSats;
    const payAll = review.debitMsat ? {
      debitMsat: review.debitMsat, maxFeeMsat: review.maxFeeMsat,
      deliveredMsat: (BigInt(amountSats) * 1000n).toString(),
      feeMsat: (BigInt(feeSats) * 1000n).toString(), remainderMsat: "0",
    } : undefined;
    this._activity.unshift({
      id: review.id,
      kind: "sent",
      title: "Payment sent",
      description: review.description,
      amountSats,
      feeSats,
      ...(payAll ? { payAll } : {}),
      status,
      timestamp: this._now(),
      reference: `demo:${review.id}`,
    });
    return {
      id: review.id,
      status,
      amountSats,
      feeSats,
      ...(payAll ? { payAll } : {}),
      message:
        status === "completed"
          ? "Preview payment sent. No real money moved."
          : "Preview payment is confirming. No real money moved.",
    };
  }
  async quoteReceive({ amountSats, amountUnits, description, mode } = {}) {
    this._requireNoSwitch();
    validateReceiveMode(mode);
    requires(
      mode !== "offline",
      NOT_OFFLINE,
      "RECEIVE_UNAVAILABLE",
    );
    let amount = amountOptional(amountSats);
    const units = unitsOptional(amountUnits);
    if (units !== null) this._requireAssets();
    if (this._unit) {
      checkRequestUnits(amount, units);
      requires(BigInt(units) <= BigInt(this._assetBalance.receivableUnits), assetMessage("INSUFFICIENT_INBOUND"), "INSUFFICIENT_INBOUND");
      amount = worth(this._unit, units);
    } else {
      requires(units === null, IN_BITCOIN, "INVALID_AMOUNT");
      // A wallet with assets gets no new channel to make room.
      requires(!this.wallet.assets || !(amount > DEMO_RECEIVABLE_SATS), assetMessage("INSUFFICIENT_INBOUND"), "INSUFFICIENT_INBOUND");
    }
    const quote = {
      id: uid(),
      amountSats: amount,
      description: receiveDescription(description),
      feeSats: 0,
      netSats: amount,
      ...(this._unit ? { unit: clone(this._unit), units, openingFeeUnits: "0", netUnits: units } : {}),
      expiresAt: this._now() + 60000,
      warnings: ["Preview only. This request cannot receive real funds."],
    };
    this._receiveQuotes.set(quote.id, clone(quote));
    return quote;
  }
  async receive(quote) {
    const held = this._receiveQuotes.get(quote?.id);
    requires(
      held && JSON.stringify(held) === JSON.stringify(quote),
      "Review this request again.",
      "INVALID_REVIEW",
    );
    requires(
      held.expiresAt > this._now(),
      "This quote expired.",
      "QUOTE_EXPIRED",
    );
    this._receiveQuotes.delete(quote.id);
    const { unit, units, openingFeeUnits } = quote;
    // Deliberately non-payable QR: a preview must never send funds to an example address.
    const request = {
      id: quote.id,
      uri: `beignet-demo:request/${quote.id}?amount=${quote.amountSats || 0}`,
      ...(this.wallet.assets ? { bitcoinTracking: "lightning-only" } : { address: "Preview only, no Bitcoin address" }),
      ...(unit ? { unit, units, openingFeeUnits, createdAt: this._now() } : {}),
      bolt11: "",
      paymentHash: `demo:${quote.id}`,
      amountSats: quote.amountSats,
      description: quote.description,
      feeSats: 0,
      expiresAt: this._now() + 600000,
      warnings: quote.warnings,
      demo: true,
    };
    if (unit) {
      const { createdAt: at, expiresAt } = request;
      const made = { receiveRequest: clone(request), at, expiresAt, ends: this._receiveEnds, phase: "waiting" };
      this._requests.push(made);
      this._showRequest(made);
      return request;
    }
    this._activity.unshift({
      id: quote.id,
      kind: "request",
      title: "Payment request",
      description: quote.description,
      amountSats: quote.amountSats || 0,
      feeSats: 0,
      status: "pending",
      timestamp: this._now(),
      reference: request.paymentHash,
      paymentHash: request.paymentHash,
      receiveRequest: clone(request),
    });
    return request;
  }
  async getReceiveStatus(request) {
    requires(
      request?.demo === true && text(request.paymentHash).startsWith("demo:"),
      "Choose a preview receive request.",
      "INVALID_REQUEST",
    );
    if (request.unit) {
      this._moveSwitch();
      const made = this._requests.find(({ receiveRequest }) => receiveRequest.paymentHash === request.paymentHash);
      requires(made, "This wallet knows no such request.", "NOT_FOUND");
      return requestStatus(request, { phase: made.phase, units: made.receiveRequest.units });
    }
    const activity = this._activity.find(
      (entry) =>
        entry.reference === request.paymentHash &&
        entry.kind === "received" &&
        entry.status === "completed",
    );
    return {
      phase: activity ? "completed" : "waiting",
      receivedSats: activity?.amountSats || 0,
      confirmedSats: activity?.amountSats || 0,
      pendingSats: 0,
      txids: [],
      ...(activity
        ? {
            method: "lightning",
            paymentHash: request.paymentHash,
            activityId: activity.id,
          }
        : {}),
    };
  }
  async importReceiveRequest() {
    throw new WalletError(
      "Preview wallets cannot import real payment requests.",
      "DEMO_ONLY",
    );
  }
  async updatePrimary(uri, fallbackUri) {
    const primaryUri = validatePrimaryUri(uri);
    const primaryFallbackUri = validatePrimaryFallback(primaryUri, fallbackUri);
    const entry = { pubkey: parsePrimaryUri(primaryUri).pubkey, uri: primaryUri, fallbackUri: primaryFallbackUri ?? undefined, trusted: true, setup: "ready", connected: true };
    // Replaces rank 1 and keeps the rest of the list, as the runtime does.
    this.wallet.lfbw.primaries = [entry, ...this.wallet.lfbw.primaries.slice(1).filter((p) => p.pubkey !== entry.pubkey)];
    this.wallet.lfbw.primaryUri = primaryUri;
    this.wallet.lfbw.primaryFallbackUri = primaryFallbackUri;
    this.wallet.lfbw.primaryPubkey = entry.pubkey;
    return clone(this.wallet);
  }
  async startWallet() {}
  async refreshWallet() {}
  async retrySetup() {}
  async diagnostics() {
    return { checkedAt: this._now(), demo: true };
  }
}

/**
 * Runs the same wallet flows against an engine in this device/process or its
 * worker. The runtime owns the seed, database, local lifecycle and network
 * transports. It exposes raw results for the existing route-shaped commands;
 * this adapter never creates an HTTP request or falls back to a wallet host.
 */
export class EmbeddedWalletClient extends WalletClient {
  constructor({ runtime, walletId, store } = {}) {
    requires(
      runtime && typeof runtime.request === "function",
      "A local wallet engine is required.",
      "ENGINE_REQUIRED",
    );
    // Base construction initializes only review state. Its HTTP transport is
    // deliberately unusable; every command dispatches through _request below.
    super(
      {
        url: "http://127.0.0.1",
        token: "unused-local-runtime",
        ...(walletId ? { walletId } : {}),
      },
      {
        fetch: () => {
          throw new WalletError(
            "A local wallet never uses the host transport.",
            "EMBEDDED_HTTP_FORBIDDEN",
          );
        },
        store,
      },
    );
    this.connection = Object.freeze({
      url: "embedded:",
      token: "",
      ...(walletId ? { walletId } : {}),
    });
    this.embedded = true;
    this._runtime = runtime;
    this._closed = false;
    this._runtimeClosed = false;
    this._closingPromise = undefined;
  }
  async _request(path, method = "GET", body, readOnly = method === "GET") {
    requires(
      !this._closed,
      "Unlock your local wallet before continuing.",
      "ENGINE_CLOSED",
    );
    try {
      return await this._runtime.request({
        method,
        path,
        ...(body !== undefined ? { body: clone(body) } : {}),
      });
    } catch (error) {
      if (error instanceof WalletError) throw error;
      const message =
        text(error?.message) ||
        (readOnly
          ? "The local wallet engine is unavailable. Unlock it and refresh."
          : "The local wallet did not confirm the result. Check Activity before attempting this action again.");
      const code =
        text(error?.extensionCode) ||
        text(error?.code) ||
        (readOnly ? "ENGINE_UNAVAILABLE" : "RESULT_UNCERTAIN");
      throw Object.assign(
        new WalletError(
          message,
          code,
          typeof error?.status === "number" ? error.status : undefined,
        ),
        text(error?.extensionCode) ? { refusal: error } : {},
      );
    }
  }
  async close() {
    if (this._runtimeClosed) return;
    if (this._closingPromise) return this._closingPromise;
    this._closed = true;
    this._sendReviews.clear();
    this._receiveQuotes.clear();
    this._conversionReviews.clear();
    this._closingPromise = (async () => {
      try {
        if (typeof this._runtime.close === "function")
          await this._runtime.close();
        this._runtimeClosed = true;
      } finally {
        this._closingPromise = undefined;
      }
    })();
    return this._closingPromise;
  }
}
