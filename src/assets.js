import { cleanText } from "./text.js";

/**
 * What the asset module of a wallet's engine says, read into what this package
 * gives an app. All of it comes from outside. A value that does not read is
 * null and never 0, and an asset is its ID: a name proves nothing.
 */

/** The most units an amount can have. Past what a number holds, so units are decimal strings. */
export const MAX_UNITS = 18446744073709551615n;
/** The most decimals an asset can have. */
export const MAX_DECIMALS = 12;
const hexOrNull = (value) => (typeof value === "string" && /^[a-f0-9]{64}$/.test(value) ? value : null);

export const unitsOrNull = (value) =>
  typeof value === "string" && /^(0|[1-9][0-9]{0,19})$/.test(value) && BigInt(value) <= MAX_UNITS
    ? value
    : null;
const countOrNull = (value) => (Number.isSafeInteger(value) && value >= 0 ? value : null);
const codeOrNull = (value) =>
  typeof value === "string" && /^[A-Z][A-Z0-9_]{1,63}$/.test(value) ? value : null;
const given = (key, value) => (value === null ? {} : { [key]: value });
/** The rows of an answer: the answer itself, or its list by that name. */
export const listOf = (value, key) => [value, value?.[key]].find(Array.isArray) ?? [];

const NOT_MADE = "The switch was not made. Nothing was traded.";
// One sentence for each code an app can meet and each phase of a switch. The
// module's own text is never shown: it can hold what another node wrote.
const MESSAGES = new Map([
  ["ASSETS_UNAVAILABLE", "This wallet cannot hold assets."],
  ["ASSETS_STARTING", "The wallet is still starting its assets. Try again in a minute."],
  ["ASSETS_TIMEOUT", "The wallet took too long to read its assets. Try again in a minute."],
  ["EXTENSION_UNAVAILABLE", "The part of this wallet that keeps assets is not running."],
  ["NETWORK_ERROR", "Cannot reach the wallet host. Check the connection and try refreshing."],
  ["ENGINE_UNAVAILABLE", "The local wallet engine is unavailable. Unlock it and refresh."],
  ["INVALID_RESPONSE", "The wallet's answer about its assets could not be read. Try again later."],
  ["SERVICE_DRAINING", "This wallet is shutting down. Try again once it is running."],
  ["NO_PRIMARY", "This wallet has no primary node yet."],
  ["PEER_UNREACHABLE", "Your primary node is away. Try again in a minute."],
  ["PEER_NO_ASSET_CHANNELS", "Your primary node does not offer assets."],
  ["PEER_GAVE_NO_PRICE", "Your primary node gives no price right now. Try again later."],
  ["NO_CHANNEL", "This wallet has no channel yet."],
  ["CHANNEL_HELD", "The wallet is checking its channel. Wait until that is done."],
  ["CHANNEL_SETTLING", "The channel is getting ready. Try again soon."],
  ["CHANNEL_CLOSING", "The channel is closing. What it holds comes back on chain."],
  ["CHANNEL_FAILED", "The channel has failed and carries no payments."],
  ["SEVERAL_CHANNELS", "This wallet has more than one asset channel, so there is no one balance to show."],
  ["RECORDS_UNREADABLE", "This version cannot read the records of the wallet's channel."],
  ["CHANNEL_PAYMENTS_FULL", "Too many payments are on their way. Try again once one has ended."],
  ["OUTCOMES_UNDELIVERED", "The wallet has not taken in its last payments yet. Restart it if this stays."],
  ["INVALID_PARAMS", "The wallet does not take this request. Nothing was done."],
  ["QUOTE_EXPIRED", "That price has run out. Ask again."],
  ["QUOTE_CHANGED", "The price has changed. Ask again."],
  ["RATE_TOO_COARSE", "At this price that amount cannot be named exactly. Try another amount."],
  ["SWITCH_IN_PROGRESS", "A switch is already under way. Wait until it is done."],
  ["SWITCH_NOTHING", "There is nothing in this wallet to switch."],
  ["SWITCH_BELOW_RESERVE", "One side of the channel holds too little for a switch. Send or receive a payment first."],
  ["SWITCH_BUSY", "The channel is busy right now. Try again in a minute."],
  ["SWITCH_UNFIT", "This wallet's channel cannot be switched."],
  ["SWITCH_RECORDS", "The records of this wallet do not add up, so it does not switch."],
  ["SWITCH_PROOFS_TOO_BIG", "The history of this asset is too long for a switch."],
  ["SWITCH_NOT_OFFERED", "Your primary node does not offer this switch."],
  ["SWITCH_FEERATE", "The wallet cannot tell the network fee right now. Try again later."],
  ["SWITCH_FAILED", NOT_MADE],
  ["PRIMARY_SHORT", "Your primary node does not have enough for this switch."],
  ["PRIMARY_DECLINED", "Your primary node declined the switch."],
  ["BACKUP_MISSING", "This wallet has no backup, so it cannot switch to an asset."],
  ["UNPAID_INVOICES", "Invoices you made in the current unit that are still unpaid can no longer be paid after the switch."],
  ["starting", "The switch is starting."],
  ["agreeing", "Your wallet and your primary node are agreeing on the switch."],
  ["confirming", "The switch is waiting for its transaction to confirm. You cannot send or receive until it is done."],
  ["done", "The switch is done."],
  ["returned", NOT_MADE],
  ["cancelling", "The switch is being taken back. Wait until that is done."],
  ["closed", "The channel closed before the switch was made. What it held comes back on chain."],
  ["stuck", "The switch did not finish. Close the channel to get your money back."],
  ["uncertain", "The result of the switch is not known yet. Check Activity before you switch again."],
  ["INSUFFICIENT_OUTBOUND", "This wallet cannot send that much."],
  ["INSUFFICIENT_INBOUND", "This wallet cannot receive that much right now."],
  ["CHANNEL_BITCOIN_SHORT", "This wallet has no bitcoin left to carry a payment. Receive one first."],
  ["PEER_CHANNEL_BITCOIN_SHORT", "Your primary node cannot pay you until you pay something."],
]);
/** What a code or a phase means, in plain words. One this package does not know gets a general sentence. */
export const assetMessage = (code) =>
  MESSAGES.get(code) ?? "The wallet could not do this with its assets. Try again later.";
const UNREAD_WARNING = "There is a warning about this switch that this version cannot read.";

export const WHOLE_UNITS_NOTE = "How many decimals your asset has is not known. Its amounts are in whole units.";

// An asset that calls itself one of these would have its amounts read as bitcoin.
const BITCOIN_WORDS = new Set(["btc", "xbt", "bitcoin", "bitcoins", "sat", "sats", "satoshi", "satoshis",
  "msat", "msats", "\u{20BF}"]);
const assetText = (value, max) => {
  const cleaned = cleanText(value, max);
  const word = cleaned.normalize("NFKD").toLowerCase().replace(/[^\p{L}\u20BF]/gu, "");
  return cleaned && !BITCOIN_WORDS.has(word) ? cleaned : null;
};
// A ticker stands right after an amount, where a digit or a separator would read as more of it.
const tickerText = (value) => {
  const ticker = assetText(value, 16);
  return ticker && /^[A-Za-z]/.test(ticker) ? ticker : null;
};
/** An asset by its ID, alone or with what it is called. Null without an ID. */
export function readAsset(value) {
  const from = typeof value === "string" ? { assetId: value } : value;
  const assetId = typeof from?.assetId === "string" ? hexOrNull(from.assetId.toLowerCase()) : null;
  if (!assetId) return null;
  return {
    assetId,
    shortId: `${assetId.slice(0, 6)}\u{2026}${assetId.slice(-6)}`,
    name: assetText(from.name, 64),
    ticker: tickerText(from.ticker),
    decimals: countOrNull(from.decimals) !== null && from.decimals <= MAX_DECIMALS ? from.decimals : null,
    source: cleanText(from.source, 32) || null,
  };
}
/** An asset with what this read does not say of it filled in from what is known. */
export const fillAsset = (unit, known) =>
  unit?.assetId && unit.assetId === known?.assetId
    ? {
        ...unit,
        name: unit.name ?? known.name,
        ticker: unit.ticker ?? known.ticker,
        decimals: unit.decimals ?? known.decimals,
        // It says who the name is from, so it goes with the name.
        source: unit.name === null && known.name !== null ? known.source : unit.source ?? known.source,
      }
    : unit;

/** The most a send or a receive can take, and what stops it. One that does not read is stopped too. */
function readLimit(value) {
  const maxUnits = unitsOrNull(value?.maxUnits);
  const stopped = value?.reason != null || maxUnits === null;
  return { maxUnits, ...(stopped ? { reason: codeOrNull(value?.reason) ?? "INVALID_RESPONSE" } : {}) };
}
/**
 * What the wallet holds, as the module states it. `unit` is null for bitcoin,
 * and missing when the module cannot tell; `code` then says why. It also says
 * why the balance of an asset is not known.
 */
export function readState(value) {
  const unit = readAsset(value?.unit);
  if (!unit && value?.unit !== null && value?.unit !== "bitcoin") return { code: "INVALID_RESPONSE" };
  const send = readLimit(value.send);
  const held = value.assetBalance;
  const reason = codeOrNull(held?.reason);
  const beside = {
    onChain: Array.isArray(value.onChain?.assets)
      ? value.onChain.assets
          .map(readAssetPart)
          .filter((part) => part.unit !== "unknown" && part.units !== "0")
      : null,
    conversion: value.conversion == null ? null : readConversion(value.conversion) ?? undefined,
    ...given("othersClosing", countOrNull(value.othersClosing)),
  };
  // A wallet without a channel has no unit yet and can send nothing. One that
  // cannot say what it can send has a channel the module does not make out.
  if (value.unit === null && send.maxUnits === null) return { code: reason ?? send.reason, ...beside };
  const totalUnits = unitsOrNull(held?.totalUnits);
  return {
    unit,
    ...(!unit
      ? {}
      : totalUnits === null
      ? { code: reason ?? "INVALID_RESPONSE" }
      : {
          balance: {
            totalUnits,
            availableUnits: unitsOrNull(held.availableUnits),
            receivableUnits: unitsOrNull(held.receivableUnits),
            sendablePayments: countOrNull(held.sendablePayments),
            onChainUnits: unitsOrNull(held.onChainUnits),
          },
        }),
    send,
    receive: readLimit(value.receive),
    ...beside,
  };
}

const SWITCH_STATUS = new Map([
  ["starting", "pending"],
  ["agreeing", "pending"],
  ["confirming", "pending"],
  ["cancelling", "pending"],
  ["stuck", "pending"],
  ["done", "completed"],
  ["returned", "failed"],
  ["closed", "failed"],
  ["uncertain", "uncertain"],
]);
/** One side of a switch: sats, or units of the asset it names or its switch does. */
function readSide(value, conversion) {
  if (value?.units !== undefined) {
    const unit = readAsset(value.unit ?? value) ?? readAsset(conversion);
    return unit && { unit, units: unitsOrNull(value.units) };
  }
  const sats = countOrNull(value?.sats);
  return sats === null && value?.unit !== null ? null : { unit: null, sats };
}
const amountOf = (side) => side?.sats ?? side?.units ?? null;
/** What a switch gets, when only where it goes is said. */
function readTarget(to) {
  if (to === "bitcoin") return { unit: null, sats: null };
  const unit = readAsset(to);
  return unit && { unit, units: null };
}
export const switchId = (value) =>
  typeof value === "string" && /^[A-Za-z0-9_-]{8,128}$/.test(value) ? value : null;
/** How a switch stands: its phase, and why it is held or was not made where that is known. */
function switchMessage(phase, held, reason) {
  const why = held ? "CHANNEL_HELD" : SWITCH_STATUS.get(phase) === "failed" ? reason : null;
  return [...new Set([MESSAGES.get(phase), MESSAGES.get(why)])].filter(Boolean).join(" ");
}
/**
 * A switch between bitcoin and an asset. A phase this package does not know is
 * one whose result is not known. The records of a wallet may not say which
 * switch is under way: it then has no ID.
 */
export function readConversion(value) {
  if (!value || typeof value !== "object") return null;
  const phase = SWITCH_STATUS.has(value.phase) ? value.phase : "uncertain";
  return {
    ...given("id", switchId(value.id)),
    phase,
    message: switchMessage(phase, value.held === true, codeOrNull(value.reason)),
    gives: readSide(value.gives, value),
    gets: readSide(value.gets, value) ?? readTarget(value.to),
    ...given("feeSats", countOrNull(value.feeSats)),
    ...given("txid", hexOrNull(value.txid)),
    ...given("confirmations", countOrNull(value.confirmations)),
    ...given("needed", countOrNull(value.needed)),
    ...(value.held === true ? { held: true } : {}),
    ...given("reason", codeOrNull(value.reason)),
    ...given("at", countOrNull(value.at)),
  };
}
/** Whether a switch is under way, or may be. */
export const isUnderWay = ({ phase }) => ["pending", "uncertain"].includes(SWITCH_STATUS.get(phase));
/** A switch with the sides, the fee and the transaction a read leaves out, from what is known of the same one. */
export function fillConversion(conversion, known) {
  if (!conversion.id || conversion.id !== known?.id) return conversion;
  const side = (name) => (amountOf(conversion[name]) === null ? known[name] ?? conversion[name] : conversion[name]);
  return {
    ...conversion,
    gives: side("gives"),
    gets: side("gets"),
    ...given("feeSats", conversion.feeSats ?? known.feeSats ?? null),
    ...given("txid", conversion.txid ?? known.txid ?? null),
  };
}
/** Warnings about a switch, a code each. One that does not read is still a warning. */
const readWarnings = (value) =>
  listOf(value, "warnings").map((warning) => {
    const code = codeOrNull(warning?.code ?? warning);
    return {
      code: code ?? "INVALID_RESPONSE",
      message: MESSAGES.get(code) ?? UNREAD_WARNING,
      ...given("count", countOrNull(warning?.count)),
    };
  });
/** Whether a switch can be made, and what stops it. Null when the answer says neither yes nor no. */
export function readCheck(value) {
  if (typeof value?.can !== "boolean") return null;
  const stopped = !value.can || value.reason != null;
  const reason = codeOrNull(value.reason) ?? "INVALID_RESPONSE";
  return {
    can: !stopped,
    ...(stopped ? { reason, message: assetMessage(reason), ...given("retryAt", countOrNull(value.retryAt)) } : {}),
    warnings: readWarnings(value),
  };
}
/**
 * The price of a switch, as the review that starts it. Null when it is for
 * another switch than one to `to`, or when a figure the user agrees to does
 * not read.
 */
export function readQuote(value, to) {
  const id = switchId(value?.quoteId);
  const gives = readSide(value?.gives);
  const getsAbout = readSide(value?.getsAbout);
  const feeSats = countOrNull(value?.feeSats);
  const expiresAt = countOrNull(value?.expiresAt);
  const assetOf = (side) => side.unit?.assetId ?? null;
  if ([id, amountOf(gives), amountOf(getsAbout), feeSats, expiresAt].includes(null)) return null;
  if (assetOf(getsAbout) !== to || assetOf(gives) === to) return null;
  return {
    id, to, gives, getsAbout, feeSats,
    ...given("keepsSats", countOrNull(value.keepsSats)),
    ...given("receiveUnits", unitsOrNull(value.receiveUnits)),
    expiresAt,
    warnings: readWarnings(value),
  };
}
function switchTitle(status, gets) {
  if (status === "failed") return "Switch not made";
  if (status === "uncertain") return "Switch result unknown";
  const to = !gets ? "another unit" : gets.unit ? "an asset" : "Bitcoin";
  return `${status === "completed" ? "Switched" : "Switching"} to ${to}`;
}
export function switchRow(conversion, now) {
  const { id, gives, gets, feeSats, txid } = conversion;
  const status = SWITCH_STATUS.get(conversion.phase);
  return {
    id: `switch:${id}`,
    kind: "transfer",
    title: switchTitle(status, gets),
    description: "",
    amountSats: gives?.sats ?? gets?.sats ?? 0,
    feeSats: feeSats ?? 0,
    feeKnown: feeSats !== undefined,
    feeEstimated: status !== "completed",
    status,
    timestamp: conversion.at ?? now,
    // Rows are matched by it too, and an invoice can name any payment hash.
    reference: `switch:${id}`,
    ...(txid ? { txid } : {}),
    conversion,
  };
}
/** What the wallet knew of a switch stays when a read says less of it. */
export const keepSwitch = (row, previous) =>
  row.conversion ? switchRow(fillConversion(row.conversion, previous?.conversion), row.timestamp) : row;

const PAYMENT_STATUS = new Map([
  ["sending", "pending"],
  ["waiting", "pending"],
  ["paid", "completed"],
  ["failed", "failed"],
  ["lost", "failed"],
  ["expired", "expired"],
]);
/**
 * An asset payment by the module's row and the engine's, where it lists the
 * payment. Either can say first that it is completed. Only `lost` outranks
 * that: the payer's node took the units back on chain.
 */
function paymentRow(entry, hash, engine) {
  const lost = entry.phase === "lost";
  const status =
    engine?.status === "completed" && !lost ? "completed" : PAYMENT_STATUS.get(entry.phase) ?? "uncertain";
  const kind = entry.kind === "send" ? "sent" : status === "completed" || lost ? "received" : "request";
  return {
    description: "",
    ...engine,
    id: `payment:${hash}`,
    kind,
    title: kind === "sent" ? "Payment sent" : kind === "received" ? "Payment received" : "Payment request",
    amountSats: countOrNull(entry.sats) ?? engine?.amountSats ?? 0,
    feeSats: 0,
    feeKnown: false,
    feeEstimated: false,
    status,
    timestamp: engine?.timestamp ?? entry.at,
    reference: hash,
    paymentHash: hash,
    asset: { ...readAssetPart(entry), ...(lost ? { lost: true } : {}) },
  };
}
/**
 * Folds the module's history into a read's rows, by row ID. The engine lists an
 * asset payment too, in sats and under the same payment hash, and a switch by
 * its transaction: each is one row. Of several entries for one payment the
 * newest counts.
 */
export function mergeAssetHistory(rows, history) {
  const seen = new Set();
  const entries = listOf(history, "rows")
    .filter((entry) => countOrNull(entry?.at) > 0)
    .sort((a, b) => b.at - a.at);
  for (const entry of entries) {
    let row;
    if (entry.kind === "switch") {
      const conversion = readConversion(entry);
      if (conversion.id) row = switchRow(conversion);
    } else if (entry.kind === "send" || entry.kind === "receive") {
      const hash = hexOrNull(entry.paymentHash ?? (entry.kind === "send" ? entry.id : null));
      if (hash) row = paymentRow(entry, hash, rows.get(`payment:${hash}`));
    }
    if (!row || seen.has(row.id)) continue;
    seen.add(row.id);
    rows.set(row.id, row);
    if (row.conversion?.txid) rows.delete(`transaction:${row.conversion.txid}`);
  }
}

/** A payment's part in units. One that does not read is still an asset's, never bitcoin. */
export function readAssetPart(value) {
  const unit = readAsset(value?.unit ?? value);
  return unit
    ? { unit, units: unitsOrNull(value.units), ...given("feeUnits", unitsOrNull(value.feeUnits)) }
    : { unit: "unknown", units: null };
}
/** How much a payment's part in units says: that it is one, of which asset, and how many. */
const told = (part) => (!part ? 0 : part.unit === "unknown" ? 1 : part.units === null ? 2 : 3);
/** What the wallet knew of an asset payment stays when a read knows less of it. */
export function keepAsset(row, previous) {
  if (told(row.asset) >= told(previous?.asset)) return row;
  const { amountSats, feeSats, feeKnown } = previous;
  const lost = row.asset?.lost || previous.asset.lost;
  return {
    ...row, amountSats, feeSats, feeKnown,
    ...(lost ? { status: "failed" } : {}),
    asset: { ...previous.asset, ...(lost ? { lost: true } : {}) },
  };
}
/** Remembers what is said of an asset, as far as nothing was known yet. */
export function learnAsset(unit, known) {
  if (unit?.assetId) known.set(unit.assetId, fillAsset(known.get(unit.assetId) ?? unit, unit));
}
export function learnAssets(rows, known) {
  for (const { asset, conversion } of rows)
    for (const part of [asset, conversion?.gives, conversion?.gets]) learnAsset(part?.unit, known);
}
export const nameAsset = (part, known) =>
  part && { ...part, unit: fillAsset(part.unit, known.get(part.unit?.assetId)) };
/**
 * Names the assets of these rows. The module's rows can carry an ID alone, and
 * a wallet that has moved on to another unit is not told the old one's name
 * again. A row's own names come first.
 */
export function nameAssets(rows, known) {
  for (const row of rows) {
    if (row.asset) row.asset = nameAsset(row.asset, known);
    if (row.conversion) {
      const { gives, gets } = row.conversion;
      row.conversion = { ...row.conversion, gives: nameAsset(gives, known), gets: nameAsset(gets, known) };
    }
  }
}
