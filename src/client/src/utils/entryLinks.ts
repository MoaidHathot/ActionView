import type { ContentBlock, Entry } from '../types';

export function entryLink(
  entry: Pick<Entry, 'id' | 'status' | 'receivedAt'>,
  block?: ContentBlock,
  path?: number[],
  item?: string,
) {
  const url = new URL(window.location.pathname, window.location.origin);
  url.searchParams.set('entry', entry.id);
  if (entry.receivedAt) url.searchParams.set('instance', entry.receivedAt);
  if (entry.status === 'archived') url.searchParams.set('archived', '1');
  if (block?.id) url.searchParams.set('block', block.id);
  else if (path?.length) url.searchParams.set('path', path.join('.'));
  if (item) url.searchParams.set('item', item);
  return url.toString();
}
export function findBlockPath(
  blocks: ContentBlock[],
  id: string,
  prefix: number[] = [],
): number[] | undefined {
  for (const [i, b] of blocks.entries()) {
    const here = [...prefix, i];
    if (b.id === id) return here;
    const nested = findBlockPath(b.content ?? [], id, here);
    if (nested) return nested;
    for (const [j, tab] of (b.tabs ?? []).entries()) {
      const hit = findBlockPath(tab.content ?? [], id, [...here, j]);
      if (hit) return hit;
    }
  }
}
export function linkTarget(entry: Entry) {
  const q = new URLSearchParams(window.location.search);
  const linked = q.get('entry') === entry.id;
  const [resume, row] = (entry.workflow?.focus ?? entry.workflow?.summary?.target ?? '').split('/');
  const explicit = linked && (q.has('block') || q.has('path'));
  const id = explicit ? q.get('block') : resume;
  const path = id
    ? findBlockPath(entry.content, id)
    : explicit && q.has('path')
      ? q.get('path')!.split('.').map(Number)
      : undefined;
  return { path, item: explicit ? q.get('item') : row, id };
}
