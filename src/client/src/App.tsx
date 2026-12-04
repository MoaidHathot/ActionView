import { useState, useEffect, useCallback, useMemo, useRef, type SetStateAction } from 'react';
import { Activity, Clock, FileText, Wifi, WifiOff, ListChecks, Sun, Moon, X } from 'lucide-react';
import type { Entry, DashboardStats, EntryFilters, SortOption, ClientConfig, ViewCounts } from './types';
import type { UndoItem } from './utils/undoItem';
import { api, ApiError } from './api/client';
import { useSignalR } from './hooks/useSignalR';
import { useActionJobs } from './context/actionJobs';
import { useKeyboardShortcuts } from './hooks/useKeyboardShortcuts';
import type { KeyboardShortcut } from './hooks/useKeyboardShortcuts';
import { useTheme } from './hooks/useTheme';
import { EntryList } from './components/EntryList';
import { EntryDetail } from './components/EntryDetail';
import {entryLink} from './utils/entryLinks';
import {latestEntry} from './utils/currentEntry';
import { HistoryView } from './components/HistoryView';
import { TemplatesView } from './components/TemplatesView';
import { FilterBar } from './components/FilterBar';
import { ViewBar } from './components/ViewBar';
import { useViews, useViewBinding } from './hooks/useViews';
import { BatchActionBar, type BatchFeedback } from './components/BatchActionBar';
import { ShortcutHelp } from './components/ShortcutHelp';
import { ToastContainer } from './components/ToastContainer';
import { useToasts } from './hooks/useToasts';
import { UndoToastContainer } from './components/UndoToast';
import 'katex/dist/katex.min.css';
import './App.css';

type View = 'active' | 'history' | 'templates';

const DEFAULT_UNDO_WINDOW = 10;

export default function App() {
  const [view, setView] = useState<View>(()=>{
    const q=new URLSearchParams(location.search);
    return q.get('archived')==='1'?'history':q.get('view')==='templates'?'templates':'active';
  });
  const [linkError,setLinkError]=useState('');
  const [entries, setEntries] = useState<Entry[]>([]);
  const [selectedEntry, setSelectedEntry] = useState<Entry | null>(null);
  const [stats, setStats] = useState<DashboardStats | null>(null);
  const [loading, setLoading] = useState(true);
  const [filters, setFilterState] = useState<EntryFilters>({});
  const [sort, setSort] = useState<SortOption>({ field: 'default', direction: 'desc' });
  const [clientConfig, setClientConfig] = useState<ClientConfig | null>(null);
  const [viewCounts, setViewCounts] = useState<ViewCounts | null>(null);
  const { views, createView, deleteView, replaceViews, reloadViews } = useViews();
  const { toasts, addToast, dismissToast } = useToasts();
  const { theme, toggle: toggleTheme } = useTheme();
  const jobs = useActionJobs();

  // Batch selection state
  const [selectionMode, setSelectionMode] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [batchFeedback, setBatchFeedback] = useState<BatchFeedback | null>(null);
  const [loadedScope, setLoadedScope] = useState('');
  const [loadError, setLoadError] = useState(false);
  const [reloadGeneration, setReloadGeneration] = useState(0);
  const activeRequest = useRef<AbortController | null>(null);
  const detailRequest = useRef(0);
  useEffect(()=>{
    const q=new URLSearchParams(location.search); const id=q.get('entry');
    if(!id || q.get('archived')==='1')return;
    const n=++detailRequest.current;let active=true;
    api.getEntry(id,q.get('instance')).then(e=>{if(!active||n!==detailRequest.current)return;
      if(q.has('instance') && q.get('instance')!==e.receivedAt)throw new Error('Different entry instance');
      setSelectedEntry(e);
    }).catch(async()=>{
      try {const archived=await api.getHistoryEntry(id,q.get('instance'));if(!active||n!==detailRequest.current)return;
        if(q.has('instance') && q.get('instance')!==archived.receivedAt)throw new Error('Different instance');
        const url=new URL(location.href);url.searchParams.set('archived','1');history.replaceState(null,'',url);setView('history');
      }catch{if(active&&n===detailRequest.current)setLinkError('The linked entry is no longer available.');}
    });return ()=>{active=false;};
  },[]);
  const scope = JSON.stringify([filters, sort]);
  const ready = loadedScope === scope && !loadError;
  const setFilters = useCallback((next: SetStateAction<EntryFilters>) => {
    activeRequest.current?.abort();
    ++detailRequest.current;
    setSelectedIds(new Set());
    setBatchFeedback(null);
    setLoadError(false);
    setLinkError('');
    setSelectedEntry(null);
    if(new URLSearchParams(location.search).has('entry'))history.replaceState(null,'',location.pathname);
    setFilterState(next);
  }, []);

  // Undo state
  const [undoItems, setUndoItems] = useState<UndoItem[]>([]);

  // Shortcut help
  const [showShortcuts, setShowShortcuts] = useState(false);

  // Facets describe the full queue so the other producers/types stay discoverable after filtering.
  const uniqueTypes = useMemo(
    () => Object.keys(stats?.countByType ?? {}).sort(), [stats],
  );
  const uniqueSources = useMemo(
    () => Object.keys(stats?.countBySource ?? {}).sort(), [stats],
  );

  // Saved-view bar wiring for the active feed.
  const viewBinding = useViewBinding(filters, setFilters, views, createView, deleteView);

  const loadEntries = useCallback(async () => {
    activeRequest.current?.abort();
    const request = new AbortController();
    activeRequest.current = request;
    try {
      const entriesData = await api.getEntries(filters, sort, request.signal);
      if (request.signal.aborted) return;
      setEntries(entriesData);
      setLoadedScope(scope);
      setLoadError(false);
      const ids = new Set(entriesData.map(e => e.id));
      setSelectedIds(prev => new Set([...prev].filter(id => ids.has(id))));
      setSelectedEntry(prev => {
        if(!prev)return null;const fresh=entriesData.find(e=>e.id===prev.id);
        return fresh?latestEntry(prev,fresh):(filters.lane && prev.workflow ? prev : null);
      });
    } catch (err) {
      if (request.signal.aborted) return;
      setLoadError(true);
      console.error('Failed to load entries:', err);
    } finally {
      if (!request.signal.aborted) setLoading(false);
    }
  }, [filters, sort, scope]);

  useEffect(() => {
    const timer = window.setTimeout(loadEntries, filters.search || filters.titleContains || filters.tags ? 180 : 0);
    return () => { window.clearTimeout(timer); activeRequest.current?.abort(); };
  }, [loadEntries, filters, reloadGeneration]);

  useEffect(() => {
    const reloadIfVisible = () => {
      if (document.visibilityState === 'visible') {
        void loadEntries();
      }
    };

    document.addEventListener('visibilitychange', reloadIfVisible);
    window.addEventListener('online', reloadIfVisible);

    return () => {
      document.removeEventListener('visibilitychange', reloadIfVisible);
      window.removeEventListener('online', reloadIfVisible);
    };
  }, [loadEntries]);

  const refreshConfig = useCallback(() => {
    api.getConfig().then(setClientConfig).catch((err) => console.error('Failed to load config:', err));
  }, []);
  useEffect(refreshConfig, [refreshConfig]);

  // Refresh per-view counts whenever the active set changes (load, SignalR add/archive/delete).
  useEffect(() => {
    // Archive/delete broadcasts one event per ID; coalesce count refreshes for a batch.
    let active = true;
    const timer = window.setTimeout(() => Promise.all([api.getStats(), api.getViewCounts()])
      .then(([s, counts]) => { if (active) { setStats(s); setViewCounts(counts); } })
      .catch((err) => console.error('Failed to load counts:', err)), 80);
    return () => { active = false; window.clearTimeout(timer); };
  }, [entries]);

  const removeFromFeed = useCallback((id: string) => {
    setEntries(prev => prev.filter(e => e.id !== id));
    setSelectedIds(prev => { const next = new Set(prev); next.delete(id); return next; });
    setSelectedEntry(prev => prev?.id === id ? null : prev);
  }, []);

  const { isConnected } = useSignalR({
    onEntriesAdded: (newEntries) => {
      loadEntries();
      addToast(newEntries);
    },
    onEntryArchived: entry => removeFromFeed(entry.id),
    onEntryDeleted: removeFromFeed,
    onEntryUpdated: (updatedEntry) => {
      // An edit can move a row in or out of this filter or sort order.
      setSelectedIds(prev => { const next = new Set(prev); next.delete(updatedEntry.id); return next; });
      void loadEntries();
      if (selectedEntry?.id === updatedEntry.id) {
        setSelectedEntry(prev=>prev?.id===updatedEntry.id?latestEntry(prev,updatedEntry):prev);
      }
    },
    onConfigChanged: () => {
      // actionview.json was hot-reloaded server-side. Re-fetch the slices the
      // dashboard mirrors: saved views, the client config (tag-match default),
      // and per-view counts.
      void reloadViews();
      refreshConfig();
      api.getViewCounts().then(setViewCounts).catch(() => {});
    },
    onActionJobStarted: (job) => jobs.upsert(job),
    onActionJobProgress: (jobId, line) => jobs.progress(jobId, line),
    onActionJobFinished: (job) => {
      jobs.upsert(job);
      // Keep the active feed's view counts fresh after keep-in-place actions.
      api.getViewCounts().then(setViewCounts).catch(() => {});
    },
    onReconnected: () => {
      loadEntries();
      refreshConfig(); // The server may have restarted on a different build.
    },
  });

  const handleSelectEntry = useCallback(async (entry: Entry) => {
    const request = ++detailRequest.current;
    try {
      const fullEntry = await api.getEntry(entry.id, entry.receivedAt);
      if (request !== detailRequest.current) return;
      const laneTarget=filters.lane?fullEntry.workflow?.summary.nextByLane?.[filters.lane]:null;
      const dest=new URL(entryLink(fullEntry));if(laneTarget){const [block,item]=laneTarget.split('/');dest.searchParams.set('block',block);if(item)dest.searchParams.set('item',item);}
      history.replaceState(null,'',dest);setLinkError('');
      setSelectedEntry(fullEntry);
      setEntries((prev) => prev.map((e) => (e.id === fullEntry.id ? fullEntry : e)));
      if (entry.status === 'pending') {
        setStats((prev) => prev ? { ...prev, totalPending: Math.max(0, prev.totalPending - 1), totalViewed: prev.totalViewed + 1 } : prev);
      }
    } catch (err) {
      if (request !== detailRequest.current) return;
      setSelectedEntry(null);
      history.replaceState(null, '', location.pathname);
      if (err instanceof ApiError && err.status === 404) {
        setLinkError(`“${entry.title}” is no longer active. Refreshing the list; archived entries can be opened in History.`);
        setReloadGeneration(n => n + 1);
      } else {
        setLinkError(`Could not open “${entry.title}”. Try again or check the server log.`);
      }
      console.error('Failed to load entry:', err);
    }
  }, [filters.lane]);

  const handleDismiss = useCallback((id: string) => {
    // If the dismissed entry was the currently-selected one, auto-advance
    // to the next entry in the list so the user can keep pressing `d`
    // (or clicking Dismiss) to clear through the queue. Prefer the next
    // sibling; fall back to the previous one; null only if the list is
    // empty afterwards.
    let nextCandidate: Entry | null = null;
    if (selectedEntry?.id === id) {
      const idx = entries.findIndex((e) => e.id === id);
      if (idx >= 0) {
        nextCandidate = entries[idx + 1] ?? entries[idx - 1] ?? null;
      }
    }
    setEntries((prev) => prev.filter((e) => e.id !== id));
    if (selectedEntry?.id === id) {
      if (nextCandidate) {
        // Re-uses handleSelectEntry which loads the full entry, marks
        // it viewed, and updates stats — same as a manual click.
        handleSelectEntry(nextCandidate);
      } else {
        setSelectedEntry(null);
      }
    }
  }, [entries, selectedEntry, handleSelectEntry]);

  // Server-driven dismiss: calls the API and then updates local state.
  // Used by the keyboard shortcut and the inline list-row dismiss button,
  // both of which need to hit the server (unlike EntryDetail's own
  // Dismiss button, which already calls the API and then invokes
  // handleDismiss as a local-cleanup callback).
  const handleDismissById = useCallback(async (id: string) => {
    try {
      await api.dismissEntry(id);
      handleDismiss(id);
    } catch (err) {
      console.error('Dismiss failed:', err);
    }
  }, [handleDismiss]);

  const handleDelete = useCallback((id: string) => {
    setEntries((prev) => prev.filter((e) => e.id !== id));
    setSelectedEntry(null);
  }, []);

  const handleEntryUpdated = useCallback((updated: Entry) => {
    setEntries((prev) => prev.map((e) => (e.id === updated.id ? latestEntry(e,updated) : e)));
    setSelectedEntry(prev => prev?.id === updated.id ? latestEntry(prev,updated) : prev);
  }, []);

  // --- Batch selection ---
  const handleToggleSelect = useCallback((id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  const toggleSet = useCallback((ids: string[]) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      const remove = ids.every(id => next.has(id));
      for (const id of ids) { if (remove) next.delete(id); else next.add(id); }
      return next;
    });
  }, []);

  const handleClearSelection = useCallback(() => {
    setSelectedIds(new Set());
    setSelectionMode(false);
  }, []);

  const navigate = useCallback((next:View) => {
    const url=next==='active' && selectedEntry ? entryLink(selectedEntry) : location.pathname + (next==='history'?'?archived=1':next==='templates'?'?view=templates':'');
    history.replaceState(null,'',url);setView(next);setLinkError('');
  },[selectedEntry]);

  const handleBatchComplete = useCallback((feedback: BatchFeedback) => {
    setBatchFeedback(feedback);
    const retryIds = new Set(feedback.failures.filter(f=>f.retrySafe!==false).map(f => f.id));
    // Keep only failures that are still selected in the current filter. Never reselect
    // entries that disappeared, were unchecked, or belonged to a previous filter.
    setSelectedIds(prev => new Set([...prev].filter(id => retryIds.has(id))));
    if (!retryIds.size) setSelectionMode(false);
    setReloadGeneration(n => n + 1); // refresh the current query, even if it changed mid-request
  }, []);

  // The only IDs sent to a destructive operation are selected rows from the loaded query.
  const selectedRows = useMemo(() => ready ? entries.filter(e => selectedIds.has(e.id)) : [], [ready, entries, selectedIds]);
  const commonActions = useMemo(() => {
    if (!selectedRows.length) return [];
    const labelSets = selectedRows.map(e => new Set(e.actions.map(a => a.label)));
    const first = labelSets[0];
    return [...first].filter((label) => labelSets.every((s) => s.has(label)));
  }, [selectedRows]);
  const actionEffects = useMemo(() => Object.fromEntries(commonActions.map(label => [label,
    [...new Set(selectedRows.flatMap(e => e.actions.filter(a => a.label === label).map(a => a.effect).filter(Boolean)))].join('\n')
  ])), [commonActions,selectedRows]);

  // --- Undo ---
  const handleUndoCreated = useCallback((item: UndoItem) => {
    setUndoItems((prev) => [...prev, item]);
  }, []);

  const handleUndoDismiss = useCallback((id: number) => {
    setUndoItems((prev) => prev.filter((i) => i.id !== id));
  }, []);

  const handleUndoComplete = useCallback(() => {
    loadEntries();
  }, [loadEntries]);

  // --- Navigation helpers for keyboard shortcuts ---
  const currentIndex = useMemo(
    () => (selectedEntry ? entries.findIndex((e) => e.id === selectedEntry.id) : -1),
    [entries, selectedEntry],
  );

  const selectByIndex = useCallback(
    (index: number) => {
      if (index >= 0 && index < entries.length) {
        handleSelectEntry(entries[index]);
      }
    },
    [entries, handleSelectEntry],
  );

  // --- Keyboard shortcuts definition ---
  const shortcuts: KeyboardShortcut[] = useMemo(
    () => [
      { key: 'j', label: 'j', description: 'Next entry', handler: () => selectByIndex(currentIndex + 1) },
      { key: 'k', label: 'k', description: 'Previous entry', handler: () => selectByIndex(Math.max(0, currentIndex - 1)) },
      { key: 'x', label: 'x', description: 'Toggle selection on focused entry', handler: () => {
        if (ready && selectedEntry && entries.some(e => e.id === selectedEntry.id)) {
          if (!selectionMode) setSelectionMode(true);
          handleToggleSelect(selectedEntry.id);
        }
      }},
      { key: 'd', label: 'd', description: 'Archive selected entry', handler: () => {
        if (ready && selectedEntry && !selectionMode) handleDismissById(selectedEntry.id);
      }},
      { key: 'e', label: 'e', description: 'Edit selected entry', handler: () => {
        // Editing is handled in EntryDetail — this is a hint
      }},
      { key: 'p', label: 'p', description: 'Toggle pin on selected entry', handler: async () => {
        if (selectedEntry) {
          try {
            const updated = await api.pinEntry(selectedEntry.id);
            handleEntryUpdated(updated);
          } catch (err) { console.error('Pin toggle failed:', err); }
        }
      }},
      { key: '/', label: '/', description: 'Focus search', handler: () => {
        const input = document.querySelector<HTMLInputElement>('.filter-search-input');
        input?.focus();
      }},
      { key: 's', label: 's', description: 'Toggle batch selection mode', handler: () => {
        setSelectionMode((prev) => {
          if (prev) setSelectedIds(new Set());
          return !prev;
        });
      }},
      { key: '1', label: '1', description: 'Switch to Active view', handler: () => navigate('active') },
      { key: '2', label: '2', description: 'Switch to History view', handler: () => navigate('history') },
      { key: '3', label: '3', description: 'Switch to Templates view', handler: () => navigate('templates') },
      {
        key: '?', label: '?', description: 'Show keyboard shortcuts',
        handler: () => setShowShortcuts((prev) => !prev),
      },
      {
        key: 'Escape', label: 'Esc', description: 'Close / deselect',
        global: true,
        handler: () => {
          if (showShortcuts) { setShowShortcuts(false); return; }
          if (selectionMode) { handleClearSelection(); return; }
          if (selectedEntry) { history.replaceState(null,'',location.pathname);setSelectedEntry(null); return; }
        },
      },
    ],
    [
      currentIndex, selectByIndex, selectedEntry, selectionMode, ready, entries,
      handleDismissById, handleEntryUpdated, handleToggleSelect, handleClearSelection,
      showShortcuts,navigate,
    ],
  );

  useKeyboardShortcuts({ shortcuts, enabled: view === 'active' });

  const activeCount = viewCounts?.all ?? ((stats?.totalPending ?? 0) + (stats?.totalViewed ?? 0));

  return (
    <div className="app">
      <header className="app-header">
        <div className="app-title">
          <Activity size={20} />
          <h1>ActionView</h1>
          {clientConfig?.serverVersion && (
            <a className="server-version" href="/api/version" target="_blank" rel="noopener noreferrer"
              title={`Running server: ${clientConfig.serverVersion}. Open full build details in a new tab.`}
              aria-label={`ActionView server version ${clientConfig.serverVersion}, open build details in a new tab`}>
              v{clientConfig.serverVersion}
            </a>
          )}
        </div>
        <div className="app-nav">
          <button
            className={`nav-btn ${view === 'active' ? 'active' : ''}`}
            onClick={() => navigate('active')}
          >
            <Activity size={14} />
            Active
            {activeCount > 0 && <span className="badge-small" title="All active entries">{activeCount}</span>}
          </button>
          <button
            className={`nav-btn ${view === 'history' ? 'active' : ''}`}
            onClick={() => navigate('history')}
          >
            <Clock size={14} />
            History
          </button>
          <button
            className={`nav-btn ${view === 'templates' ? 'active' : ''}`}
            onClick={() => navigate('templates')}
          >
            <FileText size={14} />
            Templates
          </button>
        </div>
        <div className="app-header-right">
          <button
            className="icon-btn"
            onClick={toggleTheme}
            title={theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
            aria-label="Toggle theme"
          >
            {theme === 'dark' ? <Sun size={16} /> : <Moon size={16} />}
          </button>
          <div className="app-status">
            {isConnected ? (
              <span className="status-connected"><Wifi size={14} /> Live</span>
            ) : (
              <span className="status-disconnected"><WifiOff size={14} /> Offline</span>
            )}
          </div>
        </div>
      </header>

      <main className="app-main">
        {view === 'active' ? (
          <div className={`split-panel ${selectedEntry ? 'has-detail' : ''}`}>
            <div className="panel-left">
              <ViewBar
                views={views}
                activeId={viewBinding.currentViewId}
                currentFilters={filters}
                onApplyAll={viewBinding.onApplyAll}
                onApplyView={viewBinding.onApplyView}
                onCreate={viewBinding.onCreate}
                onDelete={viewBinding.onDelete}
                counts={viewCounts}
                onSaveViews={replaceViews}
              />
              <FilterBar
                filters={filters}
                onChange={setFilters}
                types={uniqueTypes}
                sources={uniqueSources}
                defaultTagMode={clientConfig?.tagMatchMode ?? 'any'}
                sort={sort}
                onSortChange={setSort}
              />
              <div className="queue-tools">
                <select className="filter-select" aria-label="Whose turn" value={filters.lane??''} onChange={e=>setFilters(p=>({...p,lane:e.target.value||undefined}))}>
                  <option value="">All work</option><option value="input">Needs my input</option><option value="waiting">Waiting on producer</option>
                  <option value="ready">Ready to submit</option><option value="attention">Needs attention</option><option value="done">Completed work</option>
                </select>
                <span>{ready ? `${entries.length} ${entries.length === 1 ? 'entry' : 'entries'}` : loadError ? 'Unavailable' : 'Filtering…'}</span>
                {selectionMode && ready && entries.length > 0 && <button className="select-all-btn" onClick={() => toggleSet(entries.map(e => e.id))}>
                  {selectedRows.length === entries.length ? 'Deselect all' : entries.length === 1 ? 'Select 1 match' : `Select all ${entries.length} matches`}
                </button>}
                <button className="queue-select" aria-pressed={selectionMode} title="Select entries for batch operations (s)"
                  onClick={() => { if (selectionMode) handleClearSelection(); else { setSelectionMode(true); setBatchFeedback(null); } }}>
                  <ListChecks size={14} /> {selectionMode ? 'Done' : 'Select'}
                </button>
              </div>
              {linkError && <div role="alert" className="batch-message">{linkError}
                <button className="icon-btn" aria-label="Dismiss entry message" onClick={()=>setLinkError('')}><X size={12}/></button></div>}
              {batchFeedback && <div className="batch-message">
                <span role="status">{batchFeedback.message}</span>
                {batchFeedback.batchId && <a href={`/api/batches/${batchFeedback.batchId}`} target="_blank" rel="noreferrer">Per-entry receipt</a>}
                <button className="icon-btn" aria-label="Dismiss batch result" onClick={() => setBatchFeedback(null)}><X size={12} /></button>
                {batchFeedback.failures.length > 0 && <details className="batch-failures">
                  <summary>Why entries failed</summary>
                  <ul>{batchFeedback.failures.map(f => <li key={f.id}><strong>{f.id}</strong>: {f.message}</li>)}</ul>
                </details>}
              </div>}
              {selectionMode && ready && (
                <BatchActionBar
                  ids={selectedRows.map(e => e.id)}
                  commonActions={commonActions}
                  effects={actionEffects}
                  onComplete={handleBatchComplete}
                />
              )}
              {loadError ? <div className="loading" role="alert">Could not load entries. <button onClick={loadEntries}>Retry</button></div> : loading || !ready ? (
                <div className="loading">Loading...</div>
              ) : (
                <EntryList
                  entries={entries}
                  selectedId={selectedEntry?.id}
                  onSelect={handleSelectEntry}
                  onDismiss={handleDismissById}
                  selectionMode={selectionMode}
                  selectedIds={selectedIds}
                  onToggleSelect={handleToggleSelect}
                  onToggleGroup={toggleSet}
                  onSourceClick={source => setFilters(prev => ({ ...prev, source }))}
                  filtered={Object.values(filters).some(Boolean)}
                  onTagClick={viewBinding.onTagClick}
                />
              )}
            </div>
            <div className="panel-right">
              {selectedEntry ? (
                <EntryDetail
                  key={`${selectedEntry.id}:${selectedEntry.receivedAt??''}`}
                  entry={selectedEntry}
                  onBack={() => {history.replaceState(null,'',location.pathname);setSelectedEntry(null);}}
                  onFilter={criteria => { setFilters(prev => ({ ...prev, ...criteria })); setSelectedEntry(null); }}
                  onDismiss={handleDismiss}
                  onDelete={handleDelete}
                  onEntryUpdated={handleEntryUpdated}
                  onUndoCreated={handleUndoCreated}
                  defaultUndoWindow={DEFAULT_UNDO_WINDOW}
                />
              ) : (
                <div className="no-selection">
                  <Activity size={48} strokeWidth={1} />
                  <p>Select an entry to review</p>
                  <p className="subtle">Press <kbd>?</kbd> for keyboard shortcuts</p>
                </div>
              )}
            </div>
          </div>
        ) : view === 'history' ? (
          <HistoryView
            views={views}
            createView={createView}
            deleteView={deleteView}
            defaultTagMode={clientConfig?.tagMatchMode ?? 'any'}
            replaceViews={replaceViews}
          />
        ) : (
          <TemplatesView />
        )}
      </main>
      <ToastContainer toasts={toasts} onDismiss={dismissToast} />
      <UndoToastContainer
        items={undoItems}
        onDismiss={handleUndoDismiss}
        onUndoComplete={handleUndoComplete}
      />
      <ShortcutHelp
        shortcuts={shortcuts}
        visible={showShortcuts}
        onClose={() => setShowShortcuts(false)}
      />
    </div>
  );
}
