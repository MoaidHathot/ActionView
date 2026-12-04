import { useState } from 'react';
import { Archive, Trash2 } from 'lucide-react';
import { api } from '../api/client';
import type { BatchItemFailure } from '../types';

export interface BatchFeedback {
  batchId?: string;
  message: string;
  failures: BatchItemFailure[];
}

interface Props {
  ids: string[];
  commonActions: string[];
  effects: Record<string,string>;
  onComplete: (feedback: BatchFeedback) => void;
}

export function BatchActionBar({ ids, commonActions, effects, onComplete }: Props) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const run = async (operation: 'archive' | 'delete' | 'action', label?: string) => {
    const count = ids.length;
    if (!count || busy) return;
    if (operation === 'delete' && !window.confirm(`Permanently delete ${count} selected ${count === 1 ? 'entry' : 'entries'} and their saved versions?`)) return;
    if (operation === 'action' && !window.confirm(`Run “${label}” on ${count} selected entries?${effects[label!] ? '\n\n'+effects[label!] : ''}`)) return;
    const batchId=operation==='action'?newBatchId():undefined;
    setBusy(true);
    setError('');
    try {
      // Capture explicit IDs. A new matching entry arriving during the request is not selected.
      const result = operation === 'archive' ? await api.batchDismiss(ids) : operation === 'delete'
        ? await api.batchDelete(ids) : await api.batchAction(ids, label!,batchId!);
      const done = result.dismissed ?? result.deleted ?? result.succeeded ?? 0;
      const verb = operation === 'archive' ? 'Archived' : operation === 'delete' ? 'Deleted' : `Ran “${label}” on`;
      const failures = result.failures ?? result.items?.filter(i=>i.status!=='succeeded').map(i=>({id:i.id,code:i.status,message:i.message??i.status,retrySafe:i.retrySafe})) ?? [];
      let message = `${verb} ${done} of ${count} selected ${count === 1 ? 'entry' : 'entries'}.`;
      if (result.skipped) message += ` ${result.skipped} no longer active.`;
      if (failures.length) message += result.items ? ` ${failures.length} need attention.` : ` ${failures.length} failed.`;
      if (result.skipped === undefined && !failures.length && done < count) message += ` ${count - done} skipped or failed.`;
      onComplete({ message, failures, batchId });
    } catch (err) {
      if(batchId) onComplete({message:'Unable to confirm this batch. Inspect its receipt before starting another run.',failures:[],batchId});
      else setError(`Could not complete the batch: ${err instanceof Error ? err.message : String(err)}`);
    } finally { setBusy(false); }
  };

  return <div className="batch-bar" aria-busy={busy}>
    <strong className="batch-count">{busy ? 'Working…' : `${ids.length} selected`}</strong>
    <div className="batch-bar-actions">
      <button className="action-btn action-default" disabled={busy || !ids.length} onClick={() => run('archive')}><Archive size={14} /> Archive</button>
      <button className="action-btn action-danger-outline" disabled={busy || !ids.length} onClick={() => run('delete')}><Trash2 size={14} /> Delete</button>
      {commonActions.length > 0 && <select aria-label="Run a shared entry action" className="filter-select" value="" disabled={busy}
        onChange={e => { if (e.target.value) void run('action', e.target.value); }}>
        <option value="">Shared actions…</option>
        {commonActions.map(label => <option key={label} value={label}>{label}</option>)}
      </select>}
    </div>
    {error && <span className="batch-error" role="alert">{error}</span>}
  </div>;
}

function newBatchId() {
  if (typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  const b=crypto.getRandomValues(new Uint8Array(16));b[6]=(b[6]&15)|64;b[8]=(b[8]&63)|128;
  const hex=Array.from(b,n=>n.toString(16).padStart(2,'0')).join('');
  return [hex.slice(0,8),hex.slice(8,12),hex.slice(12,16),hex.slice(16,20),hex.slice(20)].join('-');
}
