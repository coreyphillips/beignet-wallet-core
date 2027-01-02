export type Network = "mainnet" | "testnet" | "regtest";
export type PaymentStatus =
  | "completed"
  | "pending"
  | "uncertain"
  | "failed"
  | "expired";
export interface Connection {
  url: string;
  token: string;
  walletId?: string;
}
export interface WalletRecord {
  id: string;
  name: string;
  network: Network;
  /** The host made this wallet when it was first opened, and its phrase is not backed up yet. Absent where the host does not say. */
  firstOpenBackupPending?: boolean;
  status: string;
  /** The wallet's engine has the asset module. Absent, it holds bitcoin only. */
  assets?: true;
  lfbw?: {
    enabled: boolean;
    mode?: "external" | "internal";
    primaryUri?: string | null;
    primaryFallbackUri?: string | null;
    primaryPubkey?: string | null;
    primaryWalletId?: string | null;
    setup?: string;
    /** Safe user-facing diagnostic; raw engine messages are never exposed. */
    setupError?: string;
    trusted?: boolean;
    offlineReceiveAvailable?: boolean | null;
    offlineReceiveReason?: string | null;
    /**
     * The ranked primaries as the wallet record mirrors the engine's list,
     * rank 1 first, each with the facts the engine does not hold (trust, an
     * onion fallback for an Iroh primary, its setup state) and whether it is
     * connected. Absent on an engine with one primary (the scalar fields above).
     */
    primaries?: Array<{
      pubkey: string;
      uri: string | null;
      fallbackUri?: string | null;
      trusted?: boolean;
      setup?: string;
      setupError?: string;
      connected?: boolean;
      offlineReceiveAvailable?: boolean | null;
      offlineReceiveReason?: string | null;
    }>;
    /** The fill threshold in sats; null means no cap (the first-ranked primary always takes the receive). */
    primariesThresholdSat?: number | null;
    /** The primary a receive that names no peer goes to, or null with none. */
    receiveTarget?: string | null;
    /** Peers this wallet still holds live channels with that are not ranked primaries; their balance stays in the total. */
    retainedPeers?: Array<{ pubkey: string; channelCount: number; balanceSat: number }>;
    /** A payer this wallet has not paired with is growing the home channel; the splice locks at depth. */
    unpairedFunding?: { at: number };
    /** The home channel's last splice conflict or revert, while it is worth telling. */
    lastSplice?: {
      state: "conflicted" | "reverted";
      spliceTxid: string | null;
      conflictTxid: string | null;
      at: number;
    };
    /** The wallet's last channelize decision: a wait with its reason, a move, or a failure. */
    lastChannelize?: {
      action: "wait" | "splice-in" | "open" | "open-v2" | "failed";
      at: number;
      reason?: string;
      error?: string;
      code?: string;
      feeSats?: number;
      amountSats?: number;
      retryAt?: number;
      fallbackFrom?: string;
    };
    /** The last direct-funding offer this wallet answered, and why. */
    lastOffer?: {
      state: "accepted" | "declined" | "failed" | "completed";
      reason: string | null;
      at: number;
    };
  };
}
/** An asset as the wallet knows it. Only the ID says which one it is: two can share a name, a ticker and decimals. */
export interface AssetUnit {
  /** 64 lowercase hex characters. */
  assetId: string;
  /** The ID's first and last six characters, made here. Show it wherever an asset is chosen. */
  shortId: string;
  /** Cleaned text from outside. Null when there is none, or when it calls itself bitcoin. */
  name: string | null;
  ticker: string | null;
  /** 0 to 12. Null when not known: the asset's amounts are then whole units. */
  decimals: number | null;
  /** Who says what the asset is called, as the module names it. */
  source: string | null;
}
/**
 * What the wallet's channel holds of its asset. Units are exact decimal strings
 * up to 2^64-1 and must never pass through Number. Null is not known, never 0.
 */
export interface AssetBalance {
  totalUnits: string;
  availableUnits: string | null;
  receivableUnits: string | null;
  /** How many more payments the channel's own bitcoin carries. */
  sendablePayments: number | null;
  /** Units of it on chain, which cannot be paid with. While the channel closes they can be in the total too. */
  onChainUnits: string | null;
  /** In a paired balance, units returning from closing channels. Already in the total. */
  arrivingUnits?: string | null;
  /** In a paired balance, outgoing payments and sends still under way. Outside the total. */
  sendingUnits?: string;
}
export interface AssetLimit {
  /** The most one payment can be, or null when not known. */
  maxUnits: string | null;
  /** The code of what stops it, for `assetMessage`. Absent when nothing does. */
  reason?: string;
}
/** One side of a switch: whole sats, or units of an asset. An amount is null when not known. */
export type ConversionSide =
  | { unit: null; sats: number | null }
  | { unit: AssetUnit; units: string | null };
/** One side of a price, with its amount. */
export type ConversionAmount = { unit: null; sats: number } | { unit: AssetUnit; units: string };
export type ConversionPhase =
  | "starting"
  | "agreeing"
  | "confirming"
  | "done"
  /** The channel is back as it was. Nothing was traded. */
  | "returned"
  | "cancelling"
  /** The old channel closed instead. Nothing was traded. */
  | "closed"
  /** Needs the owner. */
  | "stuck"
  /** It may or may not have started. */
  | "uncertain";
/** A switch of the wallet between bitcoin and an asset: one transaction, final after some confirmations. */
export interface Conversion {
  /** Missing when the wallet's records do not say which switch is under way. */
  id?: string;
  phase: ConversionPhase;
  /** How it stands, in this package's words. */
  message: string;
  /** Null when not known. */
  gives: ConversionSide | null;
  gets: ConversionSide | null;
  feeSats?: number;
  /** Of that fee, what the wallet's own bitcoin in the channel pays. Absent when the wallet does not say it. */
  feeFromBalanceSats?: number;
  /** The fee rate it goes by, which can be a fraction. */
  satPerVbyte?: number;
  txid?: string;
  confirmations?: number;
  /** The confirmations at which it is final. */
  needed?: number;
  /** The channel is held beside the switch, until the wallet has checked it. */
  held?: true;
  /** The code of what stopped it, or of what it waits for beside its blocks, for `assetMessage`. */
  reason?: string;
  /** Since when it has that reason, in milliseconds since 1970 by this device's clock, where the wallet says so. */
  since?: number;
  at?: number;
}
/** The least and the most that one switch to an asset may give, on a network that limits it. */
export interface ConversionLimits {
  leastSats: number;
  mostSats: number;
}
/** Something the user should read before a switch. */
export interface ConversionWarning {
  code: string;
  message: string;
  /** How many things it is about, where it counts any. */
  count?: number;
}
/** Whether a switch can be made now. */
export interface ConversionCheck {
  can: boolean;
  /** The code of what stops it, and what it means. Absent when nothing does. */
  reason?: string;
  message?: string;
  /** When to ask again, in milliseconds since 1970 by this device's clock, where the wallet can tell. */
  retryAt?: number;
  /** What a switch to the asset may give. Absent where nothing limits it, as on every way back to bitcoin. */
  limits?: ConversionLimits;
  /** About what it would give now, its fee included. Absent when the wallet does not say it. */
  givesAbout?: { unit: null; sats: number };
  warnings: ConversionWarning[];
}
/** What a switch costs. `convert` takes it once, unchanged and before `expiresAt`. */
export interface ConversionReview {
  /** Also the ID of the switch it starts, for `getConversion`. */
  id: string;
  /** An asset by its ID, or null for bitcoin. */
  to: string | null;
  gives: ConversionAmount;
  /** What the switch gets, about: the exact amount is agreed on at the start. */
  getsAbout: ConversionAmount;
  feeSats: number;
  /** What this network allows `gives` to be. Absent where nothing limits it, as on every way back to bitcoin. */
  limits?: ConversionLimits;
  /**
   * Of that fee, what the units do not cover on a switch to bitcoin: the
   * wallet's own bitcoin in the channel pays it, so say it before the user
   * agrees. 0 for any other switch, absent from a wallet of an earlier version.
   */
  feeFromBalanceSats?: number;
  /** Bitcoin that stays under the asset's units and comes back with them. */
  keepsSats?: number;
  /** What the wallet can receive in the asset right after the switch. */
  receiveUnits?: string;
  /** By this device's clock, whatever the wallet's says. */
  expiresAt: number;
  warnings: ConversionWarning[];
}
/** What an asset payment moved. Kept for good, also once the wallet holds another unit. */
export interface AssetPart {
  /** "unknown" when the engine says that asset units moved and nobody says which. */
  unit: AssetUnit | "unknown";
  units: string | null;
  feeUnits?: string;
  /** The payer's node took the units back on chain. The payment has failed. */
  lost?: true;
}
export interface Activity {
  id: string;
  kind: "sent" | "received" | "request" | "transfer";
  title: string;
  description: string;
  amountSats: number;
  feeSats: number;
  feeKnown?: boolean;
  feeEstimated?: boolean;
  payAll?: PayAllAmounts;
  drain?: DrainProgress;
  status: PaymentStatus;
  timestamp: number;
  reference: string;
  txid?: string;
  paymentHash?: string;
  address?: string;
  /**
   * Set, with status `failed`, on an on-chain transaction the engine reports
   * as dropped: unconfirmed and gone from its server, because it was
   * replaced, a conflicting spend of its inputs confirmed, or the mempool
   * evicted it. It will not confirm and is not in the balance. Also on a
   * payment that funded the channel directly and was cancelled the same way.
   */
  dropped?: true;
  receiveRequest?: ReceiveRequestDetails;
  receiveStatus?: ReceiveStatus;
  receiveStatusUnavailable?: boolean;
  /** An address paid out of several channels in one transaction: the engine's channel-send record behind this row. */
  channelSend?: { kind: "single" | "composite"; id: string; stage?: string };
  /**
   * The payment moved asset units, and this is its amount. `amountSats` is then
   * what it was worth in bitcoin, 0 when nobody says.
   */
  asset?: AssetPart;
  /** A switch of the wallet's unit, of kind `transfer`. `amountSats` is its bitcoin side. */
  conversion?: Conversion;
}
/** Why one ranked primary did not take a steered receive. */
export interface ReceiveSteerSkip {
  pubkey: string;
  /** 1-based configured rank. */
  rank: number;
  /** `budget`: not tried, the walk's budget ran out before it. */
  stage: "connect" | "attempt" | "budget";
  code: string;
  message: string;
}
/** One ranked primary as the engine and the wallet record know it now. */
export interface PrimaryStatus {
  pubkey: string;
  /** 1 is the highest rank. */
  rank: number;
  uri: string;
  /** A v3 onion address for the same key, for an Iroh primary. */
  fallbackUri?: string | null;
  connected: boolean;
  setup: string;
  /** Safe user-facing diagnostic; absent when setup has no recorded error. */
  setupError?: string;
  trusted?: boolean;
  /** Our local balance summed over our usable channels with it. */
  balanceSat: number;
  channelCount: number;
  belowThreshold?: boolean;
  /** Whether a receive that names no peer would go to this primary. */
  isReceiveTarget: boolean;
  /** 1-based position in the order a receive tries the primaries. */
  selectionOrder: number;
  offlineReceiveAvailable?: boolean | null;
  offlineReceiveReason?: string | null;
}
/** The ranked primaries policy: the engine owns it, the apps display and edit it. */
export interface PrimariesPolicy {
  /** Sats of local balance a primary is filled to before receives move on; null means no cap. */
  thresholdSat: number | null;
  /** The pubkey a receive that names no peer would go to, or null with no primaries. */
  receiveTarget: string | null;
  /** Rank order. */
  primaries: PrimaryStatus[];
}
export interface AddPrimaryInput {
  /** `pubkey@host:port`, `pubkey@iroh:endpoint-id` or a Porch link, `pubkey@wss://relay/v1/p/route-id`. */
  uri: string;
  /** A v3 onion address for the same key, for an Iroh primary. */
  fallbackUri?: string | null;
  /** 1-based rank to insert at; the default is last. */
  rank?: number;
}
/**
 * A channel that takes no payments because a transfer it had taken in before it
 * confirmed was cancelled, or may be: its coins were spent elsewhere. An open
 * channel only; one that is closing is in `balance.pending`.
 */
export interface FundingHold {
  /** "checking" until the other spend is final, which takes six confirmations. */
  state: "held" | "checking";
  /**
   * The money in it. Held, it is `balance.heldSats` and in no other part of the
   * balance. Being checked, it is still counted as before. Absent while the
   * engine has not said how much is held, which is not 0.
   */
  sats?: number;
  /** Money on chain stays there meanwhile, since no other channel with a primary takes it in. */
  staysOnChain?: true;
  /** The engine has no record of the cancelled transfer, so `sats` still includes it. */
  includesCancelled?: true;
  /** What was cancelled: "transfer" where nothing says which way it went, and no amount where nobody knows it. */
  cancelled: { kind: "deposit" | "payment" | "transfer"; sats?: number };
  /**
   * Held only: "close" when a force close gets the money of at least one held
   * channel back, and `channels[].exit` says which. "none" when the engine
   * would refuse it for each of them now.
   */
  exit?: "close" | "none";
  channels: Array<{
    channelId: string;
    state: "held" | "checking";
    exit?: "close" | "none";
    /**
     * Why the engine refuses the close: payments were made in the channel since,
     * it kept no signature from before the transfer, an earlier transfer has yet
     * to confirm, the coins the close would spend are gone, nobody has confirmed
     * the channel's last state since a restore or a fault, or something else.
     */
    blockedBy?: "used-since" | "not-kept" | "earlier-unconfirmed" | "spent" | "unproven" | "other";
    /** The cancelled transaction, and the one that spent its coins. */
    txid: string;
    conflictTxid: string;
    /** Being checked only: confirmations of `conflictTxid`, 1 to 5. */
    confirmations?: number;
    /** Payments that stay open until the hold ends. */
    paymentsUnderWay?: number;
  }>;
}
export interface WalletSnapshot {
  wallet: WalletRecord;
  balance: {
    totalSats: number;
    availableSats: number;
    pendingSats: number;
    /**
     * What `pendingSats` is made of. The six parts always sum to it. Every
     * snapshot carries it; the field is optional so a host's own snapshot
     * fixtures and older readings still type-check.
     */
    pending?: {
      /** Unconfirmed deposits. */
      unconfirmedSats: number;
      /** Confirmed on-chain funds not yet in a channel. */
      confirmedSats: number;
      /** Funding a channel that is still opening. */
      openingSats: number;
      /** Moving into the channel through a splice. */
      splicingSats: number;
      /** Coming back from a channel that is closing. */
      closingSats: number;
      /** Held up and needing recovery attention. */
      erroredSats: number;
    };
    /** On hold after a cancelled transfer, see `fundingHold`. In `totalSats`, and in neither `availableSats` nor `pendingSats`. Absent for none. */
    heldSats?: number;
    receivableSats: number;
    /**
     * The most an offline receive can take right now, 0 when no channel can
     * hold one. Absent when the engine does not say (a host's daemon).
     */
    offlineReceivableSats?: number;
    /** Already reserved inbound, informational and never subtracted from availableSats. */
    reservedInboundSats?: number;
    unresolvedOfflineSlots?: number;
  };
  forceCloseChannelId?: string;
  /** Absent when no channel is on hold or being checked. */
  fundingHold?: FundingHold;
  offlineReservations?: OfflineReservation[];
  activity: Activity[];
  primary: {
    uri: string;
    fallbackUri?: string | null;
    connected: boolean;
    setup: string;
    offlineReceiveAvailable?: boolean | null;
    offlineReceiveReason?: string | null;
    /** Safe user-facing diagnostic; absent when setup has no recorded error. */
    setupError?: string;
  };
  /**
   * The ranked primaries, rank 1 first, when the engine ranks them
   * (`getConfig().primariesAvailable`); `primary` above is rank 1.
   */
  primaries?: PrimaryStatus[];
  primariesThresholdSat?: number | null;
  /** The primary a receive that names no peer would go to. */
  primariesReceiveTarget?: string | null;
  /**
   * What the wallet holds, when its record says `assets`: null for bitcoin, else
   * the asset. "unknown" is an asset the read could not name. Every `*Sats`
   * field stays bitcoin's, so `balance` is the wallet's balance only while this
   * is null or absent.
   */
  unit?: AssetUnit | "unknown" | null;
  /** The balance in that unit. Null is not known, with the reason in `assetError`: never show it as 0. */
  assetBalance?: AssetBalance | null;
  assetSend?: AssetLimit;
  assetReceive?: AssetLimit;
  /** Units on chain, of any asset, also once the wallet holds bitcoin. Never add them to a closing channel's balance. Null is not known, absent is none. */
  assetsOnChain?: { unit: AssetUnit; units: string | null }[] | null;
  /** Why the asset part could not be read, in this package's words. */
  assetError?: { code: string; message: string };
  /** The switch under way, or null for none. Absent when that is not known. */
  conversion?: Conversion | null;
  notes: string[];
  updatedAt: number;
  demo: boolean;
}
export interface SendInput {
  request: string;
  amountSats?: number | string | null;
  /** Units of the asset the wallet holds, as `parseUnits` gives them, for an invoice that names no amount. */
  amountUnits?: string | null;
  max?: boolean;
  /**
   * Whole sats per virtual byte for a payment to a Bitcoin address, 1 to
   * MAX_FEE_RATE. Ignored on the Lightning, direct-funding and drain routes,
   * which price themselves.
   */
  feeRate?: number;
}
export interface MaxInput {
  request: string;
  feeRate?: number;
}
/** The engine's estimates when a Bitcoin review was priced, whole sats per virtual byte. */
export interface FeeRates {
  fast: number;
  normal: number;
  slow: number;
  minimum: number;
}
export type KeptReason = "none" | "reserve" | "commitment-cost" | "unavailable";
export interface MaxQuote {
  /** A pay-all recipient minimum, or the resolved address output. No review is held. */
  amountSats: number;
  keptSats: number;
  keptReason: KeptReason;
}
export interface PayAllAmounts {
  /** Exact decimal millisatoshis. These strings must never pass through Number. */
  debitMsat: string;
  maxFeeMsat: string;
  deliveredMsat: string;
  feeMsat: string;
  remainderMsat: string;
}
export interface DrainProgress {
  forceClose?: {
    channelId: string;
    delayBlocks: number;
    confirmationHeight: number;
    claimConfirmed: boolean;
  };
  /** Monotonic coordinator revision, including reorg updates. */
  revision: number;
  requestId: string;
  phase: "review" | "preparing" | "closing" | "sweeping" | "pending" | "cancelling" | "cancelled" | "completed";
  address: string;
  amountSats: number;
  feeSats: number;
  debitSats: number;
  reviewedDebitSats: number;
  closeAmountSats: number;
  closeFeeSats: number;
  sweepAmountSats: number;
  sweepFeeSats: number;
  feeEstimated: boolean;
  txids: string[];
  createdAt: number;
  expiresAt: number;
  startedAt?: number;
  residualSats?: number;
}
export interface DrainInput { address: string; forceCloseChannelId?: string; }
export interface SendReview {
  id: string;
  destination: string;
  description: string;
  /** An invoice that asks for a part of a sat is paid exactly that, and this is its amount rounded up. */
  amountSats: number;
  /** The Lightning fee cap, or the estimated network fees for a drain. */
  feeSats: number;
  feeLabel: string;
  /** Lightning only: the fee of the route that was priced, usually what is paid. */
  estimatedFeeSats?: number;
  /** The reviewed debit. Pay-all rounds its ceiling up; drain closing fees may change. */
  totalSats: number;
  max?: true;
  keptSats?: number;
  keptReason?: KeptReason;
  /** Pay-all bounds are independent facts, not a sum of rounded amounts. */
  minRecipientSats?: number;
  maxFeeSats?: number;
  debitSats?: number;
  debitMsat?: string;
  maxFeeMsat?: string;
  route: "lightning" | "bitcoin";
  /** Present when a Bitcoin route pays a direct-funding request instead of the address. */
  method?: "direct-funding" | "drain";
  drain?: DrainProgress;
  /** A Bitcoin splice only: the rate the quote was priced at, the one given or the engine's normal. */
  feeRate?: number;
  /** A Bitcoin splice only: the engine's estimates at quote time, for choosing another rate. */
  feeRates?: FeeRates;
  /**
   * A Bitcoin payment out of several channels in one transaction (the
   * engine's channel-send plan), when no single channel covers the amount.
   */
  channelSend?: { kind: "composite"; channels: number };
  /**
   * Paid with the asset the wallet holds: what the recipient's invoice takes of
   * it, the most the fee can be, and both together, the most that leaves. The
   * amounts in sats are then what the invoice asks for, for reference.
   */
  unit?: AssetUnit;
  units?: string;
  feeUnits?: string;
  totalUnits?: string;
  /** The wallet's own bitcoin that goes along with the units. */
  carrierSats?: number;
  paymentHash?: string;
  /** By this device's clock, whatever the wallet's says. */
  expiresAt: number;
  warnings: string[];
}
export interface SendResult {
  id: string;
  status: Exclude<PaymentStatus, "expired">;
  amountSats: number;
  feeSats: number;
  feeKnown?: boolean;
  feeEstimated?: boolean;
  payAll?: PayAllAmounts;
  drain?: DrainProgress;
  txid?: string;
  paymentHash?: string;
  /** The engine's channel-send record behind a payment out of several channels. */
  channelSend?: { kind: "composite"; channels: number; id: string };
  /** What a payment in units took. */
  asset?: AssetPart;
  message: string;
}
export interface OfflineReservation {
  channelId: string;
  state: string;
  concurrent: boolean;
  concurrentVersion?: 1 | 2;
  reservedInboundSats: number;
  unresolvedSlots: number;
}
export interface ReceiveInput {
  /** Refresh an interrupted offline request without changing its identity or profile. */
  requestId?: string;
  amountSats?: number | string | null;
  /** What to ask for while the wallet holds an asset, in its units, as `parseUnits` gives them. */
  amountUnits?: string | null;
  description?: string;
  /**
   * Omit for the default, which is unified: ordinary Lightning over existing
   * inbound, or JIT when the primary has to provide the capacity, with Bitcoin
   * and direct funding when available. Offline is an opt-in on every surface:
   * it requires advertised support and never falls back to unified.
   */
  mode?: "unified" | "offline";
  /**
   * The primary (33-byte pubkey, hex) to quote at. Omitted, the engine's
   * ranked primaries choose, and the quote names the one that took it.
   */
  peer?: string;
}
export interface ReceiveQuote {
  mode?: "offline";
  concurrentVersion?: 1 | 2;
  /** The primary that took a JIT or offline quote (the one named, or the one the ranked list chose). */
  peer?: string;
  /** Steered quotes only: the primaries passed over before this one. */
  skipped?: ReceiveSteerSkip[];
  id: string;
  amountSats: number | null;
  description: string;
  feeSats: number;
  netSats: number | null;
  /** A request in units: what is asked for, what a channel for it costs, and what is left of it. */
  unit?: AssetUnit;
  units?: string;
  openingFeeUnits?: string;
  netUnits?: string;
  /** By this device's clock, whatever the wallet's says. */
  expiresAt: number;
  warnings: string[];
}
export interface ReceiveRequest {
  offlineReceive?: boolean;
  /** The primary a JIT or offline request was created with. */
  peer?: string;
  id: string;
  uri: string;
  address?: string;
  bolt11: string;
  paymentHash: string;
  amountSats: number | null;
  description: string;
  feeSats: number;
  expiresAt: number;
  warnings: string[];
  demo: boolean;
  createdAt?: number;
  /** `lightning-only`: no address was given with this request, or none that can be watched. */
  bitcoinTracking?: "unique" | "ambiguous" | "lightning-only";
  /** A request in units, for this much of the asset. `amountSats` is about what its invoice asks a payer for. */
  unit?: AssetUnit;
  units?: string;
  openingFeeUnits?: string;
}
/** Legacy invoices have their original Lightning code but no inferred address. */
export type ReceiveRequestDetails = Omit<ReceiveRequest, "address"> & {
  address?: string;
  legacy?: boolean;
};
export interface ReceiveStatus {
  /** `failed` is for a request in units only: they came in, and the payer's node took them back on chain. */
  phase: "waiting" | "partial" | "pending" | "completed" | "failed";
  /** Exact address-output total, or the settled Lightning receipt amount. */
  receivedSats: number;
  /** Confirmed address-output total, or the settled Lightning receipt amount. */
  confirmedSats: number;
  pendingSats: number;
  /**
   * "direct-funding" when the payer funded this wallet's channel instead of
   * paying the invoice or the address: pending while the splice or open is
   * locking, completed once the channel is on it.
   */
  method?: "lightning" | "bitcoin" | "direct-funding";
  /** The splice or open transaction a direct-funding payment went into. */
  fundingTxid?: string;
  activityId?: string;
  paymentHash?: string;
  /** What a request in units brought, once it is completed or failed. */
  asset?: AssetPart;
  /** All matching Bitcoin transaction IDs, deduplicated and sorted. */
  txids: string[];
  /** First matching Bitcoin transaction, for an optional Activity link. */
  txid?: string;
  transactions?: Array<{
    txid: string;
    amountSats: number;
    confirmed: boolean;
  }>;
}
export interface ElectrumServer {
  host: string;
  port: number;
  tls: boolean;
}
export interface HostConfig {
  defaultNetwork: Network;
  defaultElectrum: ElectrumServer | null;
  hasDefaultElectrum: boolean;
  supportedNetworks: Network[];
  electrumPresets: Array<
    ElectrumServer & {
      id?: string;
      label?: string;
      name?: string;
      note?: string;
      network?: Network;
    }
  >;
  torAvailable: boolean;
  lfbwAvailable: boolean;
  offlineReceiveAvailable?: boolean;
  concurrentOfflineReceiveAvailable?: boolean;
  jitQuoteAvailable?: boolean;
  drainAvailable?: boolean;
  recoveryAvailable?: boolean;
  recoveryAutoApplyAvailable?: boolean;
  /** The engine ranks several primaries and steers receives through them. */
  primariesAvailable?: boolean;
  /** An address can be paid out of several channels in one transaction. */
  channelSendAvailable?: boolean;
  engineVersion?: string;
}
export interface CreatedWallet extends WalletRecord {
  mnemonic?: string;
  /** Creation-only notices supplied by the wallet, limited to five 512-character strings. */
  warnings?: string[];
}
export interface CreateWalletInput {
  name?: string;
  network?: Network;
  primaryUri?: string;
  electrum?: ElectrumServer;
  /** An existing recovery phrase to restore instead of generating a new one. */
  mnemonic?: string;
  /** Hosts only: a wallet the host holds on another network, whose recovery phrase this one shares. Not with `mnemonic`. */
  seedFrom?: { walletId: string; network: Network };
  /** Explicit browser import opt-in. The previous wallet must be closed. */
  recoveryAutoApply?: boolean;
}
/** Public recovery progress only, without capsules, keys or transport credentials. */
export interface WalletRecoveryStatus {
  mode: "off" | "peer-storage" | "async-remote" | "quorum";
  state: "disabled" | "running" | "restore-required" | "restoring" | "restart-required" | "fenced";
  importPending: boolean;
  importComplete: boolean;
  autoApply: {
    enabled: boolean;
    phase: "idle" | "settling" | "applying" | "applied" | "refused";
    lastReason: string | null;
  };
  capsuleCount: number;
  backupChannelCount: number | null;
  channels: {
    channelId: string;
    status: string;
    restoreRecencyUnproven: boolean;
    fundingUnidentified: boolean;
  }[];
}
/** One read of what the engine reports about itself, for the owner to inspect. */
export interface WalletDiagnostics {
  primaryTransport?: 'iroh-direct' | 'iroh-relay' | 'iroh-unknown' | 'tor' | 'tcp' | 'ws' | null;
  primaryRttMs?: number | null;
  checkedAt: number;
  demo?: boolean;
  wallet?: WalletRecord["lfbw"] | null;
  blockHeight?: number | null;
  electrumConnected?: boolean | null;
  primaryConnected?: boolean | null;
  balance?: { onchain: number; lightning: number; splicingSats: number } | null;
  sendableSats?: number | null;
  /** The network map routes are found on (GET /graph/info). */
  graph?: { nodes: number; channels: number; lastSyncAt: number | null } | null;
  utxos?: { valueSats: number; height: number }[] | null;
  /** Each ranked primary's connection, when the engine ranks them. */
  primaries?:
    | {
        pubkey: string;
        rank: number;
        connected: boolean;
        transport: 'iroh-direct' | 'iroh-relay' | 'iroh-unknown' | 'tor' | 'tcp' | 'ws' | null;
        rttMs: number | null;
      }[]
    | null;
  channels?:
    | {
        channelId: string;
        withPrimary: boolean;
        /** The configured rank of the channel's peer, or null when it is not a ranked primary. */
        peerRank?: number | null;
        state: string;
        htlcUsable: boolean | null;
        fundingConfirmed: boolean | null;
        fundingTxid: string | null;
        capacitySats: number;
        localBalanceSats: number;
        remoteBalanceSats: number;
        pendingSpliceLocalBalanceSats?: number;
        payThroughSplice?: boolean;
        restoreRecencyUnproven?: boolean;
        fundingUnaccounted?: boolean;
      }[]
    | null;
  directFunding?: {
    lspPubkey: string | null;
    lspHost: string | null;
    lspPort: number | null;
    allowSplice: boolean | null;
    allowUnpairedSplice: boolean | null;
    unpairedSpliceDepth: number | null;
    minAmountSat: number | null;
  } | null;
}
export interface WalletClientInterface {
  readonly connection: Connection;
  readonly demo: boolean;
  selectWallet(id: string): void;
  getConfig(): Promise<HostConfig>;
  getRecoveryPhrase(): Promise<string>;
  getRecoveryStatus(): Promise<WalletRecoveryStatus>;
  listWallets(): Promise<WalletRecord[]>;
  createWallet(input?: CreateWalletInput): Promise<CreatedWallet>;
  snapshot(): Promise<WalletSnapshot>;
  quoteMax(input: MaxInput): Promise<MaxQuote>;
  /**
   * While the wallet holds an asset, its primary holds a price for each review
   * and each quote, at most eight unused ones: ask at the review, not at each key.
   */
  prepareSend(input: SendInput): Promise<SendReview>;
  prepareDrain(input: DrainInput): Promise<SendReview>;
  getDrain(requestId: string): Promise<DrainProgress>;
  cancelDrain(requestId: string): Promise<DrainProgress>;
  send(review: SendReview): Promise<SendResult>;
  /** In units it takes a price from the primary too, see `prepareSend`. */
  quoteReceive(input?: ReceiveInput): Promise<ReceiveQuote>;
  receive(quote: ReceiveQuote): Promise<ReceiveRequest>;
  getReceiveStatus(request: ReceiveRequest): Promise<ReceiveStatus>;
  importReceiveRequest(
    uri: string,
    expectedPaymentHash?: string,
  ): Promise<ReceiveRequest>;
  updatePrimary(uri: string, fallbackUri?: string): Promise<WalletRecord>;
  listPrimaries(): Promise<PrimariesPolicy>;
  addPrimary(input: AddPrimaryInput): Promise<PrimariesPolicy>;
  removePrimary(pubkey: string): Promise<PrimariesPolicy>;
  reorderPrimaries(pubkeys: string[]): Promise<PrimariesPolicy>;
  setPrimariesThreshold(sats: number | null): Promise<PrimariesPolicy>;
  /** The assets this wallet can switch to. Refused with ASSETS_UNAVAILABLE unless its record says `assets`. */
  listAssets(): Promise<AssetUnit[]>;
  /** Whether the wallet can switch to an asset by its ID, or to bitcoin with null. */
  canConvert(to: string | null): Promise<ConversionCheck>;
  /**
   * What the switch costs. Where its fee is more than a tenth of what it moves,
   * a wallet can refuse it with SWITCH_FEE_HIGH. The error then has the fee and
   * its rate, and the same price is given once that rate is named here.
   */
  quoteConversion(input: { to: string | null; satPerVbyte?: number | null }): Promise<ConversionReview>;
  /**
   * Starts the reviewed switch: a money call, made once and never repeated. An
   * error says that this call started nothing, and SWITCH_IN_PROGRESS that a
   * switch is under way already, this one or another. A review that was sent
   * before is answered with its switch, and one that may have started as
   * `uncertain`: ask for it with `getConversion`, never start another.
   */
  convert(review: ConversionReview): Promise<Conversion>;
  /** A switch by the ID of its review. */
  getConversion(id: string): Promise<Conversion>;
  startWallet(): Promise<void>;
  refreshWallet(): Promise<void>;
  retrySetup(): Promise<void>;
  diagnostics(): Promise<WalletDiagnostics>;
}
export class WalletError extends Error {
  code: string;
  status?: number;
  /** When to try again, in milliseconds since 1970 by this device's clock, where the asset module says so. */
  retryAt?: number;
  /** With SWITCH_FEE_HIGH, the fee of the switch and the rate that `quoteConversion` takes. */
  feeSats?: number;
  satPerVbyte?: number;
  constructor(message: string, code?: string, status?: number);
}
/**
 * Where a client keeps each wallet's completed activity between launches.
 * `load` returns the rows the client last saved for the wallet (anything
 * malformed is ignored); `save` receives every completed row, newest first.
 * Without a store the ledger lives in memory for the client's lifetime.
 */
export interface ActivityStore {
  load(
    walletId: string,
  ): Activity[] | null | undefined | Promise<Activity[] | null | undefined>;
  save(walletId: string, rows: Activity[]): void | Promise<void>;
}
export class WalletClient implements WalletClientInterface {
  constructor(
    connection: Connection,
    options?: {
      fetch?: typeof globalThis.fetch;
      /** In place of the device's clock, and taken to be one that nobody sets. */
      now?: () => number;
      store?: ActivityStore;
    },
  );
  readonly connection: Connection;
  readonly demo: boolean;
  selectWallet(id: string): void;
  getConfig(): Promise<HostConfig>;
  getRecoveryPhrase(): Promise<string>;
  getRecoveryStatus(): Promise<WalletRecoveryStatus>;
  listWallets(): Promise<WalletRecord[]>;
  createWallet(input?: CreateWalletInput): Promise<CreatedWallet>;
  snapshot(): Promise<WalletSnapshot>;
  quoteMax(input: MaxInput): Promise<MaxQuote>;
  prepareSend(input: SendInput): Promise<SendReview>;
  prepareDrain(input: DrainInput): Promise<SendReview>;
  getDrain(requestId: string): Promise<DrainProgress>;
  cancelDrain(requestId: string): Promise<DrainProgress>;
  send(review: SendReview): Promise<SendResult>;
  quoteReceive(input?: ReceiveInput): Promise<ReceiveQuote>;
  receive(quote: ReceiveQuote): Promise<ReceiveRequest>;
  getReceiveStatus(request: ReceiveRequest): Promise<ReceiveStatus>;
  importReceiveRequest(
    uri: string,
    expectedPaymentHash?: string,
  ): Promise<ReceiveRequest>;
  updatePrimary(uri: string, fallbackUri?: string): Promise<WalletRecord>;
  listPrimaries(): Promise<PrimariesPolicy>;
  addPrimary(input: AddPrimaryInput): Promise<PrimariesPolicy>;
  removePrimary(pubkey: string): Promise<PrimariesPolicy>;
  reorderPrimaries(pubkeys: string[]): Promise<PrimariesPolicy>;
  setPrimariesThreshold(sats: number | null): Promise<PrimariesPolicy>;
  listAssets(): Promise<AssetUnit[]>;
  canConvert(to: string | null): Promise<ConversionCheck>;
  quoteConversion(input: { to: string | null; satPerVbyte?: number | null }): Promise<ConversionReview>;
  convert(review: ConversionReview): Promise<Conversion>;
  getConversion(id: string): Promise<Conversion>;
  startWallet(): Promise<void>;
  refreshWallet(): Promise<void>;
  retrySetup(): Promise<void>;
  diagnostics(): Promise<WalletDiagnostics>;
}
/** The preview's assets, made up. */
export const DEMO_ASSETS: AssetUnit[];
export class DemoWalletClient implements WalletClientInterface {
  /**
   * `unit` previews a wallet that can hold assets: the ID of one of
   * DEMO_ASSETS, or null for bitcoin. Left out, the preview knows no assets.
   * A switch goes through its phases by the clock `now`, in 20 seconds, and
   * ends as `switchEnds` says, which is "done" if left out. A payment in units
   * ends as `sendEnds` says, or is refused at `send`. A request in units is
   * paid after 5 seconds, or as `receiveEnds` says: never, or taken back
   * 15 seconds after it was paid.
   */
  constructor(options?: {
    unit?: string | null;
    now?: () => number;
    switchEnds?: "done" | "returned" | "closed" | "stuck" | "uncertain";
    sendEnds?: "paid" | "failed" | "uncertain" | "refused";
    receiveEnds?: "paid" | "expired" | "lost";
  });
  readonly connection: Connection;
  readonly demo: boolean;
  selectWallet(id: string): void;
  getConfig(): Promise<HostConfig>;
  getRecoveryPhrase(): Promise<string>;
  getRecoveryStatus(): Promise<WalletRecoveryStatus>;
  listWallets(): Promise<WalletRecord[]>;
  createWallet(input?: CreateWalletInput): Promise<CreatedWallet>;
  snapshot(): Promise<WalletSnapshot>;
  quoteMax(input: MaxInput): Promise<MaxQuote>;
  prepareSend(input: SendInput): Promise<SendReview>;
  prepareDrain(input: DrainInput): Promise<SendReview>;
  getDrain(requestId: string): Promise<DrainProgress>;
  cancelDrain(requestId: string): Promise<DrainProgress>;
  send(review: SendReview): Promise<SendResult>;
  quoteReceive(input?: ReceiveInput): Promise<ReceiveQuote>;
  receive(quote: ReceiveQuote): Promise<ReceiveRequest>;
  getReceiveStatus(request: ReceiveRequest): Promise<ReceiveStatus>;
  importReceiveRequest(
    uri: string,
    expectedPaymentHash?: string,
  ): Promise<ReceiveRequest>;
  updatePrimary(uri: string, fallbackUri?: string): Promise<WalletRecord>;
  listPrimaries(): Promise<PrimariesPolicy>;
  addPrimary(input: AddPrimaryInput): Promise<PrimariesPolicy>;
  removePrimary(pubkey: string): Promise<PrimariesPolicy>;
  reorderPrimaries(pubkeys: string[]): Promise<PrimariesPolicy>;
  setPrimariesThreshold(sats: number | null): Promise<PrimariesPolicy>;
  listAssets(): Promise<AssetUnit[]>;
  canConvert(to: string | null): Promise<ConversionCheck>;
  quoteConversion(input: { to: string | null; satPerVbyte?: number | null }): Promise<ConversionReview>;
  convert(review: ConversionReview): Promise<Conversion>;
  getConversion(id: string): Promise<Conversion>;
  startWallet(): Promise<void>;
  refreshWallet(): Promise<void>;
  retrySetup(): Promise<void>;
  diagnostics(): Promise<WalletDiagnostics>;
}
export const DEFAULT_PRIMARY_URI: string;
export const DEFAULT_IROH_PRIMARY_URI: string;
export const DEFAULT_HOST_URL: string;
/** Routing fee a Lightning send may pay above the estimate. */
export const LIGHTNING_FEE_HEADROOM_SATS: number;
/** The highest fee rate a splice takes, in sats per virtual byte. */
export const MAX_FEE_RATE: number;
export function parseSats(input: string | number): number;
export function formatSats(input: number): string;
/**
 * An amount of an asset as people type it, as the exact decimal string of its
 * units. `decimals` is the asset's; null reads whole units. Refuses more
 * decimals than that and anything over 2^64-1 with INVALID_AMOUNT.
 */
export function parseUnits(input: string, decimals: number | null): string;
/** Units as an amount of their asset, with every decimal it has. */
export function formatUnits(units: string, decimals: number | null): string;
/** What a code of the asset part, or a phase of a switch, means in plain words. One that is not known gets a general sentence. */
export function assetMessage(code: string): string;
/**
 * The same, and more to the point where `details` say what is meant, how much,
 * or until when: an error or a `ConversionCheck` of this package, or what the
 * asset module said beside its code, as it came. A wait is counted from the
 * `now` in them, which is the wallet's own time, or else from the last
 * argument, which is `Date.now()` when left out.
 */
export function refusalMessage(
  code: string,
  details?: {
    retryAt?: number | null;
    now?: number | null;
    phase?: string;
    needs?: { side?: string } | null;
    limits?: { leastSats: number; mostSats: number } | null;
    givesAbout?: { sats: number } | null;
    feeSats?: number | null;
  } | null,
  now?: number,
): string;
export function validatePrimaryUri(input: string): string;
export function normalizeConnection(connection: Connection): Connection;
export function btcStringToSats(
  input: string,
): { ok: true; sats: number } | { ok: false; code: string };
export function satsToBtcString(sats: number | bigint): string;
export function buildBip21(input?: {
  address?: string;
  amountSats?: number;
  message?: string;
  label?: string;
  lightning?: string;
  funding?: string;
}): string;
export interface PaymentWarning {
  code: string;
  message: string;
}
export type ParsedPayment =
  | { kind: "empty" }
  | { kind: "invalid"; code: string; message: string }
  | {
      kind: "bolt11";
      invoice: string;
      network: string;
      /** Null when the invoice names no amount. One that asks for a part of a sat is rounded up. */
      amountSats: number | null;
      /** The exact amount, only where `amountSats` is rounded up. */
      amountMsat?: string;
      warnings: PaymentWarning[];
    }
  | {
      kind: "bolt12";
      offer: string;
      amountSats?: number | null;
      warnings: PaymentWarning[];
    }
  | {
      kind: "onchain";
      address: string;
      amountSats?: number | null;
      label?: string;
      message?: string;
      lightning?: ParsedPayment | null;
      funding?: {
        envelope: string;
        expiresAt: number;
        amountSats: number | null;
        /** What the receiver records a payment of this request under. */
        receiptHash: string | null;
      } | null;
      warnings: PaymentWarning[];
    };
export function parsePayment(
  input: string,
  options?: { network?: string; now?: number },
): ParsedPayment;
export function mergeActivity(
  input: {
    payments?: Array<Record<string, unknown>>;
    invoices?: Array<Record<string, unknown>>;
    transactions?: Array<Record<string, unknown>>;
    channels?: Array<Record<string, unknown>>;
    sentTxids?: string[];
    /** The asset module's payments and switches. */
    assetHistory?: Array<Record<string, unknown>>;
  },
  now?: number,
): Activity[];

export interface EmbeddedRuntimeRequest {
  method: "GET" | "POST" | "PATCH" | "PUT" | "DELETE";
  path: string;
  body?: unknown;
}
/** Local engine or worker RPC. Raw route results; never a remote wallet host. */
export interface EmbeddedRuntime {
  request(request: EmbeddedRuntimeRequest): unknown | Promise<unknown>;
  close?(): void | Promise<void>;
}
export class EmbeddedWalletClient extends WalletClient {
  constructor(options: {
    runtime: EmbeddedRuntime;
    walletId?: string;
    store?: ActivityStore;
  });
  readonly embedded: true;
  close(): Promise<void>;
}

export interface ParsedPrimary {
  pubkey: string;
  host: string;
  port: number;
  uri: string;
  transport?:
    | { type: "iroh"; endpointId: string; relayUrl?: string }
    /** A Porch link: the relay's WebSocket URL with the node's route id. `host` is the relay's and `port` is 0. */
    | { type: "ws"; url: string };
}
export function parsePrimaryUri(input: string): ParsedPrimary;
export function parsePrimaryFallback(primary: ParsedPrimary, input?: string): ParsedPrimary | undefined;

export * from "./paired-assets.js";
