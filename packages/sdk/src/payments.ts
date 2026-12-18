import {
  WalletError, parsePayment, parseSats,
  type Activity, type DrainInput, type MaxInput, type ReceiveInput,
  type ReceiveQuote, type ReceiveRequest, type ReceiveStatus, type SendInput,
  type SendResult, type SendReview, type WalletClientInterface,
} from "./core/index.js";
import { invoiceDetails } from "./policy.js";
import { freeze } from "./utils.js";

export interface OfflineDraft {
  id: string;
  mode: "offline";
  amountSats: number;
  description: string;
  peer?: string;
}

/** Secure, durable storage. Reject failed writes and unreadable entries. */
export interface OfflineDraftStore {
  load(scope: string): Promise<OfflineDraft | null>;
  save(scope: string, draft: OfflineDraft): Promise<void>;
  clear(scope: string): Promise<void>;
}

export interface PaymentContext {
  client: WalletClientInterface;
  history: ReturnType<typeof createPaymentHistory>;
  run<T>(operation: () => Promise<T>, options?: { fresh?: boolean; refreshAfter?: boolean }): Promise<T>;
  activity(): readonly Activity[];
  isActive(): boolean;
  assertFresh(): void;
  offlineScope: string;
  offlineStore?: OfflineDraftStore;
  directFunding: boolean;
  now(): number;
}

interface Hold {
  scope: string;
  since: number;
  state: "calling" | "pending" | "uncertain" | "completed";
  id?: string;
  paymentHash?: string;
  txid?: string;
  composite?: string;
}

/** Shared by a wallet app across session changes. The engine owns durable records. */
export function createPaymentHistory() {
  return new Map<string, Hold>();
}

function identity(request: string, now: number) {
  const parsed = parsePayment(request, { now });
  const invoice = parsed.kind === "onchain" ? parsed.lightning : parsed;
  if (invoice?.kind === "bolt11") {
    const hash = invoiceDetails(invoice.invoice)?.paymentHash;
    return { key: "ln:" + (hash ?? invoice.invoice), once: true, hash };
  }
  if (parsed.kind === "onchain") {
    return { key: parsed.address + ":" + (parsed.amountSats ?? ""), once: !!parsed.amountSats };
  }
  // Demo inputs and future formats still go through the client's parser.
  return { key: String(request).trim(), once: false };
}

type Identity = ReturnType<typeof identity>;

function checkRequest(ctx: PaymentContext, { key, once, hash }: Identity) {
  const hold = ctx.history.get(key);
  if (!hold && !hash) return;
  const duplicate = () => new WalletError("Check Activity before paying this request again.", "ALREADY_SUBMITTED");
  if (hold?.state === "calling" || hold?.state === "completed") throw duplicate();
  const own = (row: Activity) => hold?.scope === ctx.offlineScope && (
    (hold.id && (row.id === "submission:" + hold.id || row.id === "drain:" + hold.id || row.id === hold.id)) ||
    (hold.txid && row.txid === hold.txid) ||
    (hold.composite && row.channelSend?.id === hold.composite)
  );
  const knownHash = hash ?? hold?.paymentHash;
  const rows = ctx.activity().filter(row => row.kind === "sent" &&
    (own(row) || (knownHash && row.paymentHash?.toLowerCase() === knownHash)));
  const paid = once && rows.some(row => row.status === "completed");
  const open = rows.find(row => row.status === "pending" || row.status === "uncertain");
  if (paid || open) {
    if (paid || !hold) ctx.history.set(key, {
      state: paid ? "completed" : "pending", scope: ctx.offlineScope,
      since: open?.timestamp ?? ctx.now(), id: open?.id,
    });
    throw duplicate();
  }
  // An older failure with the same invoice hash cannot release a new attempt.
  if (hold && !rows.some(row => (row.status === "failed" || row.status === "completed") &&
      (own(row) || (hold.scope === ctx.offlineScope && row.timestamp >= hold.since)))) throw duplicate();
  ctx.history.delete(key);
}

/** Stop displaying the payment code as soon as any receipt, ambiguity or expiry is observed. */
export function isShareable(request: ReceiveRequest, status?: ReceiveStatus): boolean {
  return !!request.uri && Number.isFinite(request.expiresAt) && request.expiresAt > Date.now() &&
    request.bitcoinTracking !== "ambiguous" && (!status || (status.phase === "waiting" &&
      (!status.paymentHash || status.paymentHash === request.paymentHash)));
}

function checkExpiry(quote: ReceiveQuote | SendReview, now: number) {
  if (!Number.isFinite(quote.expiresAt) || quote.expiresAt <= now)
    throw new WalletError("Review the expired quote again.", "QUOTE_EXPIRED");
}

function checkDraft(draft: OfflineDraft, input: ReceiveInput) {
  if (draft?.mode !== "offline" || typeof draft.id !== "string" || !/^[a-zA-Z0-9_-]{16,160}$/.test(draft.id) ||
      !Number.isSafeInteger(draft.amountSats) || draft.amountSats <= 0 || typeof draft.description !== "string" ||
      (draft.peer !== undefined && (typeof draft.peer !== "string" || !/^0[23][a-f0-9]{64}$/i.test(draft.peer)))) {
    throw new WalletError("Cannot read the saved offline request. Check Activity.", "INVALID_OFFLINE_DRAFT");
  }
  if ((input.requestId !== undefined && input.requestId !== draft.id) ||
      (input.amountSats != null && parseSats(input.amountSats) !== draft.amountSats) ||
      (input.description !== undefined && input.description.trim() !== draft.description) ||
      (input.peer !== undefined && input.peer !== draft.peer)) {
    throw new WalletError("Resume the saved offline request first.", "OFFLINE_REQUEST_PENDING");
  }
}

export function createPayments(ctx: PaymentContext) {
  const { client, history, offlineScope } = ctx;
  const reviews = new WeakMap<SendReview, Identity>();
  const quotes = new WeakSet<ReceiveQuote>();
  const watchers = new Set<() => void>();
  let disposed = false;
  let offlineBusy = false;

  function checkMethod(review: SendReview) {
    if (review.method === "direct-funding" && !ctx.directFunding) {
      throw new WalletError("Direct funding is unavailable for this wallet.", "DIRECT_FUNDING_UNAVAILABLE");
    }
  }

  function prepare(request: string, getReview: () => Promise<SendReview>) {
    return ctx.run(async () => {
      const target = identity(request, ctx.now());
      checkRequest(ctx, target);
      let review: SendReview;
      try {
        review = await getReview();
      } catch (error) {
        if ((error as WalletError)?.code === "ALREADY_SUBMITTED" && !history.has(target.key)) {
          history.set(target.key, { scope: offlineScope, since: ctx.now(), state: "uncertain" });
        }
        throw error;
      }
      checkMethod(review);
      checkExpiry(review, ctx.now());
      reviews.set(review, target);
      return freeze(review);
    }, { fresh: true });
  }

  function send(review: SendReview) {
    return ctx.run(async () => {
      const target = reviews.get(review);
      if (!target) throw new WalletError("Review this payment in the current wallet.", "INVALID_REVIEW");
      reviews.delete(review);
      checkMethod(review);
      checkExpiry(review, ctx.now());
      checkRequest(ctx, target);
      const { key, once } = target;
      const since = ctx.now();
      history.set(key, { scope: offlineScope, since, id: review.id, state: "calling" });
      let result: SendResult;
      try {
        result = await client.send(review);
        if (!["completed", "failed", "pending", "uncertain"].includes(result?.status))
          throw new WalletError("The payment result is unknown.", "RESULT_UNCERTAIN");
      } catch (error) {
        // Only known pre-dispatch refusals release the hold. A transport
        // exception after dispatch cannot authorize another route or retry.
        if ((error as WalletError)?.code === "DUPLICATE_PAYMENT") {
          history.set(key, { scope: offlineScope, since, state: "uncertain", paymentHash: target.hash });
          throw error;
        }
        if ((error as { beforeDispatch?: boolean })?.beforeDispatch === true ||
            ["INVALID_REVIEW", "REVIEW_CHANGED", "QUOTE_EXPIRED"].includes((error as WalletError)?.code)) {
          history.delete(key);
          throw error;
        }
        result = {
          id: review.id, status: "uncertain", amountSats: review.amountSats,
          feeSats: review.feeSats, feeEstimated: true,
          message: "The payment may still complete. Check Activity before sending again.",
        };
      }
      if (result.status === "failed" || (result.status === "completed" && !once)) history.delete(key);
      else history.set(key, {
        scope: offlineScope, since, state: result.status, id: result.id || review.id,
        txid: result.txid, composite: result.channelSend?.id, paymentHash: result.paymentHash,
      });
      return freeze(result);
    }, { fresh: true, refreshAfter: true });
  }

  async function offline<T>(operation: (store: OfflineDraftStore, pending: OfflineDraft | null) => Promise<T>) {
    if (!ctx.offlineStore) throw new WalletError("Offline requests require durable draft storage.", "RECEIVE_UNAVAILABLE");
    if (offlineBusy) throw new WalletError("Another offline request is in progress.", "RECEIVE_BUSY");
    offlineBusy = true;
    try {
      const pending = await ctx.offlineStore.load(offlineScope);
      return await operation(ctx.offlineStore, pending);
    } finally {
      offlineBusy = false;
    }
  }

  function quoteOffline(input: ReceiveInput) {
    return offline(async (_, pending) => {
      if (pending !== null) {
        checkDraft(pending, input);
        if (pending.peer && (await client.getConfig()).primariesAvailable) {
          const { primaries } = await client.listPrimaries();
          if (!primaries.some(p => p.pubkey === pending.peer)) {
            throw new WalletError("The saved request's primary was removed.", "OFFLINE_PEER_REMOVED");
          }
        }
      }
      ctx.assertFresh();
      const next = await client.quoteReceive(pending ? {
        mode: "offline", amountSats: pending.amountSats, description: pending.description,
        requestId: pending.id, peer: pending.peer,
      } : input);
      if (next.mode !== "offline" || !next.amountSats || (pending && (
        next.id !== pending.id || next.amountSats !== pending.amountSats ||
        next.description !== pending.description || (pending.peer && next.peer !== pending.peer)
      ))) throw new WalletError("The wallet did not confirm the offline request.", "INVALID_RESPONSE");
      return next;
    });
  }

  function quoteReceive({ ...input }: ReceiveInput = {}) {
    return ctx.run(async () => {
      const quote = await (input.mode === "offline" ? quoteOffline(input) : client.quoteReceive(input));
      if (quote.mode === "offline" && input.mode !== "offline")
        throw new WalletError("Offline receiving requires explicit approval.", "INVALID_RESPONSE");
      checkExpiry(quote, ctx.now());
      quotes.add(quote);
      return freeze(quote);
    }, { fresh: true });
  }

  function receive(quote: ReceiveQuote) {
    return ctx.run(async () => {
      if (!quotes.delete(quote)) throw new WalletError("Review this request in the current wallet.", "INVALID_REVIEW");
      checkExpiry(quote, ctx.now());
      if (quote.mode !== "offline") return freeze(await client.receive(quote));
      return offline(async (store, pending) => {
        if (pending !== null) checkDraft(pending, { ...quote, requestId: quote.id });
        const draft: OfflineDraft = {
          id: quote.id, mode: "offline", amountSats: quote.amountSats!, description: quote.description,
          ...(quote.peer && { peer: quote.peer }),
        };
        checkDraft(draft, {});
        await store.save(offlineScope, draft);
        ctx.assertFresh();
        checkExpiry(quote, ctx.now());
        const request = await client.receive(quote).catch(async error => {
          // A matching request was already issued but is past its lifetime.
          // An interrupted transport or unknown result must keep the original ID.
          if (pending && (error as WalletError)?.code === "INVOICE_EXPIRED")
            await store.clear(offlineScope);
          throw error;
        });
        if (!request.offlineReceive || request.id !== draft.id || request.amountSats !== draft.amountSats)
          throw new WalletError("Cannot verify the offline request. Check Activity.", "INVALID_RESPONSE");
        // The request was issued. A failed cleanup leaves the same identity
        // available for recovery and must never suggest a second issuance.
        try { await store.clear(offlineScope); } catch { /* Resume this draft on the next read. */ }
        return freeze(request);
      });
    }, { fresh: true, refreshAfter: true });
  }

  function getReceiveStatus(request: ReceiveRequest) {
    return ctx.run(async () => freeze(await client.getReceiveStatus(request)));
  }

  function watchReceive(request: ReceiveRequest, listener: (status: ReceiveStatus) => void, onError?: (error: unknown) => void) {
    if (disposed) throw new WalletError("The wallet is closed.", "SESSION_CLOSED");
    let timer: ReturnType<typeof setTimeout>;
    function stop() {
      watchers.delete(stop);
      clearTimeout(timer);
    }
    const active = () => watchers.has(stop) && ctx.isActive();
    async function poll() {
      try {
        if (!active()) return;
        const status = await getReceiveStatus(request);
        if (!active()) return;
        if (status.phase === "completed") stop();
        listener(status);
      } catch (error) {
        if (active()) onError?.(error);
      } finally {
        if (watchers.has(stop)) timer = setTimeout(poll, 2000);
      }
    }
    watchers.add(stop);
    void poll();
    return stop;
  }

  return {
    quoteMax: ({ ...input }: MaxInput) => ctx.run(async () => {
      checkRequest(ctx, identity(input.request, ctx.now()));
      return freeze(await client.quoteMax(input));
    }, { fresh: true }),
    prepareSend: ({ ...input }: SendInput) => prepare(input.request, () => client.prepareSend(input)),
    prepareDrain: ({ address, forceCloseChannelId }: DrainInput) => prepare(address, () => {
      if (forceCloseChannelId === undefined) return client.prepareDrain({ address });
      if (client.demo) throw new WalletError("Force closing is unavailable in the demo.", "DRAIN_UNAVAILABLE");
      return client.prepareDrain({ address, forceCloseChannelId });
    }),
    send,
    getDrain: (id: string) => ctx.run(() => client.getDrain(id)),
    cancelDrain: (id: string) => ctx.run(() => client.cancelDrain(id), { fresh: true, refreshAfter: true }),
    quoteReceive, receive, getReceiveStatus, watchReceive,
    importReceiveRequest: (uri: string, hash?: string) =>
      ctx.run(() => client.importReceiveRequest(uri, hash), { fresh: true, refreshAfter: true }),
    dispose() {
      disposed = true;
      for (const stop of watchers) stop();
    },
  };
}
