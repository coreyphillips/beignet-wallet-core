export { createWalletApp } from "./app.js";
export type { WalletApp, WalletOptions, NewWallet, RestoreWallet, SessionStore, ResumeResult } from "./app.js";
export { embedded, host } from "./adapters.js";
export type { WalletAdapter, WalletConnection, Purpose, EmbeddedRuntime } from "./adapters.js";
export type { WalletSession, WalletState, Capabilities } from "./session.js";
export { isShareable } from "./payments.js";
export { normalizePaymentLink, canAutoPay, parsePubky, payableEndpoints, reviewAlternatives } from "./policy.js";
export type {
  PaymentSource, PaymentInput, AutoPayPolicy, AutoPayInput, PaymentEndpoint, PayableEndpoint,
} from "./policy.js";
export type { OfflineDraft, OfflineDraftStore } from "./payments.js";
export { paymentNotes, paymentNoteKeys, canAnnotate } from "./notes.js";
export type { PaymentNote, PaymentNoteStore } from "./notes.js";
export {
  WalletError, parsePayment, parsePrimaryUri, validatePrimaryUri, parsePrimaryFallback,
  buildBip21, parseSats, formatSats, btcStringToSats, satsToBtcString, MAX_FEE_RATE,
} from "./core/index.js";
export type * from "./core/index.js";
