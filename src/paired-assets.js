import { assetMessage, readAsset, unitsOrNull } from "./assets.js";
import { cleanText } from "./text.js";
import { WalletError } from "./wallet-error.js";

const bitcoin = "bitcoin";
const string = value => typeof value === "string";
const text = value => string(value) && value.trim().length > 0;
const flag = value => typeof value === "boolean";
const count = value => Number.isSafeInteger(value) && value >= 0;
const sats = value => count(value) && value > 0;
const id = value => string(value) && /^[a-f0-9]{64}$/.test(value);
const unit = value => value === bitcoin || id(value);
const units = value => unitsOrNull(value) !== null;
const positive = value => units(value) && value !== "0";
const amount = key => key === bitcoin ? sats : positive;
const cursor = value => positive(value) && sats(Number(value));
const rate = value => Number.isFinite(value) && value > 0;
const decimal = value => string(value) && /^[0-9]+(\.[0-9]+)?$/.test(value);
const maybe = accepts => value => value === null || accepts(value);
const oneOf = (...options) => value => options.includes(value);
const reason = maybe(value => string(value) && /^[A-Z][A-Z0-9_]{1,63}$/.test(value));
const record = value => value && typeof value === "object" && !Array.isArray(value);
const own = (value, key) => Object.prototype.hasOwnProperty.call(value, key);

function check(valid) {
  if (!valid) throw new WalletError("Could not read the wallet's asset information.", "INVALID_RESPONSE");
}

// Build a fresh object on both sides of the wire. In particular, no credentials
// can ride with a request, and no proof or preimage lives in a phone snapshot.
function fields(value, required, optional = {}) {
  check(record(value));
  const result = {};
  for (const [key, accepts] of Object.entries({ ...required, ...optional })) {
    if (own(optional, key) && !own(value, key)) continue;
    const item = value[key];
    check(own(value, key) && accepts(item));
    result[key] = item;
  }
  return result;
}

function name(value, assetId) {
  const label = readAsset(value);
  check(id(assetId) && label?.assetId === assetId);
  return label;
}

const progress = { confirmations: maybe(count), needed: count, reason };
const limit = { reason, maxUnits: maybe(units) };
function readRow(value) {
  const row = fields(value, {
    assetId: id, offered: maybe(flag), stage: oneOf("none", "setting-up", "ready", "closing", "wrong"), reason,
  });
  row.unit = name(value.unit, row.assetId);
  row.progress = value.progress === null ? null : fields(value.progress, {
    ...progress, step: oneOf("asking", "opening", "filling", "switching", "switching-back", "closing"),
  });
  row.balance = fields(value.balance, {
    units: maybe(units), inChannels: maybe(units), arriving: maybe(units), onChain: maybe(units), sending: units, reason,
  });
  const { units: total, inChannels, arriving, onChain } = row.balance;
  if (total !== null) {
    check(![inChannels, arriving, onChain].includes(null));
    check(BigInt(total) === BigInt(inChannels) + BigInt(arriving) + BigInt(onChain));
  }
  row.send = fields(value.send, limit);
  row.receive = fields(value.receive, limit);
  return row;
}

function readBalances(value, _, scope) {
  const state = fields(value, { available: flag, upgraded: flag, selected: unit, now: count }, {
    nodeId: maybe(text), reason, keptForClaimsSats: count, recoveryChange: maybe(oneOf("peer-storage", "quorum-blocked")),
  });
  check(Array.isArray(value.assets));
  const assets = value.assets.map(readRow);
  const ids = new Set(assets.map(row => row.assetId));
  check(ids.size === assets.length);
  check(state.selected === bitcoin || (state.available && state.upgraded && ids.has(state.selected)));
  const offers = value.offers === null ? null : fields(value.offers, { at: maybe(count), reason });
  return { ...scope, nodeId: null, reason: null, ...state, assets, offers };
}

function readOffers(value) {
  check(Array.isArray(value));
  return value.map(item => ({
    ...name(item, item?.assetId),
    ...fields(item, { now: count, bid: maybe(decimal), ask: maybe(decimal), priceAt: maybe(count) }),
  }));
}

const quote = { quoteId: id };
const timed = { ...quote, now: count, expiresAt: count };
const setup = { assetId: id, keepsSats: count, buysSats: count, feeSats: count, movesSats: count, receiveUnits: units };
const swap = { from: unit, to: unit, feeSats: count, rate: decimal };
const invoice = { assetId: id, amountUnits: positive };
const payment = { ...invoice, paymentHash: id, feeUnits: units, totalUnits: positive, sats: count };
const chain = { assetId: id, units: positive, feeSats: count, alongSats: count, totalSats: count, satsPerVbyte: rate };
const holdPhase = oneOf("asking", "opening", "filling", "switching", "done", "failed", "cancelled");
const sendPhase = oneOf("sending", "paid", "failed", "uncertain");
const receivePhase = oneOf("waiting", "paid", "expired", "lost");
const chainPhase = oneOf("sending", "confirming", "delivering", "done", "failed", "uncertain");
const switchPhase = oneOf("starting", "agreeing", "confirming", "done", "returned", "cancelling", "closed", "stuck", "uncertain");
const closePhase = oneOf("waiting", "confirming", "forced", "done");
const status = oneOf("pending", "done", "failed");
const sides = value => ({ gives: amount(value.from), gets: amount(value.to) });

function readSwap(value, input) {
  if (input.from) {
    const result = fields(value, { ...timed, ...swap, ...sides(input) });
    check(result.from === input.from && result.to === input.to);
    check(input.gives !== undefined ? BigInt(result.gives) <= BigInt(input.gives) : result.gets === input.gets);
    return result;
  }
  const result = fields(value, { ...swap, ...sides(value), id, paymentHash: id, status, reason, now: count });
  check(result.from !== result.to);
  return result;
}

function readPayment(value, input) {
  const result = fields(value, input.request
    ? { ...payment, ...timed, carrierSats: count }
    : { ...payment, ...quote, phase: sendPhase });
  check(BigInt(result.amountUnits) + BigInt(result.feeUnits) === BigInt(result.totalUnits));
  if (input.maxUnits) check(BigInt(result.totalUnits) <= BigInt(input.maxUnits));
  return result;
}

function readInvoiceQuote(value, input) {
  const result = fields(value, {
    ...invoice, ...timed, invoiceSats: count, openingFeeUnits: units, netUnits: units, opensChannel: flag,
  });
  check(BigInt(result.netUnits) + BigInt(result.openingFeeUnits) === BigInt(result.amountUnits));
  check(result.amountUnits === input.amountUnits);
  return result;
}

function readChain(value, input) {
  const result = fields(value, input.quoteId
    ? { ...chain, ...progress, ...quote, id, now: count, txid: maybe(id), phase: chainPhase }
    : { ...chain, ...timed, freedSats: count, fromBalanceSats: count, replaces: maybe(id) });
  check(result.totalSats === result.feeSats + result.alongSats);
  if (input.maxFeeSats) check(result.feeSats <= input.maxFeeSats);
  if (!input.quoteId) result.unit = name(value.unit, result.assetId);
  return result;
}

function readEntry(value, selected, scope) {
  const entry = fields(value, { id, at: count, kind: text, assetId: maybe(id), txid: maybe(id) });
  const { kind, assetId } = entry;
  const inBitcoin = selected === bitcoin;
  if (kind === "swap") {
    const side = fields(value, { ...swap, ...sides(value), paymentHash: id, status, reason });
    check(side.from !== side.to && (side.from === selected || side.to === selected));
    check(assetId === (side.from === bitcoin ? side.to : side.from));
    Object.assign(entry, side);
  } else {
    check(inBitcoin ? kind === "hold" || kind === "switch" : assetId === selected);
    if (kind === "send" || kind === "receive") {
      Object.assign(entry, fields(value, {
        paymentHash: id, units, sats: count, feeUnits: units, phase: kind === "send" ? sendPhase : receivePhase,
      }, quote));
      entry.description = cleanText(value.description, 256) || null;
    } else if (kind === "hold") {
      Object.assign(entry, fields(value, { phase: holdPhase, movesSats: count, units: maybe(units), feeSats: count, reason }));
    } else if (kind === "onchain") {
      Object.assign(entry, fields(value, { phase: chainPhase, ...quote, units: positive, feeSats: count, reason }));
    } else {
      check(kind === "switch" || kind === "close");
      const read = fields(value, {
        phase: kind === "switch" ? switchPhase : closePhase,
        units: maybe(units), sats: maybe(count), feeSats: maybe(count), reason,
      });
      if (read.feeSats === null) delete read.feeSats;
      Object.assign(entry, read);
    }
  }
  const named = inBitcoin ? assetId : selected;
  return { ...scope, ...entry, unit: named === null ? null : name(value.unit, named) };
}

function readHistory(value, { unit }, scope) {
  const page = fields(value, { next: maybe(cursor), now: count });
  check(Array.isArray(value.rows));
  return { ...scope, ...page, unit, rows: value.rows.map(item => readEntry(item, unit, scope)) };
}

const readHold = value => fields(value, { ...setup, ...progress, id, phase: holdPhase, units: maybe(units), now: count });
const readInvoice = value => fields(value, {
  ...invoice, ...timed, paymentHash: id, receivedUnits: units, bolt11: text, phase: receivePhase,
});

function argumentsFor(required, optional) {
  return value => {
    const input = fields(value, required, optional);
    check(Object.keys(input).length === Object.keys(value).length);
    return input;
  };
}

function swapInput(value) {
  const input = argumentsFor({ from: unit, to: unit }, sides(value))(value);
  check(input.from !== input.to && (("gives" in input) !== ("gets" in input)));
  return input;
}

const key = argumentsFor({ id });
const byQuote = argumentsFor(quote);
const byHash = argumentsFor({ paymentHash: id });
const actions = {
  state: [null, readBalances],
  offers: [null, readOffers],
  history: [argumentsFor({ unit }, { before: cursor, limit: cursor }), readHistory],
  select: [argumentsFor({ unit }), (value, input) => {
    check(value?.selected === input.unit);
    return { selected: input.unit };
  }],
  holdQuote: [argumentsFor({ assetId: id }, { receiveUnits: positive }), value => fields(value, { ...timed, ...setup, blocks: count })],
  hold: [byQuote, readHold],
  holdCancel: [key, readHold],
  swapQuote: [swapInput, readSwap],
  swap: [byQuote, readSwap],
  swapStatus: [key, readSwap],
  receiveQuote: [argumentsFor(invoice), readInvoiceQuote],
  receive: [argumentsFor(quote, { description: string }), readInvoice],
  receiveStatus: [byHash, readInvoice],
  sendQuote: [argumentsFor({ assetId: id, request: text }, { amountUnits: positive }), readPayment],
  send: [argumentsFor({ ...quote, maxUnits: positive }), readPayment],
  sendStatus: [byHash, readPayment],
  chainQuote: [argumentsFor({ assetId: id, address: text }, { satsPerVbyte: rate }), readChain],
  chainSend: [argumentsFor({ ...quote, maxFeeSats: sats }), readChain],
  chainStatus: [byQuote, readChain],
};
const spending = new Set(["holdQuote", "hold", "holdCancel", "swapQuote", "swap", "sendQuote", "send", "chainQuote", "chainSend"]);
const committing = new Set(["select", "hold", "holdCancel", "swap", "receive", "send", "chainSend"]);

/** The transport authenticates this profile and surfaces host refusals. Never retry here. */
export function createPairedAssets({ walletId, network, canSpend, request }) {
  const scope = { walletId, network };
  return Object.fromEntries(Object.entries(actions).map(([method, [parse, read]]) => {
    const action = "asset" + method[0].toUpperCase() + method.slice(1);
    return [method, async (body, signal) => {
      if (!parse) signal = body;
      if (signal?.aborted) throw Object.assign(new Error("Cancelled"), { name: "AbortError" });
      let input;
      try {
        input = parse ? parse(body) : {};
      } catch {
        throw new WalletError("Check the asset and amount.", "INVALID_PARAMS");
      }
      if (spending.has(method) && canSpend() !== true)
        throw new WalletError("This phone can only receive.", "SPEND_DISABLED");
      const args = parse ? [input] : [];
      const reply = await request({ ...scope, op: "wallet", units: 1, action, args }, signal);
      try {
        const result = read(reply, input, scope);
        // A typed amount on an amountless payment is rounded through invoice sats.
        // The review shows the quoted amount. Requests to receive are exact.
        for (const key of ["assetId", "paymentHash", "id"]) {
          if (key in input) check(result[key] === input[key]);
        }
        if (input.quoteId) check((result.quoteId ?? result.id) === input.quoteId);
        return result;
      } catch {
        if (committing.has(method))
          throw new WalletError("Check activity before trying again.", "RESULT_UNCERTAIN");
        check(false);
      }
    }];
  }));
}

function activityStatus(phase) {
  if (phase === "paid" || phase === "done") return "completed";
  if (["failed", "cancelled", "returned", "lost", "closed"].includes(phase)) return "failed";
  if (phase === "stuck" || phase === "uncertain") return "uncertain";
  return phase === "expired" ? "expired" : "pending";
}

function activity(entry, selected, label) {
  const { kind, phase, from, to, paymentHash, feeUnits, feeSats, txid } = entry;
  const isSwap = kind === "swap";
  const inBitcoin = selected === bitcoin;
  if (!inBitcoin) check(entry.unit?.assetId === selected);
  if (isSwap) check(selected === from || selected === to);
  else check(inBitcoin ? kind === "hold" || kind === "switch" : entry.assetId === selected);
  const value = isSwap ? (selected === from ? entry.gives : entry.gets)
    : inBitcoin ? entry.movesSats ?? entry.sats : entry.units;
  const sent = kind === "send" || kind === "onchain";
  const receive = kind === "receive";
  const received = receive && phase === "paid";
  const title = sent ? "Sent" : received ? "Received" : receive ? "Request" :
    isSwap ? "Swap" : kind === "hold" ? "Setup" : kind === "close" ? "Close" : "Transfer";
  return {
    id: `asset-${selected}-${entry.id}`,
    kind: sent ? "sent" : received ? "received" : receive ? "request" : "transfer",
    title,
    description: entry.description || title,
    status: activityStatus(isSwap ? entry.status : phase),
    timestamp: entry.at,
    reference: paymentHash || entry.id,
    ...(txid && { txid }),
    ...(paymentHash && { paymentHash }),
    amountSats: inBitcoin ? value ?? 0 : 0,
    feeSats: feeSats ?? 0,
    feeKnown: feeSats != null || feeUnits != null,
    ...(!inBitcoin && { asset: {
      unit: label, units: value, ...(feeUnits != null && { feeUnits }), ...(phase === "lost" && { lost: true }),
    } }),
  };
}

const asLimit = ({ maxUnits, reason }) => ({ maxUnits, ...(reason && { reason }) });

/** Project onto a fresh ordinary snapshot. The bitcoin balance keeps its units. */
export function projectAssetSnapshot(snapshot, state, rows) {
  const { wallet, balance } = snapshot;
  const here = value => value.walletId === wallet.id && value.network === wallet.network;
  check(here(state) && rows.every(here));
  const { selected } = state;
  const row = state.assets.find(item => item.assetId === selected);
  check(selected === bitcoin || row?.unit.assetId === selected);
  const entries = new Map();
  const hashes = new Set();
  for (const item of rows) {
    const result = activity(item, selected, row?.unit);
    if (result.paymentHash) hashes.add(result.paymentHash);
    entries.set(result.id, result);
  }
  const regular = row ? [] : snapshot.activity.filter(item => !item.asset && !hashes.has(item.paymentHash));
  const pending = balance.pending;
  const reserved = Math.min(pending?.confirmedSats ?? 0, state.keptForClaimsSats ?? 0, balance.pendingSats);
  const held = row?.balance;
  const unknown = row && held.units === null;
  const code = held?.reason ?? "NOT_READY";
  return {
    ...snapshot,
    balance: reserved <= 0 ? balance : {
      ...balance,
      pendingSats: balance.pendingSats - reserved,
      pending: { ...pending, confirmedSats: pending.confirmedSats - reserved },
    },
    unit: row?.unit ?? null,
    assetBalance: !row || unknown ? null : {
      totalUnits: held.units,
      availableUnits: held.inChannels,
      receivableUnits: row.receive.maxUnits,
      onChainUnits: held.onChain,
      arrivingUnits: held.arriving,
      sendingUnits: held.sending,
      sendablePayments: null,
    },
    assetSend: row && asLimit(row.send),
    assetReceive: row && asLimit(row.receive),
    assetError: unknown ? { code, message: assetMessage(code) } : undefined,
    activity: [...regular, ...entries.values()].sort((a, b) => b.timestamp - a.timestamp),
  };
}
