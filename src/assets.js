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
const rateOrNull = (value) => (Number.isFinite(value) && value > 0 ? value : null);
const given = (key, value) => (value === null ? {} : { [key]: value });
/** The rows of an answer: the answer itself, or its list by that name. */
export const listOf = (value, key) => [value, value?.[key]].find(Array.isArray) ?? [];
/**
 * An answer, or what stands beside a refusal, with its times ahead by the clock
 * here, which can be hours off: each is as far ahead as the module's own `now`
 * says, from when it was asked for. A long way ends a price early that way, and
 * never late. `until` is that end on the steady clock. A module that does not
 * say its time is taken to have the one here. A switch beside what the wallet
 * holds has times of its own.
 */
export function byClockHere(answer, asked) {
  const now = countOrNull(answer?.now);
  const off = now === null ? 0 : Math.floor(asked.now) - now;
  const times = {};
  for (const name of ["now", "expiresAt", "retryAt", "since"])
    if (countOrNull(answer?.[name]) !== null) times[name] = answer[name] + off;
  if (answer?.conversion) times.conversion = byClockHere(answer.conversion, asked);
  if (times.expiresAt !== undefined) times.until = asked.steady + times.expiresAt - asked.now;
  return Object.keys(times).length ? { ...answer, ...times } : answer;
}

const NOT_MADE = "The switch was not made. Nothing was traded.";
const FULL_FOR_TODAY = "That is over your primary node's limit for the day.";
const WHEN_LOWER = "Try again when fees are lower.";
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
  ["PRIMARY_DAILY_LIMIT", `${FULL_FOR_TODAY} Try again when a new one begins.`],
  ["PRIMARY_LIMIT", "That is more than your primary node handles at a time. Try a smaller amount."],
  ["PRIMARY_LIMIT invoice", "This invoice is for more than your primary node handles at a time. Ask for one with a smaller amount."],
  ["NO_CHANNEL", "This wallet has no channel yet."],
  ["CHANNEL_HELD", "This wallet's channel is on hold and carries no payments. If that does not pass, the channel has to be closed to get your money back."],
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
  ["RATE_TOO_COARSE invoice", "This invoice is worth less than the smallest unit of the asset, so it cannot be paid with it."],
  ["SWITCH_IN_PROGRESS", "A switch is already under way. Wait until it is done."],
  ["SWITCH_NOTHING", "There is nothing in this wallet to switch."],
  ["SWITCH_FEE_SHORT", "What this wallet holds does not pay the network fee of this switch. Receive a payment first, or try again when fees are lower."],
  ["SWITCH_CHANGED", "The amount in this wallet has changed, so the switch did not start. Ask for its price again in two minutes."],
  ["SWITCH_BELOW_RESERVE", "One side of the channel holds too little for a switch. Send or receive a payment first."],
  ["SWITCH_BELOW_RESERVE wallet", "Your side of the channel holds too little bitcoin for a switch. Receive a payment first."],
  ["SWITCH_BELOW_RESERVE primary", "Your primary node's side of the channel holds too little bitcoin for a switch. Send a payment first."],
  ["SWITCH_BUSY", "The channel is busy right now. Try again later."],
  ["SWITCH_UNFIT", "This wallet's channel cannot be switched. That takes a new channel."],
  ["SWITCH_RECORDS", "The records of this wallet's channel do not add up, so it cannot switch. Close the channel to get your money back."],
  ["SWITCH_PROOFS_TOO_BIG", "The history of this asset is too long for a switch."],
  ["SWITCH_NOT_OFFERED", "Your wallet or your primary node does not offer this switch. One of them may need an update."],
  ["SWITCH_FEERATE", "There is no usable network fee for a switch right now. Try again later."],
  ["SWITCH_FAILED", NOT_MADE],
  ["PRIMARY_SHORT", "Your primary node does not have enough for this switch. Ask its operator."],
  ["PRIMARY_DECLINED", "Your wallet and your primary node did not agree on this switch. Try again, or ask the operator of your primary node."],
  ["PRIMARY_OUTDATED", "Your primary node needs an update before this wallet can switch."],
  ["WALLET_OUTDATED", "This wallet needs an update before it can switch."],
  ["WALLET_UNSUPPORTED", "This wallet was not made for assets. Only a new one can hold them."],
  ["SWITCH_BELOW_LIMIT", "This wallet has too little for a switch to an asset. A payment to it can change that."],
  ["SWITCH_ABOVE_LIMIT", "This wallet has too much for one switch to an asset. Pay some of it out first."],
  ["SWITCH_FEE_HIGH", `The network fee is more than a tenth of what this switch moves. ${WHEN_LOWER}`],
  ["ASSET_NOT_TAKEN", "This asset cannot be held on this network. Ask the operator of your primary node."],
  ["ONE_ASSET_ONLY", "Your primary node can sell only one asset."],
  ["PRIMARY_FULL", "The wallets of your primary node hold about as much together as they may for now. Try again later, or ask its operator."],
  ["WALLET_NOT_NAMED", "Your primary node sells assets only to wallets that its operator has named. Ask the operator to name this one."],
  ["CHAIN_NO_ANSWER", "The Bitcoin server of this wallet does not give what it needs to check blocks. If this stays so, use another server."],
  ["CHAIN_SILENT", "The newest block that this wallet knows is more than a day old. If this stays so, use another Bitcoin server."],
  ["CLOSE_BUSY", "A switch of this channel is still being signed, so the channel cannot be closed right now. Try again in a few minutes."],
  ["EXIT_COIN_SHORT", "The end of the channel needs a confirmed coin of this wallet that pays more for it. Send some bitcoin to this wallet."],
  ["EXIT_FEES_HIGH", "Blocks cost much now. The end of the channel goes on by itself once they cost less."],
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
  ["BAD_INVOICE", "This wallet cannot read that invoice. Ask for a new one."],
  ["INVOICE_EXPIRED", "This invoice has expired. Ask for a new one."],
  ["AMOUNT_REQUIRED", "This invoice names no amount. Enter one."],
  ["ALREADY_PAID", "This invoice is paid already, or its payment is on its way. Check Activity."],
  ["ALREADY_PAID paid", "This invoice is paid already. Nothing was sent now."],
  ["ALREADY_PAID sending", "This payment is already on its way. Follow it in Activity."],
  ["ALREADY_PAID uncertain", "This payment was started before, and how it ended is not known. Do not pay it again. Check Activity."],
  ["SPENDING_LIMIT", "This is over the spending limit of this wallet. Send less, or raise the limit."],
  ["PAYMENT_NOT_ADMITTED", "The channel did not take the payment just now. Nothing was sent. Try again in a minute."],
  ["PAYMENT_UNSUPPORTED", "This wallet pays Lightning invoices only. Ask for an invoice instead."],
  ["PAYMENT_UNSUPPORTED link", "This wallet pays Lightning invoices only. If this link has one in it, paste that by itself, or ask for a new one."],
  ["NO_ROUTE", "No way to the recipient was found at a fair fee, and nothing was sent. Another try later may work."],
  ["OWN_INVOICE", "This invoice was made in this wallet, so it cannot be paid from here. Share it with whoever is to pay you."],
  ["PAYMENT_NOT_SENT", "The payment could not be made, and nothing was sent. If it fails again, pay this invoice from another wallet."],
]);
/** What a code or a phase means, in plain words. One this package does not know gets a general sentence. */
export const assetMessage = (code) =>
  MESSAGES.get(code) ?? "The wallet could not do this with its assets. Try again later.";
/** The fee of a switch that is high for what it moves, and the rate that asks for the same price all the same. */
export const readHighFee = (details) => ({
  ...given("feeSats", countOrNull(details?.feeSats)),
  ...given("satPerVbyte", rateOrNull(details?.satPerVbyte)),
});
const satsText = (amount) => `${amount.toLocaleString("en-US")} sats`;
/** The least and the most that one switch to an asset may give, where the network limits that. */
function limitsOrNull(value) {
  const [leastSats, mostSats] = [countOrNull(value?.leastSats), countOrNull(value?.mostSats)];
  return leastSats === null || mostSats === null ? null : { leastSats, mostSats };
}
/** Which bound a switch would pass, in figures. An offer can be a little less than what the wallet would give, and is then the one that passes it. */
function pastLimit(code, details) {
  const limits = limitsOrNull(details?.limits);
  if (!limits) return null;
  const sats = countOrNull(details.givesAbout?.sats);
  const would = (passes) => (sats !== null && passes ? `, and this one would give about ${satsText(sats)}` : "");
  return code === "SWITCH_BELOW_LIMIT"
    ? `A switch to an asset takes at least ${satsText(limits.leastSats)}${would(sats < limits.leastSats)}. A payment to this wallet can change that.`
    : `A switch to an asset takes at most ${satsText(limits.mostSats)}${would(sats > limits.mostSats)}. Pay some of it out first.`;
}
/**
 * The same, and more to the point where `details` say what is meant, how much,
 * or until when. The wait is counted from the time that they name themselves,
 * or `now`.
 */
export function refusalMessage(code, details, now = Date.now()) {
  if (code === "SWITCH_BELOW_LIMIT" || code === "SWITCH_ABOVE_LIMIT") return pastLimit(code, details) ?? assetMessage(code);
  if (code === "SWITCH_FEE_HIGH" && countOrNull(details?.feeSats) !== null)
    return `The network fee of this switch is ${satsText(details.feeSats)} now. That is more than a tenth of what it moves. ${WHEN_LOWER}`;
  if (code === "PRIMARY_DAILY_LIMIT" && countOrNull(details?.retryAt) !== null) {
    // That day is not the one here, so its end is said as a wait: at most a day, whatever the clocks say.
    const hours = Math.min(24, Math.max(1, Math.ceil((details.retryAt - (countOrNull(details.now) ?? now)) / 3600000)));
    return `${FULL_FOR_TODAY} Try again in ${hours === 1 ? "an hour" : `${hours} hours`}.`;
  }
  return MESSAGES.get(`${code} ${details?.phase ?? details?.needs?.side}`) ?? assetMessage(code);
}
/** What a refusal says of an invoice that names its amount, which leaves no other to try. */
export const invoiceMessage = ({ code, message }) => MESSAGES.get(`${code} invoice`) ?? message;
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
/** The ID of a quote, which is also that of the act it starts. */
export const idOrNull = (value) =>
  typeof value === "string" && /^[A-Za-z0-9_-]{8,128}$/.test(value) ? value : null;
/** What a switch under way can wait for beside its blocks. */
const WAITS_FOR = new Set(["CHAIN_NO_ANSWER", "CHAIN_SILENT"]);
/** How a switch stands: its phase, and why it is held, waits or was not made where that is known. */
function switchMessage(phase, held, reason) {
  const why = held ? "CHANNEL_HELD" : SWITCH_STATUS.get(phase) === "failed" || WAITS_FOR.has(reason) ? reason : null;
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
  const reason = codeOrNull(value.reason);
  return {
    ...given("id", idOrNull(value.id)),
    phase,
    message: switchMessage(phase, value.held === true, reason),
    gives: readSide(value.gives, value),
    gets: readSide(value.gets, value) ?? readTarget(value.to),
    ...given("feeSats", countOrNull(value.feeSats)),
    ...given("feeFromBalanceSats", countOrNull(value.feeFromBalanceSats)),
    ...given("satPerVbyte", rateOrNull(value.satPerVbyte)),
    ...given("txid", hexOrNull(value.txid)),
    ...given("confirmations", countOrNull(value.confirmations)),
    ...given("needed", countOrNull(value.needed)),
    ...(value.held === true ? { held: true } : {}),
    ...given("reason", reason),
    ...(reason ? given("since", countOrNull(value.since)) : {}),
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
    ...given("feeFromBalanceSats", conversion.feeFromBalanceSats ?? known.feeFromBalanceSats ?? null),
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
export function readCheck(value, now) {
  if (typeof value?.can !== "boolean") return null;
  const stopped = !value.can || value.reason != null;
  const reason = codeOrNull(value.reason) ?? "INVALID_RESPONSE";
  return {
    can: !stopped,
    ...(stopped ? { reason, message: refusalMessage(reason, value, now), ...given("retryAt", countOrNull(value.retryAt)) } : {}),
    ...given("limits", limitsOrNull(value.limits)),
    ...(countOrNull(value.givesAbout?.sats) === null ? {} : { givesAbout: readSide(value.givesAbout) }),
    warnings: readWarnings(value),
  };
}
/**
 * The price of a switch, as the review that starts it. Null when it is for
 * another switch than one to `to`, or when a figure the user agrees to does
 * not read.
 */
export function readQuote(value, to) {
  const id = idOrNull(value?.quoteId);
  const gives = readSide(value?.gives);
  const getsAbout = readSide(value?.getsAbout);
  const feeSats = countOrNull(value?.feeSats);
  const expiresAt = countOrNull(value?.expiresAt);
  // An earlier module does not say it.
  const ownSats = value?.feeFromBalanceSats === undefined ? undefined : countOrNull(value.feeFromBalanceSats);
  const assetOf = (side) => side.unit?.assetId ?? null;
  if ([id, amountOf(gives), amountOf(getsAbout), feeSats, ownSats, expiresAt].includes(null) || ownSats > feeSats) return null;
  if (assetOf(getsAbout) !== to || assetOf(gives) === to) return null;
  return {
    id, to, gives, getsAbout, feeSats,
    ...given("limits", limitsOrNull(value.limits)),
    ...given("feeFromBalanceSats", ownSats ?? null),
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
export const paymentStatus = (phase) => PAYMENT_STATUS.get(phase) ?? "uncertain";
/**
 * An asset payment by the module's row and the engine's, where it lists the
 * payment. The module says how it stands: the engine calls one to here paid
 * before the units are counted, and goes on when the payer's node has taken
 * them back.
 */
function paymentRow(entry, hash, engine) {
  const lost = entry.phase === "lost";
  const status = paymentStatus(entry.phase);
  const kind = entry.kind === "send" ? "sent" : status === "completed" || lost ? "received" : "request";
  return {
    ...engine,
    description: engine?.description || cleanText(entry.description, 256),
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
 * Whether the payment of an invoice that the engine lists can be another one
 * than this try of it in units. `old` says that the module named the try
 * before and not in this read, so that it may have failed since. A payment that
 * began after a try had failed is the next one, which the module's answer was
 * too early for. Once the engine calls the invoice paid, so may any try that
 * the module does not. One that was paid without the engine's mark was paid in
 * bitcoin, whatever the module says: the mark comes with the first units.
 */
function isAnother({ phase, old, updatedAt }, { asset, status, timestamp }) {
  if (status === "completed") return !asset || phase !== "paid";
  if (phase === "paid" || status === "failed") return false;
  return asset ? phase === "failed" && (old || timestamp > updatedAt) : old || phase !== "sending";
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
      // The times of these rows are the module's own, and nothing beside them says what its clock is.
      const conversion = readConversion({ ...entry, since: null });
      if (conversion.id) row = switchRow(conversion);
    } else if (entry.kind === "send" || entry.kind === "receive") {
      const hash = hexOrNull(entry.paymentHash ?? (entry.kind === "send" ? entry.id : null));
      const engine = rows.get(`payment:${hash}`);
      if (entry.kind === "send" && engine && isAnother(entry, engine)) {
        // An invoice says the same of itself whichever way it is paid.
        engine.description ||= cleanText(entry.description, 256);
      } else if (hash) row = paymentRow(entry, hash, engine);
    }
    if (!row || seen.has(row.id)) continue;
    seen.add(row.id);
    rows.set(row.id, row);
    if (row.conversion?.txid) rows.delete(`transaction:${row.conversion.txid}`);
  }
}

const addUp = (one, other, sum) => BigInt(one) + BigInt(other) === BigInt(sum);
/**
 * The price of paying an invoice with an asset. Null when it is for another
 * invoice or another asset, or when a figure the user agrees to does not read.
 */
export function readPaymentQuote(value, paymentHash, assetId) {
  const id = idOrNull(value?.quoteId);
  const [units, feeUnits, totalUnits] = [value?.amountUnits, value?.feeUnits, value?.totalUnits].map(unitsOrNull);
  const [amountSats, carrierSats, expiresAt] = [value?.sats, value?.carrierSats, value?.expiresAt].map(countOrNull);
  if ([id, units, feeUnits, totalUnits, amountSats, carrierSats, expiresAt].includes(null)) return null;
  if (value.paymentHash !== paymentHash || value.assetId !== assetId) return null;
  if (units === "0" || !addUp(units, feeUnits, totalUnits)) return null;
  return { id, amountSats, units, feeUnits, totalUnits, carrierSats, expiresAt };
}
/**
 * How the newest payment of an invoice stands, by the module's answer about it
 * or its row in the history: whose quote it was, and what it takes.
 */
export function readPayment(value, paymentHash) {
  const quoteId = idOrNull(value?.quoteId);
  if (!quoteId || value.paymentHash !== paymentHash) return null;
  const { unit, units, feeUnits } = readAssetPart({ ...value, units: value.amountUnits ?? value.units });
  const sats = countOrNull(value.sats);
  return {
    quoteId,
    phase: PAYMENT_STATUS.has(value.phase) ? value.phase : "uncertain",
    ...(units && feeUnits && sats !== null ? { cost: { unit, units, feeUnits, sats } } : {}),
  };
}
/** The price of a request for exactly these units. Null when it is for others, or when a figure does not read. */
export function readRequestQuote(value, assetId, units) {
  const id = idOrNull(value?.quoteId);
  const [openingFeeUnits, netUnits] = [value?.openingFeeUnits, value?.netUnits].map(unitsOrNull);
  const [amountSats, expiresAt] = [value?.invoiceSats, value?.expiresAt].map(countOrNull);
  if ([id, openingFeeUnits, netUnits, amountSats, expiresAt].includes(null)) return null;
  if (value.assetId !== assetId || value.amountUnits !== units || !addUp(netUnits, openingFeeUnits, units)) return null;
  return { id, amountSats, openingFeeUnits, netUnits, expiresAt };
}
/** How a request in units stands: its phase, and the units that came or were asked for. */
export function readRequest(value, paymentHash) {
  if (!["waiting", "expired", "paid", "lost"].includes(value?.phase) || value.paymentHash !== paymentHash) return null;
  const units = unitsOrNull(value.phase === "paid" ? value.receivedUnits : value.amountUnits);
  return units === null ? null : { phase: value.phase, units };
}
/** A payment that was started here, as the module's history lists one. */
export const sentRow = ({ review: { paymentHash, description }, phase, at, cost }) =>
  ({ kind: "send", phase, at, ...cost, paymentHash, description });
/** The engine knows a request in units by its invoice alone. This is that request as an app can open and follow it. */
export function requestInUnits({ asset, receiveRequest }) {
  if (!receiveRequest || receiveRequest.address || !asset || asset.unit === "unknown") return receiveRequest;
  const { legacy, ...request } = receiveRequest;
  return { ...request, bitcoinTracking: "lightning-only", unit: asset.unit, units: asset.units };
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
