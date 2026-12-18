import type { WalletAdapter } from "./adapters.js";
import {
  WalletError, type Network, type ReceiveQuote, type ReceiveRequest, type SendReview,
  type WalletClientInterface,
} from "./core/index.js";
import { ensure, freeze, networkCheck } from "./utils.js";

export interface ControllerProfile {
  host: string;
  walletId: string;
  network: Network;
}
export interface ControllerInvitation extends ControllerProfile {
  invite: string;
  expires: number;
  relay: string;
  addresses: string[];
}

const hostKey = /^[a-f0-9]{64}$/;
const walletKey = /^[a-zA-Z0-9_-]{1,128}$/;
const invalid = () => new WalletError("Scan a valid pairing invitation from the host.", "INVALID_INVITATION");
const unsafe = /[\s\x00-\x1f\x7f\\]/;

function validAddress(address: string) {
  const match = /^(\[[0-9a-f:]+\]|\d{1,3}(?:\.\d{1,3}){3}):(\d{1,5})$/i.exec(address);
  if (!match || Number(match[2]) < 1 || Number(match[2]) > 65535) return false;
  try {
    const name = new URL("http://" + address).hostname;
    return name && (address.startsWith("[") || name === match[1]);
  } catch { return false; }
}

/** Parse enrollment data only. Keep the one-use invitation out of logs and saved profiles. */
export function parseControllerInvitation(raw: string, now = Date.now()): ControllerInvitation {
  if (typeof raw !== "string" || raw.length > 4096 || unsafe.test(raw) ||
      !/^chicory:\/\/pair\/?\?[^#]+$/.test(raw) || !Number.isSafeInteger(now) || now < 0) throw invalid();
  let params: URLSearchParams;
  try { params = new URL(raw).searchParams; } catch { throw invalid(); }
  const fields = new Set(["v", "host", "wallet", "network", "invite", "expires", "relay", "addr"]);
  const seen = new Set<string>();
  params.forEach((value, key) => {
    if (!fields.has(key) || (key !== "addr" && seen.has(key)) || !value || unsafe.test(value)) throw invalid();
    seen.add(key);
  });
  const host = params.get("host") ?? "";
  const walletId = params.get("wallet") ?? "";
  const invite = params.get("invite") ?? "";
  const network = params.get("network");
  const expiration = params.get("expires") ?? "";
  const expires = Number(expiration);
  const addresses = params.getAll("addr");
  const relay = params.get("relay") ?? "";
  if (params.get("v") !== "1" || !hostKey.test(host) || !walletKey.test(walletId) ||
      !/^[a-zA-Z0-9_-]{43}$/.test(invite) || !/^[1-9]\d*$/.test(expiration) || !Number.isSafeInteger(expires) ||
      (network !== "mainnet" && network !== "testnet" && network !== "regtest") ||
      (!relay && !addresses.length) || addresses.length > 8 || !addresses.every(validAddress)) throw invalid();
  if (relay) {
    let url: URL;
    try { url = new URL(relay); } catch { throw invalid(); }
    if (!/^https:\/\/[^/?#@]+(?:\/[^?#]*)?$/.test(relay) || !url.hostname || url.username || url.password)
      throw invalid();
  }
  ensure(expires > now, "INVITATION_EXPIRED", "This invitation expired. Create a new one on the host.");
  return { host, walletId, network, invite, expires, addresses, relay };
}

type Action = "snapshot" | "quoteMax" | "prepareSend" | "send" | "quoteReceive" | "receive"
  | "getReceiveStatus" | "importReceiveRequest";
type Reply<A extends Action> = Awaited<ReturnType<WalletClientInterface[A]>>;
export type ControllerCommand = Pick<ControllerProfile, "network" | "walletId"> & (
  { op: "status" } | { op: "wallet"; action: Action; args: unknown[] }
);
export interface ControllerTransport {
  /** Authenticate the pinned host and device. Dispatch once and return the decoded result. */
  request(command: ControllerCommand, signal?: AbortSignal): Promise<unknown>;
}
export type ControllerStatus = Pick<ControllerProfile, "network" | "walletId"> & { name: string } & (
  { state: "pending"; code?: string } | { state: "approved"; permissions: { spend: boolean } }
);

function scope(ok: unknown): asserts ok {
  ensure(ok, "SCOPE_MISMATCH", "The host did not confirm this wallet and its permissions.");
}
function response(ok: unknown): asserts ok {
  ensure(ok, "INVALID_RESPONSE", "The host returned an incomplete wallet response.");
}
const sats = (value: number) => Number.isSafeInteger(value) && value >= 0;
const text = (value: unknown): value is string => typeof value === "string" && value.length > 0;

async function request(transport: ControllerTransport, command: ControllerCommand, signal?: AbortSignal) {
  try { return await transport.request(command, signal); }
  catch (error) {
    // Discard raw transport messages, which may contain enrollment or authentication data.
    const code = (error as { code?: string })?.code;
    if (code === "DEVICE_NOT_PAIRED") throw new WalletError("Pair this device again.", "PAIRING_REQUIRED");
    if (code === "WALLET_SCOPE_MISMATCH" || code === "SCOPE_MISMATCH") scope(false);
    if (code === "ALREADY_SUBMITTED" || code === "DUPLICATE_PAYMENT")
      throw new WalletError("This payment may already have been sent. Check Activity.", code);
    throw new WalletError("Unable to confirm the controller response.", "CONTROLLER_UNAVAILABLE");
  }
}

export async function controllerStatus(
  { host, network, walletId }: ControllerProfile, transport: ControllerTransport, signal?: AbortSignal,
): Promise<ControllerStatus> {
  networkCheck(network);
  scope(text(host) && hostKey.test(host) && text(walletId) && walletKey.test(walletId));
  const status = await request(transport, { op: "status", network, walletId }, signal) as ControllerStatus;
  scope(status?.walletId === walletId && status.network === network && typeof status.name === "string" &&
    (!("host" in status) || status.host === host));
  const identity = { network, walletId, name: status.name };
  if (status.state === "pending") {
    scope(status.code === undefined || (text(status.code) && /^\d{6}$/.test(status.code)));
    return { ...identity, state: "pending", ...(status.code && { code: status.code }) };
  }
  scope(status.state === "approved" && typeof status.permissions?.spend === "boolean");
  return { ...identity, state: "approved", permissions: { spend: status.permissions.spend } };
}

const hostOnly = async (): Promise<never> => {
  throw new WalletError("Manage this setting on the host.", "HOST_MANAGED");
};
function unexpired(quote: SendReview | ReceiveQuote) {
  ensure(Number.isSafeInteger(quote.expiresAt) && quote.expiresAt > Date.now(),
    "QUOTE_EXPIRED", "Review the expired quote again.");
}
function issued(value: ReceiveRequest) {
  response(text(value.id) && text(value.uri) && text(value.paymentHash) && value.demo === false &&
    !value.offlineReceive && Number.isSafeInteger(value.expiresAt));
  return value;
}

/** One approved controller grant, one wallet. The application owns the authenticated transport. */
export function paired({ host, network, walletId, transport }: ControllerProfile & {
  transport: ControllerTransport;
}): WalletAdapter {
  networkCheck(network);
  scope(text(host) && hostKey.test(host) && text(walletId) && walletKey.test(walletId));
  ensure(typeof transport?.request === "function", "CONTROLLER_UNAVAILABLE", "Provide a controller transport.");
  const profile = { host, network, walletId };
  return {
    mode: "host",
    namespace: "iroh:" + [host, network, walletId].join(":"),
    async connect(selectedNetwork, purpose) {
      scope(selectedNetwork === network);
      if (purpose !== "open" && purpose !== "list") return hostOnly();
      let closed = false, selected = false, canSpend = false;
      const reviews = new WeakSet<SendReview>();
      const quotes = new WeakSet<ReceiveQuote>();
      const assertOpen = () => ensure(!closed, "SESSION_CLOSED", "Open the wallet again.");

      async function approval() {
        assertOpen();
        try {
          const status = await controllerStatus(profile, transport);
          assertOpen();
          ensure(status.state === "approved", "PAIRING_REQUIRED", "Approve this device on the host.");
          canSpend = status.permissions.spend;
          return status;
        } catch (error) {
          canSpend = false;
          throw error;
        }
      }
      const initial = await approval();

      async function authorize(name: Action) {
        scope(selected);
        const status = await approval();
        if (name === "quoteMax" || name === "prepareSend" || name === "send")
          ensure(status.permissions.spend, "SPEND_NOT_ALLOWED", "Enable spending on the host first.");
      }

      async function dispatch<A extends Action>(name: A, args: Parameters<WalletClientInterface[A]>): Promise<Reply<A>> {
        assertOpen();
        const result = await request(transport, { op: "wallet", walletId, network, action: name, args });
        assertOpen();
        response(result && typeof result === "object" && !Array.isArray(result));
        scope((!("walletId" in result) || result.walletId === walletId) &&
          (!("network" in result) || result.network === network) && (!("host" in result) || result.host === host));
        return result as Reply<A>;
      }

      async function action<A extends Exclude<Action, "send">>(
        name: A, args: Parameters<WalletClientInterface[A]>,
      ): Promise<Reply<A>> {
        await authorize(name);
        if (name === "receive") unexpired(args[0] as ReceiveQuote);
        return dispatch(name, args);
      }

      const client: WalletClientInterface = {
        demo: false,
        connection: freeze({ url: "iroh://" + host, token: "", walletId }),
        selectWallet(id) {
          assertOpen();
          scope(purpose === "open" && id === walletId);
          selected = true;
        },
        async listWallets() {
          assertOpen();
          return [{ id: walletId, name: initial.name, network, status: "running", lfbw: { enabled: true } }];
        },
        async getConfig() {
          assertOpen();
          return {
            lfbwAvailable: true, defaultNetwork: network, supportedNetworks: [network],
            defaultElectrum: null, hasDefaultElectrum: false, electrumPresets: [], torAvailable: false,
          };
        },
        async snapshot() {
          const value = await action("snapshot", []);
          scope(value.wallet?.id === walletId && value.wallet.network === network);
          response(value.demo === false && sats(value.balance?.availableSats) && sats(value.balance?.totalSats) &&
            Array.isArray(value.activity) && Number.isSafeInteger(value.updatedAt));
          return value;
        },
        async quoteMax(input) {
          const value = await action("quoteMax", [{ ...input }]);
          response(sats(value.amountSats) && sats(value.keptSats));
          return value;
        },
        async prepareSend(input) {
          const value = await action("prepareSend", [{ ...input }]);
          ensure(value.method !== "direct-funding", "DIRECT_FUNDING_UNAVAILABLE",
            "This controller cannot verify direct funding support.");
          response(text(value.id) && text(value.destination) && !value.method && !value.drain &&
            (value.route === "lightning" || value.route === "bitcoin") && sats(value.amountSats) &&
            value.amountSats > 0 && sats(value.feeSats) && sats(value.totalSats) && value.totalSats >= value.amountSats);
          unexpired(value);
          reviews.add(value);
          return freeze(value);
        },
        async send(review) {
          ensure(reviews.delete(review), "INVALID_REVIEW", "Review this payment in the current wallet.");
          try {
            await authorize("send");
            assertOpen();
            unexpired(review);
          } catch (error) {
            if (error instanceof WalletError) throw Object.assign(error, { beforeDispatch: true });
            throw error;
          }
          // A transport error after this line cannot release the duplicate-payment hold.
          try {
            const result = await dispatch("send", [review]);
            response(text(result.id) && ["pending", "completed", "failed", "uncertain"].includes(result.status) &&
              sats(result.amountSats) && sats(result.feeSats));
            return result;
          } catch {
            return {
              id: review.id, status: "uncertain", amountSats: review.amountSats, feeSats: review.feeSats,
              feeEstimated: true, message: "The host may have sent this payment. Check Activity before trying again.",
            };
          }
        },
        async quoteReceive(input = {}) {
          const copy = { ...input };
          ensure((copy.mode === undefined || copy.mode === "unified") && copy.requestId === undefined,
            "RECEIVE_UNAVAILABLE", "Use a regular receive request with this controller.");
          const value = await action("quoteReceive", [copy]);
          response(text(value.id) && !value.mode && sats(value.feeSats) &&
            (value.amountSats === null || sats(value.amountSats)));
          unexpired(value);
          quotes.add(value);
          return freeze(value);
        },
        async receive(quote) {
          ensure(quotes.delete(quote), "INVALID_REVIEW", "Review this request in the current wallet.");
          return issued(await action("receive", [quote]));
        },
        async getReceiveStatus(receive) {
          const status = await action("getReceiveStatus", [receive]);
          response(["waiting", "partial", "pending", "completed"].includes(status.phase) &&
            (!status.paymentHash || status.paymentHash === receive.paymentHash));
          return status;
        },
        async importReceiveRequest(uri, hash) {
          const value = issued(await action("importReceiveRequest", hash ? [uri, hash] : [uri]));
          response(!hash || hash === value.paymentHash);
          return value;
        },
        getRecoveryPhrase: hostOnly, getRecoveryStatus: hostOnly, createWallet: hostOnly,
        prepareDrain: hostOnly, getDrain: hostOnly, cancelDrain: hostOnly, updatePrimary: hostOnly,
        listPrimaries: hostOnly, addPrimary: hostOnly, removePrimary: hostOnly, reorderPrimaries: hostOnly,
        setPrimariesThreshold: hostOnly, startWallet: hostOnly, refreshWallet: hostOnly, retrySetup: hostOnly,
        diagnostics: hostOnly,
      };
      return {
        client,
        get canSpend() { return !closed && canSpend; },
        async close() { closed = true; },
      };
    },
  };
}
