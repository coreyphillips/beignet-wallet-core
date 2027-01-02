import type { AssetUnit, Network, WalletSnapshot } from "./index.js";

export interface AssetOffer extends AssetUnit {
  bid: string | null;
  ask: string | null;
  priceAt: number | null;
  now: number;
}
interface Limit { maxUnits: string | null; reason: string | null }
interface Progress { confirmations: number | null; needed: number; reason: string | null }
export interface AssetRow {
  assetId: string;
  unit: AssetUnit;
  offered: boolean | null;
  stage: "none" | "setting-up" | "ready" | "closing" | "wrong";
  reason: string | null;
  progress: Progress & { step: "asking" | "opening" | "filling" | "switching" | "switching-back" | "closing" } | null;
  balance: {
    units: string | null;
    inChannels: string | null;
    onChain: string | null;
    arriving: string | null;
    sending: string;
    reason: string | null;
  };
  send: Limit;
  receive: Limit;
}
interface Scope { walletId: string; network: Network }
export interface AssetBalances extends Scope {
  available: boolean;
  upgraded: boolean;
  selected: string;
  recoveryChange?: "peer-storage" | "quorum-blocked" | null;
  keptForClaimsSats?: number;
  nodeId: string | null;
  reason: string | null;
  assets: AssetRow[];
  offers: { at: number | null; reason: string | null } | null;
  now: number;
}
export interface AssetEntry extends Scope {
  id: string;
  at: number;
  kind: "send" | "receive" | "hold" | "swap" | "switch" | "onchain" | "close";
  assetId: string | null;
  unit: AssetUnit | null;
  txid: string | null;
  quoteId?: string;
  phase?: string;
  status?: "pending" | "done" | "failed";
  from?: string;
  to?: string;
  gives?: number | string;
  gets?: number | string;
  units?: string | null;
  feeUnits?: string;
  feeSats?: number;
  reason?: string | null;
  sats?: number | null;
  paymentHash?: string;
  description?: string | null;
  movesSats?: number;
}
export interface AssetHistory extends Scope {
  unit: string;
  rows: AssetEntry[];
  next: string | null;
  now: number;
}
type Timed = { quoteId: string; now: number; expiresAt: number };
type Setup = { assetId: string; keepsSats: number; buysSats: number; feeSats: number; movesSats: number; receiveUnits: string };
export type AssetSetupQuote = Timed & Setup & { blocks: number };
export type AssetSetup = Setup & Progress & {
  id: string;
  phase: "asking" | "opening" | "filling" | "switching" | "done" | "failed" | "cancelled";
  units: string | null;
  now: number;
};
type Swap = { from: string; to: string; gives: number | string; gets: number | string; feeSats: number; rate: string };
export type AssetSwapQuote = Timed & Swap;
export type AssetSwap = Swap & {
  id: string;
  paymentHash: string;
  status: "pending" | "done" | "failed";
  reason: string | null;
  now: number;
};
type Invoice = { assetId: string; amountUnits: string };
export type AssetReceiveQuote = Timed & Invoice & {
  openingFeeUnits: string;
  netUnits: string;
  invoiceSats: number;
  opensChannel: boolean;
};
export type AssetInvoice = Timed & Invoice & {
  paymentHash: string;
  receivedUnits: string;
  phase: "waiting" | "paid" | "expired" | "lost";
  bolt11: string;
};
type Payment = Invoice & { paymentHash: string; feeUnits: string; totalUnits: string; sats: number };
export type AssetSendQuote = Timed & Payment & { carrierSats: number };
export type AssetSent = Payment & { quoteId: string; phase: "sending" | "paid" | "failed" | "uncertain" };
type Chain = { assetId: string; units: string; feeSats: number; alongSats: number; totalSats: number; satsPerVbyte: number };
export type AssetChainQuote = Timed & Chain & {
  unit: AssetUnit;
  freedSats: number;
  fromBalanceSats: number;
  replaces: string | null;
};
export type AssetChainSend = Chain & Progress & {
  id: string;
  quoteId: string;
  txid: string | null;
  phase: "sending" | "confirming" | "delivering" | "done" | "failed" | "uncertain";
  now: number;
};

type Action<T, R> = (input: T, signal?: AbortSignal) => Promise<R>;
type Quote = { quoteId: string };
type PaymentKey = { paymentHash: string };
type SwapInput = { from: string; to: string } & ({ gives: string | number; gets?: never } | { gets: string | number; gives?: never });
export interface PairedAssets {
  state(signal?: AbortSignal): Promise<AssetBalances>;
  offers(signal?: AbortSignal): Promise<AssetOffer[]>;
  history: Action<{ unit: string; before?: string; limit?: string }, AssetHistory>;
  select: Action<{ unit: string }, { selected: string }>;
  holdQuote: Action<{ assetId: string; receiveUnits?: string }, AssetSetupQuote>;
  hold: Action<Quote, AssetSetup>;
  holdCancel: Action<{ id: string }, AssetSetup>;
  swapQuote: Action<SwapInput, AssetSwapQuote>;
  swap: Action<Quote, AssetSwap>;
  swapStatus: Action<{ id: string }, AssetSwap>;
  receiveQuote: Action<Invoice, AssetReceiveQuote>;
  receive: Action<Quote & { description?: string }, AssetInvoice>;
  receiveStatus: Action<PaymentKey, AssetInvoice>;
  sendQuote: Action<{ assetId: string; request: string; amountUnits?: string }, AssetSendQuote>;
  send: Action<Quote & { maxUnits: string }, AssetSent>;
  sendStatus: Action<PaymentKey, AssetSent>;
  chainQuote: Action<{ assetId: string; address: string; satsPerVbyte?: number }, AssetChainQuote>;
  chainSend: Action<Quote & { maxFeeSats: number }, AssetChainSend>;
  chainStatus: Action<Quote, AssetChainSend>;
}
export function createPairedAssets(options: Scope & {
  canSpend: () => boolean;
  request: (payload: object, signal?: AbortSignal) => Promise<unknown>;
}): PairedAssets;
export function projectAssetSnapshot(snapshot: WalletSnapshot, state: AssetBalances, rows: AssetEntry[]): WalletSnapshot;
