import { useCallback, useContext, useEffect, useRef, useState } from 'react';
import type { Answers, ContentBlock, Entry, QuestionField, ReviewItem, WorkInput } from '../../types';
import { ReviewContext } from '../../context/ReviewContext';
import { api } from '../../api/client';
import { Evidence } from '../Evidence';
import { useEvidenceExpiry } from '../../hooks/useEvidenceExpiry';
import { staleEvidence } from '../../utils/evidence';
import { CopyButton } from '../CopyButton';
import { entryLink } from '../../utils/entryLinks';
import { DiffBlock } from './DiffBlock';
import { createTwoFilesPatch } from 'diff';

const labels: Record<string, string> = {
  pending: 'Needs input',
  ready: 'Ready',
  skipped: 'Skipped',
  needsReview: 'Review changes',
  waiting: 'Waiting on producer',
  completed: 'Completed',
  failed: 'Failed',
  unknown: 'Outcome unknown',
  queued: 'Queued',
  claimed: 'Claimed',
  launched: 'Launched',
  succeeded: 'Succeeded',
  superseded: 'Superseded',
  withdrawn: 'Withdrawn',
};
const label = (s?: string) => labels[s ?? 'pending'] ?? s;
const stamp = (e: Entry) => ({
  revision: e.revision ?? 1,
  sequence: e.workflow?.sequence ?? 0,
  instance: e.receivedAt ?? null,
});
type Pending = ReturnType<typeof stamp> & { draft?: string; answers?: Answers };
function readPending(key: string): Pending | null {
  try {
    return JSON.parse(localStorage.getItem(key) ?? 'null');
  } catch {
    return null;
  }
}

function AnswerFields({
  fields,
  answers,
  onChange,
  disabled,
}: {
  fields: QuestionField[];
  answers: Answers;
  onChange: (a: Answers) => void;
  disabled: boolean;
}) {
  const visible: Answers = Object.create(null);
  return (
    <div className="work-fields">
      {fields.map((f) => {
        if (
          f.when &&
          (!Object.hasOwn(visible, f.when.field) || String(visible[f.when.field]) !== f.when.equalsValue)
        )
          return null;
        const v = Object.hasOwn(answers, f.name) ? answers[f.name] : undefined;
        if (v !== undefined) visible[f.name] = v;
        const change = (value: Answers[string] | undefined) => {
          const a: Answers = Object.assign(Object.create(null), answers);
          if (value === undefined) delete a[f.name];
          else a[f.name] = value;
          onChange(a);
        };
        return (
          <label key={f.name}>
            <span>
              {f.label}
              {f.required ? ' *' : ''}
            </span>
            {f.type === 'select' || f.type === 'multiSelect' ? (
              <select
                disabled={disabled}
                multiple={f.type === 'multiSelect'}
                value={(v as string | string[]) ?? (f.type === 'multiSelect' ? [] : '')}
                onChange={(e) =>
                  change(
                    f.type === 'multiSelect'
                      ? Array.from(e.target.selectedOptions, (o) => o.value)
                      : e.target.value,
                  )
                }
              >
                {f.type === 'select' && <option value="">Choose…</option>}
                {f.options?.map((o) => <option key={o}>{o}</option>)}
              </select>
            ) : f.type === 'boolean' ? (
              <select
                disabled={disabled}
                value={v === undefined ? '' : String(v)}
                onChange={(e) => change(e.target.value === '' ? undefined : e.target.value === 'true')}
              >
                <option value="">Choose…</option>
                <option value="true">Yes</option>
                <option value="false">No</option>
              </select>
            ) : f.type === 'multiline' ? (
              <textarea
                disabled={disabled}
                value={String(v ?? '')}
                onChange={(e) => change(e.target.value)}
              />
            ) : (
              <input
                disabled={disabled}
                type={f.type === 'number' ? 'number' : 'text'}
                value={String(v ?? '')}
                onChange={(e) =>
                  change(
                    f.type === 'number'
                      ? e.target.value === ''
                        ? undefined
                        : e.target.valueAsNumber
                      : e.target.value,
                  )
                }
              />
            )}
          </label>
        );
      })}
    </div>
  );
}

function Inspector({
  entry,
  block,
  item,
  update,
  onLock,
}: {
  entry: Entry;
  block: ContentBlock;
  item?: ReviewItem;
  update?: (e: Entry) => void;
  onLock: (locked: boolean) => void;
}) {
  const w = entry.workflow!;
  const target = item ? `${block.id}/${item.id}` : block.id!;
  const d = Object.hasOwn(w.decisions, target) ? w.decisions[target] : undefined;
  const status = d?.status ?? 'pending';
  const receipt = w.responses.find((r) => r.id === d?.lastResponse);
  const storage = `actionview.unsent.${entry.id}.${entry.receivedAt}.${target}`;
  const [pending, setPending] = useState<Pending | null>(() => {
    const local = update ? readPending(storage) : null;
    // A pagehide save may have committed after the previous page disappeared.
    if (
      local &&
      local.sequence < w.sequence &&
      (local.draft === undefined || local.draft === d?.draft) &&
      (local.answers === undefined || JSON.stringify(local.answers) === JSON.stringify(d?.answers))
    ) {
      try {
        localStorage.removeItem(storage);
      } catch {
        /* server copy is already durable */
      }
      return null;
    }
    return local;
  });
  const [busy, setBusy] = useState(false);
  const sending = useRef(false);
  const [error, setError] = useState('');
  const [note, setNote] = useState('');
  const [asking, setAsking] = useState(false);
  const conflict =
    !!pending && (pending.revision !== (entry.revision ?? 1) || pending.sequence !== w.sequence);
  const frozen =
    !update ||
    ['waiting', 'unknown', 'completed'].includes(status) ||
    (status === 'failed' && !receipt?.retrySafe);
  const blockStale = useEvidenceExpiry(block.evidence),
    itemStale = useEvidenceExpiry(item?.evidence);
  const stale = !!(
    (blockStale && block.evidence?.requireFresh) ||
    (itemStale && item?.evidence?.requireFresh)
  );
  const answers = pending?.answers ?? d?.answers ?? {};
  const text = pending?.draft ?? d?.draft ?? item?.body ?? '';
  const remember = useCallback(
    (p: Pending | null) => {
      setPending(p);
      try {
        if (p) localStorage.setItem(storage, JSON.stringify(p));
        else localStorage.removeItem(storage);
      } catch {
        /* server save remains available */
      }
    },
    [storage],
  );
  const edit = (change: Partial<Pending>) => {
    setError('');
    remember({ ...stamp(entry), ...pending, ...change });
  };
  const send = useCallback(
    async (op: string) => {
      if (!update || sending.current || conflict) return;
      sending.current = true;
      setBusy(true);
      setError('');
      try {
        const updated = await api.workflowInput(entry.id, {
          ...stamp(entry),
          ...pending,
          op,
          blockId: block.id!,
          itemId: item?.id,
          note: op === 'clarify' ? note : undefined,
        });
        remember(null);
        update(updated);
        if (op === 'clarify') {
          setAsking(false);
          setNote('');
        }
      } catch (err) {
        setError(String(err));
        if (String(err).includes('HTTP 409')) {
          try {
            update(await api.getEntry(entry.id));
          } catch {
            /* keep local draft */
          }
        }
      } finally {
        sending.current = false;
        setBusy(false);
      }
    },
    [entry, block.id, item?.id, update, conflict, note, pending, remember],
  );
  useEffect(() => {
    onLock(!!pending || busy);
    return () => onLock(false);
  }, [pending, busy, onLock]);
  useEffect(() => {
    if (!pending || frozen || busy || conflict || error) return;
    const timer = window.setTimeout(() => void send('save'), 500);
    const leaving = () => {
      if (!sending.current)
        void api
          .workflowInput(entry.id, { ...pending, op: 'save', blockId: block.id!, itemId: item?.id }, true)
          .catch(() => {});
    };
    window.addEventListener('pagehide', leaving);
    return () => {
      clearTimeout(timer);
      window.removeEventListener('pagehide', leaving);
    };
  }, [pending, frozen, busy, conflict, error, send, entry.id, block.id, item?.id]);
  const disabled = frozen || busy;
  return (
    <div className="work-inspector">
      <div className="work-heading">
        <h4>{item?.title ?? block.label ?? 'Question'}</h4>
        <span className="work-status">{label(status)}</span>
        <CopyButton value={entryLink(entry, block, undefined, item?.id)} title="Copy link to this item" />
      </div>
      {item?.detail && <p className="work-prose">{item.detail}</p>}
      {item?.evidence && <Evidence stamp={item.evidence} />}
      {item?.diff && (
        <details>
          <summary>Evidence diff</summary>
          <DiffBlock block={{ type: 'diff', body: item.diff }} />
        </details>
      )}
      {d?.previousSource !== undefined && (
        <details className="work-warning" open>
          <summary>Source changed · review before submitting</summary>
          <DiffBlock
            block={{
              type: 'diff',
              body: createTwoFilesPatch(
                'previous',
                'current',
                d.previousSource,
                d.changedSource ?? item?.body ?? String(block.body ?? ''),
              ),
            }}
          />
        </details>
      )}
      {item ? (
        <label className="work-input">
          Your draft
          <textarea value={text} disabled={disabled} onChange={(e) => edit({ draft: e.target.value })} />
        </label>
      ) : (
        <>
          <p className="work-prose">{String(block.body ?? '')}</p>
          <AnswerFields
            fields={block.fields ?? []}
            answers={answers}
            disabled={disabled}
            onChange={(answers) => edit({ answers })}
          />
        </>
      )}
      <p className="work-effect">{item?.effect ?? block.effect ?? 'Send your decision to the producer.'}</p>
      {conflict && (
        <div className="work-warning" role="alert">
          The workflow changed while you were editing. Your unsent input is preserved here.
          {!frozen && (
            <button
              onClick={() => {
                setError('');
                remember({ ...pending, ...stamp(entry) });
              }}
            >
              Keep my draft on this version
            </button>
          )}
          <button
            onClick={() => {
              setError('');
              remember(null);
            }}
          >
            Use saved version
          </button>
        </div>
      )}
      {error && (
        <p role="alert" className="work-warning">
          {error}
        </p>
      )}
      {!frozen && (
        <div className="work-controls">
          <button
            className="action-btn action-primary"
            disabled={busy || conflict || stale}
            onClick={() => send(item ? 'ready' : 'answer')}
          >
            {item ? 'Mark ready' : (block.submitLabel ?? 'Send answer')}
          </button>
          <button className="action-btn" disabled={busy || conflict} onClick={() => send('skip')}>
            Skip
          </button>
          <button className="action-btn" disabled={busy || conflict} onClick={() => setAsking(!asking)}>
            Ask for clarification
          </button>
          {pending && !conflict && (
            <button className="action-btn" disabled={busy} onClick={() => send('save')}>
              Save draft
            </button>
          )}
          <small role="status">{busy ? 'Saving…' : pending ? 'Unsaved draft' : d ? 'Saved' : ''}</small>
        </div>
      )}
      {asking && !frozen && (
        <form
          className="work-question-note"
          onSubmit={(e) => {
            e.preventDefault();
            void send('clarify');
          }}
        >
          <label>
            What should the producer clarify?
            <textarea value={note} onChange={(e) => setNote(e.target.value)} />
          </label>
          <button className="action-btn" disabled={busy || conflict || !note.trim()}>
            Send question
          </button>
        </form>
      )}
      {!!d?.discussion.length && (
        <ol className="work-notes">
          {d.discussion.map((n) => (
            <li key={`${n.responseId}-${n.author}`}>
              <strong>{n.author}</strong> · {n.text}
            </li>
          ))}
        </ol>
      )}
      {receipt && (
        <div className="work-receipt">
          <strong>Receipt: {label(receipt.status)}</strong> · {receipt.message ?? receipt.kind}
          {receipt.externalRef && <code>{receipt.externalRef}</code>}
          {receipt.status === 'unknown' && <p>Reconcile with the destination before retrying.</p>}
          {receipt.status === 'failed' && (
            <p>
              {receipt.retrySafe
                ? 'Producer confirmed this item can be retried.'
                : 'Retry is blocked until the producer reconciles the outcome.'}
            </p>
          )}
          {update && receipt.status === 'queued' && (
            <button className="action-btn" disabled={busy} onClick={() => send('withdraw')}>
              Withdraw before pickup
            </button>
          )}
        </div>
      )}
    </div>
  );
}

export function WorkflowBlock({ block, path }: { block: ContentBlock; path: number[] }) {
  const ctx = useContext(ReviewContext);
  if (!ctx?.entry.workflow) return <p>{block.label ?? block.type} · interactive preview</p>;
  return (
    <Workbench
      block={block}
      entry={ctx.entry}
      update={ctx.update}
      linkedItem={ctx.targetPath?.join('.') === path.join('.') ? ctx.targetItem : null}
    />
  );
}
function Workbench({
  block,
  entry,
  update,
  linkedItem,
}: {
  block: ContentBlock;
  entry: Entry;
  update?: (e: Entry) => void;
  linkedItem?: string | null;
}) {
  const w = entry.workflow!,
    items = block.items ?? [];
  const focus = w.focus?.startsWith(`${block.id}/`) ? w.focus.split('/')[1] : null;
  const [pick, setPick] = useState(linkedItem ?? focus ?? items[0]?.id);
  const [inspecting, inspect] = useState(!!linkedItem);
  const [locked, lock] = useState(false);
  const [preview, setPreview] = useState<{
    input: WorkInput;
    items: { id: string; title: string; body: string; effect: string }[];
  } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const item = items.find((i) => i.id === pick) ?? items[0];
  const decision = (i: ReviewItem) => w.decisions[`${block.id}/${i.id}`];
  const staleBlock = useEvidenceExpiry(block.evidence) && block.evidence?.requireFresh;
  const ready = items.filter(
    (i) =>
      decision(i)?.status === 'ready' &&
      !staleBlock &&
      !(i.evidence?.requireFresh && staleEvidence(i.evidence)),
  );
  const select = (i: ReviewItem) => {
    if (locked || busy) return;
    setPick(i.id);
    inspect(true);
    history.replaceState(null, '', entryLink(entry, block, undefined, i.id));
  };
  const unresolved = () => {
    const index = items.indexOf(item);
    const next = [...items.slice(index + 1), ...items.slice(0, index + 1)].find((i) =>
      ['pending', 'needsReview', 'failed', 'unknown'].includes(decision(i)?.status ?? 'pending'),
    );
    if (next) select(next);
  };
  if (block.type === 'question')
    return (
      <section className="work-section">
        <Inspector {...{ block, entry, update }} onLock={lock} />
      </section>
    );
  const submitLabel = (block.submitLabel ?? 'Submit {count} items').replaceAll(
    '{count}',
    String(ready.length),
  );
  return (
    <section
      className={`work-section ${inspecting ? 'work-inspecting' : ''}`}
      aria-label={block.label ?? 'Review list'}
    >
      <header className="work-heading">
        <h3>{block.label ?? 'Review items'}</h3>
        <span>
          {items.length} items · {ready.length} ready
        </span>
        <button className="action-btn" disabled={locked || busy || !items.length} onClick={unresolved}>
          Next unresolved
        </button>
      </header>
      {linkedItem && !items.some((i) => i.id === linkedItem) && (
        <p className="work-warning">The linked item is no longer in this list.</p>
      )}
      <div className="work-panes">
        <div
          className="work-rows"
          aria-label="Review items"
          onKeyDown={(e) => {
            if (!['ArrowDown', 'ArrowUp', 'j', 'k', 'n'].includes(e.key)) return;
            e.stopPropagation();
            e.preventDefault();
            if (e.key === 'n') unresolved();
            else {
              const n = items.indexOf(item) + (['ArrowDown', 'j'].includes(e.key) ? 1 : -1);
              if (items[n]) {
                select(items[n]);
                (e.currentTarget.children[n] as HTMLElement)?.focus();
              }
            }
          }}
        >
          {items.map((i) => (
            <button
              type="button"
              key={i.id}
              disabled={locked || busy}
              aria-current={i.id === item?.id ? 'true' : undefined}
              onClick={() => select(i)}
            >
              <span>{i.title}</span>
              <small>
                {i.evidence?.requireFresh && staleEvidence(i.evidence)
                  ? 'Refresh required'
                  : label(decision(i)?.status)}
              </small>
            </button>
          ))}
        </div>
        <div className="work-detail">
          {item ? (
            <>
              <button className="work-back action-btn" disabled={locked} onClick={() => inspect(false)}>
                Back to items
              </button>
              <Inspector key={item.id} {...{ entry, block, item, update }} onLock={lock} />
            </>
          ) : (
            <p>No items in this review.</p>
          )}
        </div>
      </div>
      {update && (
        <footer>
          <span>{block.effect ?? 'Only ready items will be handed to the producer.'}</span>
          <button
            className="action-btn action-primary"
            disabled={locked || busy || !ready.length}
            onClick={() => {
              setError('');
              setPreview({
                input: { ...stamp(entry), op: 'submit', blockId: block.id!, itemIds: ready.map((i) => i.id) },
                items: ready.map((i) => ({
                  id: i.id,
                  title: i.title,
                  body: decision(i)?.draft ?? i.body,
                  effect: i.effect ?? block.effect ?? 'Send to producer',
                })),
              });
            }}
          >
            {submitLabel}
          </button>
        </footer>
      )}
      {preview && (
        <div className="work-preview">
          <h4>Confirm the handoff</h4>
          <p>Only checked items will be sent. Completion is reported by the producer.</p>
          {preview.items.map((i) => (
            <label key={i.id}>
              <input
                type="checkbox"
                checked={preview.input.itemIds!.includes(i.id)}
                disabled={busy}
                onChange={(e) =>
                  setPreview({
                    ...preview,
                    input: {
                      ...preview.input,
                      itemIds: e.target.checked
                        ? [...preview.input.itemIds!, i.id]
                        : preview.input.itemIds!.filter((x) => x !== i.id),
                    },
                  })
                }
              />
              <strong>{i.title}</strong>
              <span>{i.body}</span>
              <small>{i.effect}</small>
            </label>
          ))}
          <button
            className="action-btn action-primary"
            disabled={busy || !preview.input.itemIds!.length}
            onClick={async () => {
              if (!update) return;
              setBusy(true);
              try {
                const next = await api.workflowInput(entry.id, preview.input);
                update(next);
                setPreview(null);
                setError('');
              } catch (e) {
                setError(String(e));
                setPreview(null);
              } finally {
                setBusy(false);
              }
            }}
          >
            Send {preview.input.itemIds!.length} to producer
          </button>
          <button className="action-btn" disabled={busy} onClick={() => setPreview(null)}>
            Cancel
          </button>
        </div>
      )}
      {error && (
        <p role="alert" className="work-warning">
          {error}
        </p>
      )}
    </section>
  );
}
