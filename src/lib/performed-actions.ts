import type { HnHelperDomAction } from "./actions";
import { parsePositiveSafeInteger } from "./actions";

export type StateChange = Pick<HnHelperDomAction, "state" | "stateEffect">;

const states = [
  "upvoted",
  "downvoted",
  "flagged",
  "favorited",
  "hidden",
] as const satisfies readonly StateChange["state"][];

const accountStorageKeyPrefix = "hnHelperPerformedActions:v2:account:";

export function storageKeyForAccount(username: string) {
  return `${accountStorageKeyPrefix}${encodeURIComponent(username)}`;
}

export type Ledger = Record<StateChange["state"], Record<string, true>>;

export function empty(): Ledger {
  return {
    upvoted: {},
    downvoted: {},
    flagged: {},
    favorited: {},
    hidden: {},
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function isStoredItems(value: unknown): value is Record<string, true> {
  return (
    isRecord(value) &&
    Object.entries(value).every(
      ([itemId, stored]) =>
        stored === true && parsePositiveSafeInteger(itemId) != null
    )
  );
}

function isStoredLedger(value: unknown): value is Ledger {
  return (
    isRecord(value) &&
    Object.keys(value).length === states.length &&
    states.every((state) => isStoredItems(value[state]))
  );
}

export function read(value: unknown): Ledger {
  return isStoredLedger(value) ? value : empty();
}

function withoutStoredItem(
  items: Record<string, true>,
  itemId: string
): Record<string, true> {
  return Object.fromEntries(
    Object.entries(items).filter(([storedItemId]) => storedItemId !== itemId)
  ) as Record<string, true>;
}

export function apply(
  current: Ledger,
  action: StateChange,
  itemId: number
): Ledger {
  const next: Ledger = {
    upvoted: { ...current.upvoted },
    downvoted: { ...current.downvoted },
    flagged: { ...current.flagged },
    favorited: { ...current.favorited },
    hidden: { ...current.hidden },
  };
  const key = String(itemId);

  if (action.stateEffect === "perform") {
    next[action.state][key] = true;
    if (action.state === "upvoted") {
      next.downvoted = withoutStoredItem(next.downvoted, key);
    } else if (action.state === "downvoted") {
      next.upvoted = withoutStoredItem(next.upvoted, key);
    }
  } else {
    next[action.state] = withoutStoredItem(next[action.state], key);
  }

  return next;
}
