import type { WorkflowState } from '../types';

export function ResponseLedger({ state }: { state: WorkflowState }) {
  if (!state.responses.length) return null;
  return (
    <details className="entry-versions">
      <summary>Workflow receipts · {state.responses.length}</summary>
      <ol className="work-ledger">
        {[...state.responses].reverse().map((r) => (
          <li key={r.id}>
            <strong>{r.target}</strong> · {r.kind} · <b>{r.status}</b> ·{' '}
            <time>{new Date(r.createdAt).toLocaleString()}</time>
            {r.message && <p>{r.message}</p>}
            {r.externalRef && <code>{r.externalRef}</code>}
            <details>
              <summary>Decision at v{r.revision}</summary>
              <pre>{JSON.stringify(r.payload, null, 2)}</pre>
              <code>{r.id}</code>
            </details>
          </li>
        ))}
      </ol>
    </details>
  );
}
