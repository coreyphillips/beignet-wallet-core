import type { Activity } from "./core/index.js";
import type { WalletSession } from "./session.js";
import { ensure } from "./utils.js";

export interface PaymentNote {
  text: string;
  /** Retain the original address to check a later match to a request. */
  address?: string;
}

/** Synchronous operations on an unlocked, encrypted local store. Throw on failure. */
export interface PaymentNoteStore {
  read(scope: string): ReadonlyMap<string, PaymentNote>;
  /** Delete the entry when note.text is empty. */
  save(scope: string, key: string, note: PaymentNote): void;
  /** Atomically rename keys without overwriting an existing destination. */
  move(scope: string, moves: ReadonlyMap<string, string>): void;
}

export function canAnnotate(item: Activity): boolean {
  return item.status === "completed" && (item.kind === "sent" || item.kind === "received") &&
    (!item.receiveStatus || item.receiveStatus.phase === "completed");
}

function incoming(txid: string, amount: number, assigned: string[] = []) {
  return JSON.stringify([txid, amount, ...assigned]);
}

/** Map settled activity IDs to local storage keys using the complete wallet activity list. */
export function paymentNoteKeys(activity: readonly Activity[]): ReadonlyMap<string, string> {
  // A batch can leave an equal balance on different unassigned outputs.
  // Include the allocation so a note never slides to a different remainder.
  const assigned = new Map<string, string[]>();
  for (const { id, receiveStatus } of activity) {
    if (receiveStatus?.method !== "bitcoin") continue;
    for (const { txid, amountSats } of receiveStatus.transactions ?? []) {
      const outputs = assigned.get(txid) ?? [];
      outputs.push(JSON.stringify([id, amountSats]));
      assigned.set(txid, outputs);
    }
  }
  const keys = new Map<string, string>();
  for (const item of activity) {
    if (!canAnnotate(item)) continue;
    const { id, kind, txid, amountSats } = item;
    keys.set(id, kind === "received" && txid && id === "transaction:" + txid
      ? incoming(txid, amountSats, assigned.get(txid)?.sort())
      : "activity:" + id);
  }
  return keys;
}

function reconcile(activity: readonly Activity[], keys: ReadonlyMap<string, string>,
  notes: ReadonlyMap<string, PaymentNote>) {
  const moves = new Map<string, string>();
  if (!notes.size) return moves;
  const counts = new Map<string, number>();
  for (const { txid, receiveStatus } of activity) {
    const ids = new Set(receiveStatus?.txids);
    if (txid) ids.add(txid);
    for (const tx of receiveStatus?.transactions ?? []) ids.add(tx.txid);
    for (const id of ids) counts.set(id, (counts.get(id) ?? 0) + 1);
  }
  // Move a note only when one confirmed transaction paid exactly one request.
  for (const item of activity) {
    const { receiveRequest: request, receiveStatus: status } = item;
    const to = keys.get(item.id);
    const tx = status?.transactions?.[0];
    if (!to || notes.has(to) || item.kind !== "received" || item.receiveStatusUnavailable ||
        request?.bitcoinTracking !== "unique" || !request.address || status?.method !== "bitcoin" ||
        status.transactions?.length !== 1 || !tx?.confirmed || tx.amountSats !== item.amountSats ||
        status.txids?.length !== 1 || status.txids[0] !== tx.txid || counts.get(tx.txid) !== 1) continue;
    const from = incoming(tx.txid, tx.amountSats);
    const note = notes.get(from);
    if (note && (!note.address || note.address === request.address)) moves.set(from, to);
  }
  return moves;
}

/** Local notes for a single open session. No payment memo or network request is modified. */
export function paymentNotes(wallet: WalletSession, store: PaymentNoteStore) {
  const { scope } = wallet;
  const seen = new WeakMap<Activity, string>();

  function current() {
    const { phase, snapshot } = wallet.getState();
    ensure(phase !== "closed", "SESSION_CLOSED", "Open the wallet again.");
    ensure(scope && phase !== "background" && snapshot, "NOTES_UNAVAILABLE", "Open wallet activity first.");
    const { activity } = snapshot;
    const keys = paymentNoteKeys(activity);
    const notes = new Map(store.read(scope));
    const moves = reconcile(activity, keys, notes);
    if (moves.size) {
      store.move(scope, moves);
      for (const [from, to] of moves) {
        notes.set(to, notes.get(from)!);
        notes.delete(from);
      }
    }
    return { activity, keys, notes };
  }

  return {
    /** Read private text by activity ID. Reconcile newly matched Bitcoin receipts first. */
    read(): ReadonlyMap<string, string> {
      const { activity, keys, notes } = current();
      const result = new Map<string, string>();
      for (const item of activity) {
        const key = keys.get(item.id);
        if (!key) continue;
        seen.set(item, key);
        const note = notes.get(key);
        if (note) result.set(item.id, note.text);
      }
      return result;
    },
    /** Pass a row from this session's snapshot. Empty or whitespace-only text removes the note. */
    save(item: Activity, text: string): void {
      const { activity, keys, notes } = current();
      const key = keys.get(item.id);
      const row = activity.find(entry => entry.id === item.id);
      ensure(key && row && (row === item || seen.get(item) === key),
        "NOTE_UNAVAILABLE", "Choose a settled payment in the current wallet.");
      const address = row.address ?? notes.get(key)?.address;
      store.save(scope, key, { text: text.trim(), ...(address && { address }) });
      seen.set(item, key);
    },
  };
}
