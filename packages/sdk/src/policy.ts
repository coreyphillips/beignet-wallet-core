import { bech32Decode, parsePayment, type Network, type SendReview } from "./core/index.js";

/** Assign provenance from the input event. Never accept it from request text or URL parameters. */
export type PaymentSource = "camera" | "tap" | "link" | "paste" | "image" | "manual" | "pubky";
export interface PaymentInput {
  readonly source: PaymentSource;
  readonly request: string;
}

/** Deep links can prefill a review. Only verified device events can be camera scans or NFC taps. */
export function normalizePaymentLink(url: string | null | undefined): PaymentInput | null {
  const text = url?.trim();
  if (!text || !/^(bitcoin|lightning):/i.test(text)) return null;
  const request = text.replace(/^lightning:/i, "").trim();
  return request && !/^bitcoin:$/i.test(request) ? Object.freeze({ source: "link", request }) : null;
}

// Read tagged fields only for matching activity and filtering short-lived
// endpoints. The engine remains responsible for invoice verification.
export function invoiceDetails(invoice: string) {
  const decoded = bech32Decode(invoice, { maxLength: invoice.length });
  if (!decoded.ok || decoded.encoding !== "bech32" || decoded.data.length < 111) return null;
  const words = decoded.data;
  const end = words.length - 104; // signature
  const timestamp = words.slice(0, 7).reduce((n, word) => n * 32 + word, 0);
  let expiry = 3600;
  let paymentHash: string | undefined;
  for (let i = 7; i < end;) {
    if (i + 3 > end) return null;
    const tag = words[i];
    const length = words[i + 1] * 32 + words[i + 2];
    i += 3;
    if (i + length > end) return null;
    if (tag === 1 && length === 52) {
      const bits = words.slice(i, i + length).reduce((n, word) => (n << 5n) | BigInt(word), 0n);
      paymentHash = (bits >> 4n).toString(16).padStart(64, "0");
    }
    if (tag === 6) expiry = words.slice(i, i + length).reduce((n, word) => n * 32 + word, 0);
    i += length;
  }
  const expiresAt = (timestamp + expiry) * 1000;
  return Number.isSafeInteger(expiresAt) ? { paymentHash, expiresAt } : null;
}

export interface AutoPayPolicy {
  enabled: boolean;
  /** Whole percent of the available balance, including the maximum fee. */
  percent: number;
  /** Separately opt in to verified payment terminal taps. */
  tapToPay?: boolean;
}

export interface AutoPayInput extends PaymentInput {
  review: SendReview;
  availableSats: number;
  policy: AutoPayPolicy;
  /** Current time in milliseconds. */
  now?: number;
}

const routeAdvisories = new Set([
  "Long route may be less reliable",
  "Fees exceed 3% of payment amount",
  "Low success probability based on historical data",
]);

/**
 * Decide eligibility only. Check again in the foreground against a fresh
 * device-wallet balance and the user's current preferences before dispatch.
 */
export function canAutoPay({ source, request, review, availableSats, policy, now = Date.now() }: AutoPayInput): boolean {
  if (policy?.enabled !== true || (source !== "camera" && !(source === "tap" && policy.tapToPay === true)))
    return false;
  if (!Number.isInteger(policy.percent) || policy.percent <= 0 || policy.percent > 100 ||
      !Number.isSafeInteger(availableSats) || availableSats <= 0) return false;
  if (review?.route !== "lightning" || review.method || review.max || !Array.isArray(review.warnings) || !Number.isFinite(now) ||
      !Number.isFinite(review.expiresAt) || review.expiresAt <= now) return false;

  const parsed = parsePayment(request, { now });
  if (parsed.kind !== "bolt11" && parsed.kind !== "onchain") return false;
  const invoice = parsed.kind === "bolt11" ? parsed : parsed.lightning;
  if (invoice?.kind !== "bolt11" || !invoice.amountSats || invoice.amountSats !== review.amountSats ||
      review.destination !== invoice.invoice) return false;
  const details = invoiceDetails(invoice.invoice);
  if (!details?.paymentHash || details.expiresAt <= now) return false;

  const { amountSats, feeSats, totalSats } = review;
  if (!Number.isSafeInteger(feeSats) || feeSats < 0 || !Number.isSafeInteger(totalSats) ||
      amountSats + feeSats !== totalSats ||
      BigInt(totalSats) * 100n > BigInt(availableSats) * BigInt(policy.percent)) return false;
  const warnings = parsed.warnings.concat(invoice.warnings);
  return warnings.every(w => w.code === "CASE_FOLDED_FROM_QR") &&
    review.warnings.every(message => routeAdvisories.has(message) || warnings.some(w => w.message === message));
}

/** Recognize a bare canonical Pubky key, pubky<key> or pubky://<key>. Performs no lookup. */
export function parsePubky(text: string): string | null {
  const value = text.trim();
  const key = value.length === 52 ? value : value.replace(/^pubky(:\/\/)?/, "");
  return /^[ybndrfg8ejkmcpqxot1uwisza345h769]{51}[yo]$/.test(key) && parsePayment(value).kind === "invalid"
    ? key : null;
}

/** One already resolved entry from a Paykit payment list. */
export interface PaymentEndpoint {
  appId: string;
  identifier: string;
  payload: string;
}

export interface PayableEndpoint {
  rail: "lightning" | "bitcoin";
  request: string;
  amountSats: number | null;
  endpoint: PaymentEndpoint;
}

function payloadText(payload: string): string {
  const text = payload.trim();
  if (!text.startsWith("{")) return text;
  try {
    const { value } = JSON.parse(text);
    return typeof value === "string" ? value.trim() : "";
  } catch { return ""; }
}

/** Return compatible invoices with at least a minute left, then addresses, preserving list order within each group. */
export function payableEndpoints(endpoints: readonly PaymentEndpoint[], network: Network, now = Date.now()): PayableEndpoint[] {
  const chain = network === "mainnet" ? "bitcoin" : network;
  const lightning: PayableEndpoint[] = [];
  const bitcoin: PayableEndpoint[] = [];
  if (!["mainnet", "testnet", "regtest"].includes(network) || !Number.isFinite(now)) return [];
  for (const endpoint of endpoints) {
    if (typeof endpoint?.payload !== "string") continue;
    const request = payloadText(endpoint.payload);
    const parsed = parsePayment(request, { network, now });
    if (endpoint.identifier === "btc-lightning-bolt11" && parsed.kind === "bolt11") {
      const details = invoiceDetails(parsed.invoice);
      if (!details?.paymentHash || details.expiresAt - now < 60_000) continue;
      lightning.push({ rail: "lightning", request: parsed.invoice, amountSats: parsed.amountSats, endpoint });
    } else if (parsed.kind === "onchain" && !parsed.lightning && !parsed.funding &&
        ["p2tr", "p2wpkh", "p2sh", "p2pkh"].some(type => endpoint.identifier === "btc-" + chain + "-" + type)) {
      bitcoin.push({ rail: "bitcoin", request, amountSats: parsed.amountSats ?? null, endpoint });
    }
  }
  return lightning.concat(bitcoin);
}

/** Only for a refused Lightning review. Never use after dispatch. Each option requires a new review. */
export function reviewAlternatives(options: readonly PayableEndpoint[], at: number, errorCode: string,
  amountSats: number): PayableEndpoint[] {
  const current = options[at];
  if (current?.rail !== "lightning" || !["NO_ROUTE", "INSUFFICIENT_FUNDS", "INVOICE_EXPIRED"].includes(errorCode) ||
      !Number.isSafeInteger(amountSats) || amountSats <= 0 ||
      (current.amountSats !== null && current.amountSats !== amountSats)) return [];
  return options.slice(at + 1).filter(option => option.amountSats === null || option.amountSats === amountSats);
}
