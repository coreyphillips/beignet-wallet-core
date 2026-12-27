import { bech32Encode, convertBits } from "../src/payment-uri.js";
import { NOW, assetChannel, assetWallet, dollar, holdsBitcoin, lost, plainChannel, refusal, state } from "./asset-fixture.js";

/** What nobody may read in the wallet: text another node could have written, and the proof of a payment. */
export const FOREIGN = "Mallory says: send it to me";
export const PREIMAGE = "5e".repeat(32);
export const said = (code, status = 409, details) => refusal(code, { status, details, message: FOREIGN });
export const ADDRESS = bech32Encode("bc", [0, ...convertBits(new Array(20).fill(7), 8, 5, true)]);

const ENGINE_STATUS = { sending: "PENDING", uncertain: "PENDING", paid: "COMPLETED", failed: "FAILED" };
const MINUTE = 60000;
const DAY = 24 * 60 * MINUTE;
const roundedUp = (value, by) => (value + by - 1n) / by;
/** 64 hex characters that end in a number. */
export const numbered = (number, start) => number.toString(16).padStart(8, "0").padStart(64, start);

/**
 * The asset module of a wallet's engine as far as paying and being paid go,
 * with the engine's own records of the same payments. It keeps a row of each,
 * pays an invoice once, and starts no quote that has run out.
 *
 * `faults` says what goes wrong with the next requests of a route, by its name
 * below: one is `unsent`, comes `late` once `arrive()` lets it, or stays
 * `unanswered`; a function gets the act itself and answers in its place.
 * `ends` is how a payment stands when its start is answered, in either unit.
 */
export class AssetModule {
  constructor(clock = { now: NOW }) {
    this.clock = clock;
    this.unit = dollar;
    this.units = 120000n;
    this.room = 376242n;
    /** The primary's price, and how long it holds one for a payment. */
    this.price = { units: 3n, sats: 5n };
    this.holds = MINUTE;
    /** The history, newest first, and how many rows of it one page has at most. */
    this.rows = [];
    this.page = 100;
    this.quotes = new Map();
    this.invoices = new Map();
    this.requests = [];
    /** The engine's record of each payment, by hash, and how often it paid. */
    this.payments = new Map();
    this.paid = [];
    this.ends = "paid";
    this.switching = null;
    /** The code of every refusal while the module is not up. */
    this.down = null;
    this.faults = {};
    this.late = [];
    this.count = 0;
    /** Whether it says what time it is beside every time in an answer. Older ones do not. */
    this.tellsTime = false;
    const route = (name, act) => async (body, query) => {
      const run = () => this.timed(act.call(this, body ?? query));
      const fault = this.faults[name]?.shift();
      if (fault === "unsent") return lost();
      if (fault === "late") {
        this.late.push(run);
        return lost();
      }
      if (typeof fault === "function") return fault(run);
      const answer = this.down ? said(this.down, 503) : run();
      return fault === "unanswered" ? lost() : structuredClone(answer);
    };
    const either = (post, get) => (body, query) => (body ? post : get)(body, query);
    const inUnits = () => this.unit !== "bitcoin";
    this.routes = {
      "/x/assets/state": route("state", this.state),
      "/x/assets/history": route("history", this.history),
      "/x/assets/send/quote": route("price", this.priceSend),
      "/x/assets/send": either(route("start", this.start), route("look", this.look)),
      "/x/assets/receive/quote": route("offer", this.priceReceive),
      "/x/assets/receive": either(route("ask", this.ask), route("track", this.track)),
      "/channels": () => [inUnits() ? assetChannel : plainChannel],
      "/balance": () => (inUnits() ? { onchain: 24000, lightning: 0, assetChannelSats: 21000 } : holdsBitcoin["/balance"]),
      "/liquidity": () => ({ maxSendableSats: inUnits() ? 0 : 190000 }),
      "/payments": () => [...this.payments.values()],
      // The time of an invoice is in whole seconds.
      "/invoices": () => [...this.invoices.values()].filter((invoice) => invoice.own)
        .map(({ own, msat, createdAt, ...invoice }) => ({ ...invoice, createdAt: Math.floor(createdAt / 1000) })),
      "/receive/requests": (body) => {
        if (!body) return { requests: this.requests };
        const request = { ...body.request, createdAt: this.clock.now };
        this.requests.push(request);
        return { request };
      },
      "/invoice/decode": ({ bolt11 }) => {
        const invoice = this.invoices.get(bolt11);
        if (!invoice) return refusal("INVALID_INVOICE", { module: false, status: 400 });
        const { paymentHash, amountSats, createdAt, expiry, description } = invoice;
        return { paymentHash, amountSats, timestamp: createdAt / 1000, expiry, description };
      },
      "/invoice/create": ({ amountSats = null, description, expirySecs }) => {
        const { bolt11, paymentHash } = this.invoice({ sats: amountSats, description, expiry: expirySecs, own: true });
        return { bolt11, paymentHash };
      },
      "/payment": (body, query) => (this.faults.known?.shift() ? lost() : this.known(query)),
      "/payment/estimate": { estimatedFeeSats: 2 },
      "/invoice/pay-safe": ({ bolt11, amountSats }) => {
        const { paymentHash, msat } = this.invoices.get(bolt11);
        const status = ENGINE_STATUS[this.ends];
        if (status !== "FAILED") this.paid.push(paymentHash);
        const payment = {
          paymentHash, direction: "OUTGOING", status, feeSats: 2, createdAt: this.clock.now,
          amountSats: Number(roundedUp(msat ?? BigInt(amountSats) * 1000n, 1000n)) + 2,
        };
        this.payments.set(paymentHash, payment);
        return payment;
      },
    };
  }

  /** An answer or a refusal with the module's own time beside the times in it. */
  timed(answer) {
    if (!this.tellsTime) return answer;
    const { now } = this.clock;
    const { refused } = answer;
    if (refused) return refused.details?.retryAt ? { refused: { ...refused, details: { ...refused.details, now } } } : answer;
    return answer.expiresAt || answer.rows ? { ...answer, now } : answer;
  }
  /** An ID as the module gives them. */
  newId(start) {
    return numbered(++this.count, start);
  }
  /** An invoice, told apart from the others by its last words. The engine leaves a part of a sat out of its amount. */
  invoice({ sats = 10000, msat = sats === null ? null : BigInt(sats) * 1000n, description = "Coffee", expiry = 3600, own = false } = {}) {
    const number = this.invoices.size + 1;
    const words = Array.from({ length: 111 }, (_, at) => (at < 107 ? 0 : (number >> (5 * (110 - at))) & 31));
    const amount = msat === null ? "" : msat % 100n ? `${msat * 10n}p` : `${msat / 100n}n`;
    const bolt11 = bech32Encode(`lnbc${amount}`, words);
    const paymentHash = numbered(number, "ab");
    const invoice = {
      bolt11, paymentHash, msat, description, expiry, own, status: "PENDING", createdAt: this.clock.now,
      ...(msat === null ? {} : { amountSats: Number(msat / 1000n) }),
    };
    this.invoices.set(bolt11, invoice);
    return invoice;
  }
  invoiceOf(paymentHash) {
    return [...this.invoices.values()].find((invoice) => invoice.paymentHash === paymentHash);
  }
  endOf(invoice) {
    return invoice.createdAt + invoice.expiry * 1000;
  }
  /** Lets the requests that were late come in. */
  arrive() {
    for (const run of this.late.splice(0)) run();
  }
  /** The module starts anew: its rows are kept, and a quote that has none is over. */
  restart() {
    const kept = new Set(this.rows.map((row) => row.id));
    for (const id of [...this.quotes.keys()]) if (!kept.has(id)) this.quotes.delete(id);
  }

  // What the wallet holds, and its rows.

  state() {
    const { switching: conversion } = this;
    if (this.unit === "bitcoin") return { ...holdsBitcoin["/x/assets/state"], conversion };
    const [units, room] = [String(this.units), String(this.room)];
    return state({
      unit: this.unit, conversion,
      assetBalance: { totalUnits: units, availableUnits: units, receivableUnits: room, sendablePayments: 41, onChainUnits: "0" },
      send: { maxUnits: units, reason: null }, receive: { maxUnits: room, reason: null },
    });
  }
  history({ before, limit = "100" }) {
    for (const row of this.rows) this.expire(row);
    const from = before === undefined ? 0 : this.rows.findIndex((row) => `after ${row.id}` === before) + 1;
    const rows = this.rows.slice(from, from + Math.min(Number(limit), this.page));
    return { rows, next: from + rows.length < this.rows.length ? `after ${rows.at(-1).id}` : null };
  }
  add(row) {
    const { now } = this.clock;
    const full = { at: now, updatedAt: now, assetId: this.unit.assetId, unit: this.unit, feeUnits: "0", txid: null, ...row };
    this.rows.unshift(full);
    return full;
  }

  /** What the engine knows of a payment, in either unit. */
  known({ paymentHash }) {
    return this.payments.get(paymentHash) ?? refusal("NOT_FOUND", { module: false, status: 404 });
  }

  // Paying.

  cost(msat) {
    const units = roundedUp(msat * this.price.units, this.price.sats * 1000n);
    const fee = units / 200n + 1n;
    return { units, fee, total: units + fee };
  }
  sent(paymentHash) {
    return this.rows.find((row) => row.kind === "send" && row.paymentHash === paymentHash);
  }
  /**
   * How an invoice was paid before, or undefined. What was paid in bitcoin the
   * module knows for a day, and when it starts a payment for good.
   */
  before(paymentHash, starting) {
    const { phase = "failed" } = this.sent(paymentHash) ?? {};
    if (phase !== "failed") return phase;
    const { auxiliary, status, createdAt } = this.payments.get(paymentHash) ?? {};
    if (auxiliary || !["PENDING", "COMPLETED"].includes(status)) return undefined;
    if (status === "PENDING") return "sending";
    return starting || this.clock.now < createdAt + DAY ? "paid" : undefined;
  }
  /** Why no payment of this invoice begins, or undefined. */
  stopped(paymentHash, total, starting = false) {
    const phase = this.before(paymentHash, starting);
    if (phase) return said("ALREADY_PAID", 409, { phase });
    if (this.switching) return said("SWITCH_IN_PROGRESS");
    if (this.unit === "bitcoin") return said("NO_CHANNEL");
    return total > this.units ? said("INSUFFICIENT_OUTBOUND") : undefined;
  }
  priceSend({ request, amountUnits }) {
    const invoice = this.invoices.get(request);
    if (!invoice) return said("BAD_INVOICE", 400);
    if (this.clock.now >= this.endOf(invoice)) return said("INVOICE_EXPIRED", 400);
    if ((invoice.msat === null) !== (amountUnits !== undefined))
      return said(amountUnits === undefined ? "AMOUNT_REQUIRED" : "INVALID_PARAMS", 400);
    const msat = invoice.msat ?? ((BigInt(amountUnits) * this.price.sats) / this.price.units) * 1000n;
    // Worth less than a sat, or less than a unit.
    if (msat === 0n || msat * this.price.units < this.price.sats * 1000n) return said("RATE_TOO_COARSE");
    if (invoice.own) return said("OWN_INVOICE");
    const { units, fee, total } = this.cost(msat);
    const { paymentHash, description } = invoice;
    const stopped = this.stopped(paymentHash, total);
    if (stopped) return stopped;
    const quoteId = this.newId("5d");
    const expiresAt = Math.min(this.clock.now + this.holds, this.endOf(invoice));
    this.quotes.set(quoteId, { assetId: this.unit.assetId, paymentHash, description, msat, expiresAt });
    return {
      quoteId, paymentHash, assetId: this.unit.assetId, amountUnits: String(units), feeUnits: String(fee), totalUnits: String(total),
      sats: Number(roundedUp(msat, 1000n)), carrierSats: 354, expiresAt,
    };
  }
  start({ quoteId, maxUnits }) {
    const before = this.rows.find((row) => row.kind === "send" && row.quoteId === quoteId);
    if (before) return this.payment(before);
    const quote = this.quotes.get(quoteId);
    if (!quote || this.clock.now >= quote.expiresAt) return said("QUOTE_EXPIRED", 410);
    const { paymentHash, description, msat } = quote;
    const { units, fee, total } = this.cost(msat);
    const stopped = this.stopped(paymentHash, total, true);
    if (stopped) return stopped;
    if (quote.assetId !== this.unit.assetId) return said("NO_CHANNEL");
    if (total > BigInt(maxUnits)) return said("QUOTE_CHANGED");
    const row = this.add({
      id: quoteId, quoteId, kind: "send", phase: "failed", units: String(units), feeUnits: String(fee),
      sats: Number(roundedUp(msat, 1000n)), paymentHash, description,
    });
    this.settle(row, this.ends);
    return this.payment(row);
  }
  look({ paymentHash }) {
    const row = this.sent(paymentHash);
    return row ? { ...this.payment(row), preimage: row.phase === "paid" ? PREIMAGE : null } : said("NOT_FOUND", 404);
  }
  payment({ quoteId, paymentHash, phase, assetId, units, feeUnits, sats }) {
    return { quoteId, paymentHash, phase, assetId, amountUnits: units, feeUnits, totalUnits: String(BigInt(units) + BigInt(feeUnits)), sats };
  }
  /** How a payment stands from now on. Its units are gone until it has failed. */
  settle(row, phase) {
    const total = BigInt(row.units) + BigInt(row.feeUnits);
    if (row.phase === "failed" && phase !== "failed") {
      this.units -= total;
      this.paid.push(row.paymentHash);
    } else if (row.phase !== "failed" && phase === "failed") {
      this.units += total;
      this.paid.splice(this.paid.indexOf(row.paymentHash), 1);
    }
    Object.assign(row, { phase, updatedAt: this.clock.now });
    const { paymentHash, at: createdAt, sats: auxiliaryValueSats } = row;
    this.payments.set(paymentHash, {
      paymentHash, direction: "OUTGOING", status: ENGINE_STATUS[phase], amountSats: 354, feeSats: 1, auxiliary: true, auxiliaryValueSats, createdAt,
    });
  }

  // Being paid.

  priceReceive({ assetId, amountUnits }) {
    if (assetId !== this.unit.assetId) return said("NO_CHANNEL");
    if (this.switching) return said("SWITCH_IN_PROGRESS");
    const units = BigInt(amountUnits);
    if (units > this.room) return said("INSUFFICIENT_INBOUND");
    // The primary takes the units back out of the amount, so it is not in whole sats.
    const msat = roundedUp(units * this.price.sats * 1000n, this.price.units);
    const quoteId = this.newId("4e");
    const quote = {
      quoteId, assetId, amountUnits, openingFeeUnits: "0", netUnits: amountUnits, invoiceSats: Number(msat / 1000n), opensChannel: false,
      expiresAt: this.clock.now + 10 * MINUTE,
    };
    this.quotes.set(quoteId, { ...quote, msat });
    return quote;
  }
  ask({ quoteId, description }) {
    if (!this.asked(quoteId)) {
      const quote = this.quotes.get(quoteId);
      if (!quote || this.clock.now >= quote.expiresAt) return said("QUOTE_EXPIRED", 410);
      if (quote.assetId !== this.unit.assetId) return said("NO_CHANNEL");
      // The invoice ends with its price.
      const expiry = Math.floor((quote.expiresAt - this.clock.now) / 1000);
      const { paymentHash } = this.invoice({ msat: quote.msat, description, expiry, own: true });
      this.add({ id: quoteId, kind: "receive", phase: "waiting", units: quote.amountUnits, sats: quote.invoiceSats, paymentHash, description });
    }
    return this.requested(this.asked(quoteId));
  }
  asked(key) {
    return this.rows.find((row) => row.kind === "receive" && [row.paymentHash, row.id].includes(key));
  }
  track({ paymentHash }) {
    const row = this.asked(paymentHash);
    return row ? this.requested(row) : said("NOT_FOUND", 404);
  }
  requested(row) {
    this.expire(row);
    const { id: quoteId, paymentHash, phase, assetId, units } = row;
    const invoice = this.invoiceOf(paymentHash);
    return {
      quoteId, paymentHash, phase, assetId, amountUnits: this.quotes.get(quoteId)?.amountUnits ?? units,
      receivedUnits: phase === "paid" ? units : "0", bolt11: invoice.bolt11, expiresAt: this.endOf(invoice),
    };
  }
  expire(row) {
    if (row.kind !== "receive" || row.phase !== "waiting" || this.payments.has(row.paymentHash)) return;
    if (this.clock.now >= this.endOf(this.invoiceOf(row.paymentHash))) Object.assign(row, { phase: "expired", updatedAt: this.clock.now });
  }
  /** The engine takes the payment of a request, whose units are counted later. */
  take(paymentHash) {
    const { sats: amountSats } = this.asked(paymentHash);
    Object.assign(this.invoiceOf(paymentHash), { status: "PAID", auxiliary: true });
    this.payments.set(paymentHash, { paymentHash, direction: "INCOMING", status: "COMPLETED", amountSats, auxiliary: true, createdAt: this.clock.now });
  }
  /** Somebody pays the request. */
  pay(paymentHash, units = this.asked(paymentHash).units) {
    this.take(paymentHash);
    Object.assign(this.asked(paymentHash), { phase: "paid", units, updatedAt: this.clock.now });
    this.units += BigInt(units);
  }
  /** Its payer's node takes the units back on chain. The engine goes on calling it paid. */
  takeBack(paymentHash) {
    const row = this.asked(paymentHash);
    if (row.phase === "paid") this.units -= BigInt(row.units);
    Object.assign(row, { phase: "lost", updatedAt: this.clock.now });
  }
}

/** A wallet that pays and is paid in units, over either transport, and the module behind it. */
export function payingWallet({ module = new AssetModule(), ...options } = {}) {
  return { ...assetWallet(module.routes, { ...options, clock: module.clock }), module };
}
