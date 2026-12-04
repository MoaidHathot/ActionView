import { useEffect, useMemo, useState } from 'react';
import { createTwoFilesPatch } from 'diff';
import { GitCompareArrows } from 'lucide-react';
import { api } from '../api/client';
import type { Entry, EntryRevisionInfo } from '../types';
import { DiffBlock } from './content-blocks/DiffBlock';

// Compare the producer's fields, without presenting receipt, viewed, pin or archive
// bookkeeping as edits. Historical content/actions are displayed strictly as text.
const fields = ['title', 'subtitle', 'type', 'source', 'severity', 'priority', 'icon', 'tags', 'groupId',
  'groupLabel', 'content', 'actions'] as const satisfies readonly (keyof Entry)[];

function printable(value: unknown): string {
  if (value === undefined) return '';
  if (typeof value === 'string') return value;
  return JSON.stringify(value, (_key, v) => v && typeof v === 'object' && !Array.isArray(v)
    ? Object.fromEntries(Object.keys(v).sort().map(k => [k, v[k]])) : v, 2);
}

function Comparison({ before, after }: { before: Entry; after: Entry }) {
  const changes = useMemo(() => fields.flatMap(field => {
    const left = printable(before[field]);
    const right = printable(after[field]);
    return left === right ? [] : [{ field, left, right }];
  }), [before, after]);
  const [picked, setPicked] = useState('');
  const change = changes.find(c => c.field === picked) ?? changes[0];
  const patch = useMemo(() => change && createTwoFilesPatch('before', 'after', change.left, change.right,
    undefined, undefined, { context: 3, timeout: 200 }), [change]);

  if (!change) return <p>These versions have the same review content.</p>;
  return <>
    <div className="revision-fields" role="group" aria-label="Changed fields">
      <span>Changed fields</span>
      {changes.map(c => <button key={c.field} type="button" className="revision-field" aria-pressed={change.field === c.field}
        onClick={() => setPicked(c.field)}>{c.field}</button>)}
    </div>
    {patch ? <DiffBlock block={{ type: 'diff', filename: `${change.field} · v${before.revision ?? 1} → v${after.revision ?? 1}`, body: patch }} /> :
      <div className="revision-raw"><p>Large change — showing the two values.</p>
        <details><summary>Before</summary><pre>{change.left}</pre></details>
        <details><summary>After</summary><pre>{change.right}</pre></details>
      </div>}
  </>;
}

function VersionPair({ entry, versions }: { entry: Entry; versions: EntryRevisionInfo[] }) {
  const [from, setFrom] = useState(versions[1].number);
  const [to, setTo] = useState(versions[0].number);
  const [result, setResult] = useState<{ key: string; pair?: [Entry, Entry]; error?: string }>();
  const key = `${from}:${to}`;
  useEffect(() => {
    let active = true;
    const load = (n: number) => n === entry.revision ? Promise.resolve(entry) : api.getRevision(entry.id, n, entry.status === 'archived',entry.receivedAt);
    Promise.all([load(from), load(to)]).then(pair => { if (active) setResult({ key, pair }); })
      .catch(() => { if (active) setResult({ key, error: 'Could not load this version. Reopen Changes to refresh the list.' }); });
    return () => { active = false; };
  }, [entry, from, to, key]);
  const options = (values: EntryRevisionInfo[]) => values.map(v => <option key={v.number} value={v.number}>
    v{v.number}{v.number === entry.revision ? ' (current)' : ''} · {new Date(v.savedAt).toLocaleString()}
  </option>);
  return <>
    <div className="revision-controls">
      <label>From <select value={from} onChange={e => setFrom(Number(e.target.value))}>{options(versions.filter(v => v.number < to))}</select></label>
      <label>To <select value={to} onChange={e => setTo(Number(e.target.value))}>{options(versions.filter(v => v.number > from))}</select></label>
    </div>
    {result?.key !== key ? <p role="status">Loading comparison…</p> : result.pair
      ? <Comparison before={result.pair[0]} after={result.pair[1]} /> : <p role="alert">{result.error}</p>}
  </>;
}

function VersionList({ entry }: { entry: Entry }) {
  const [versions, setVersions] = useState<EntryRevisionInfo[]>();
  const [error, setError] = useState(false);
  useEffect(() => {
    let active = true;
    api.getRevisions(entry.id, entry.status === 'archived',entry.receivedAt).then(data => { if (active) setVersions(data); })
      .catch(() => { if (active) setError(true); });
    return () => { active = false; };
  }, [entry.id, entry.status, entry.receivedAt]);
  return <div className="revision-panel">
    {error ? <p role="alert">Could not load versions. Close and reopen Changes to retry.</p> : !versions ? <p role="status">Loading versions…</p>
      : versions.length > 1 ? <VersionPair entry={entry} versions={versions} /> : <p>No previous versions are available.</p>}
  </div>;
}

export function EntryVersions({ entry }: { entry: Entry }) {
  const [open, setOpen] = useState(false);
  if ((entry.revision ?? 1) < 2) return null;
  return <details className="entry-versions" onToggle={e => setOpen(e.currentTarget.open)}>
    <summary><GitCompareArrows size={15} /> Changes <span>v{entry.revision}</span></summary>
    {open && <VersionList key={`${entry.id}:${entry.revision}`} entry={entry} />}
  </details>;
}
