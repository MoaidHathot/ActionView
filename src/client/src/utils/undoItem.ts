export interface UndoItem {
  id: number;
  entryId: string;
  entryTitle: string;
  actionLabel: string;
  windowSeconds: number;
  createdAt: number;
}

let nextUndoId = 0;

export function createUndoItem(
  entryId: string,
  entryTitle: string,
  actionLabel: string,
  windowSeconds: number,
): UndoItem {
  return {
    id: nextUndoId++,
    entryId,
    entryTitle,
    actionLabel,
    windowSeconds,
    createdAt: Date.now(),
  };
}
