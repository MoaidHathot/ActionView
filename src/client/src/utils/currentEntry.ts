import type { Entry } from '../types';

// SignalR, a feed reload and a mutation response can arrive out of order.
export function latestEntry(previous: Entry | null | undefined, incoming: Entry): Entry {
  if (!previous || previous.id !== incoming.id || previous.receivedAt !== incoming.receivedAt)
    return incoming;
  const a = previous.revision ?? 1,
    b = incoming.revision ?? 1;
  return a > b || (a === b && (previous.workflow?.sequence ?? 0) > (incoming.workflow?.sequence ?? 0))
    ? previous
    : incoming;
}
