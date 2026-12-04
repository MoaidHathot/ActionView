import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { ArrowLeft, Clock, CheckCircle, XCircle } from 'lucide-react';
import type { Entry, EntryFilters, SavedView, SortOption, TagMatchMode } from '../types';
import { api } from '../api/client';
import { formatDistanceToNow } from '../utils/time';
import { BlockRenderer } from './content-blocks/BlockRenderer';
import { EntryVersions } from './EntryVersions';
import { ReviewContext } from '../context/ReviewContext';
import {entryLink,linkTarget} from '../utils/entryLinks';
import {ResponseLedger} from './ResponseLedger';
import { FilterBar } from './FilterBar';
import { ViewBar } from './ViewBar';
import { useViewBinding, type NewView } from '../hooks/useViews';

interface Props {
  views: SavedView[];
  createView: (partial: NewView) => Promise<SavedView | undefined>;
  deleteView: (id: string) => Promise<void>;
  defaultTagMode: TagMatchMode;
  replaceViews: (views: SavedView[]) => Promise<SavedView[] | undefined>;
}

const MAX_VISIBLE_TAGS = 4;
const PAGE_SIZE = 50;

export function HistoryView({ views, createView, deleteView, defaultTagMode, replaceViews }: Props) {
  const [entries, setEntries] = useState<Entry[]>([]);
  const [selectedEntry, setSelectedEntry] = useState<Entry | null>(null);
  const [linkError,setLinkError]=useState('');
  useEffect(()=>{
    const q=new URLSearchParams(location.search); const id=q.get('entry');let active=true;
    if(id&&q.get('archived')==='1')api.getHistoryEntry(id,q.get('instance')).then(e=>{
      if(!active)return;if(q.has('instance')&&q.get('instance')!==e.receivedAt)throw new Error('Different instance');setSelectedEntry(e);
    }).catch(()=>{if(active)setLinkError('The linked archive entry is no longer available.');});
    return ()=>{active=false;};
  },[]);
  useEffect(()=>{
    if(!selectedEntry)return;
    const path=linkTarget(selectedEntry).path;
    if(path) document.getElementById(`block-${path.join('.')}`)?.scrollIntoView({block:'center'});
  },[selectedEntry]);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [hasMore, setHasMore] = useState(false);
  const [filters, setFilters] = useState<EntryFilters>({});
  const [sort, setSort] = useState<SortOption>({ field: 'default', direction: 'desc' });
  const activeRequest = useRef<AbortController | null>(null);

  const binding = useViewBinding(filters, setFilters, views, createView, deleteView);

  const uniqueTypes = useMemo(
    () => [...new Set(entries.map((e) => e.type))].sort(),
    [entries],
  );
  const uniqueSources = useMemo(
    () => [...new Set(entries.map((e) => e.source))].sort(),
    [entries],
  );

  const loadPage = useCallback(async (offset: number, append: boolean) => {
    activeRequest.current?.abort();
    const request = new AbortController();
    activeRequest.current = request;
    if (append) setLoadingMore(true);
    else setLoading(true);
    try {
      const data = await api.getHistory(filters, PAGE_SIZE, offset, sort, request.signal);
      if (request.signal.aborted) return;
      setEntries((prev) => (append ? [...prev, ...data] : data));
      setHasMore(data.length === PAGE_SIZE);
    } catch (err) {
      if (!request.signal.aborted) console.error('Failed to load history:', err);
    } finally {
      if (!request.signal.aborted) { setLoading(false); setLoadingMore(false); }
    }
  }, [filters, sort]);

  // Reload the first page whenever filters or sort change.
  useEffect(() => {
    const timer = window.setTimeout(() => loadPage(0, false), filters.search || filters.titleContains || filters.tags ? 180 : 0);
    return () => { window.clearTimeout(timer); activeRequest.current?.abort(); };
  }, [loadPage, filters]);

  return (
    <div className={`history-view ${selectedEntry ? 'has-detail' : ''}`}>
      <div className="entry-list">
        <ViewBar
          views={views}
          activeId={binding.currentViewId}
          currentFilters={filters}
          onApplyAll={binding.onApplyAll}
          onApplyView={binding.onApplyView}
          onCreate={binding.onCreate}
          onDelete={binding.onDelete}
          onSaveViews={replaceViews}
        />
        <FilterBar
          filters={filters}
          onChange={setFilters}
          types={uniqueTypes}
          sources={uniqueSources}
          defaultTagMode={defaultTagMode}
          sort={sort}
          onSortChange={setSort}
        />
        {loading ? (
          <div className="loading">Loading history...</div>
        ) : entries.length === 0 ? (
          <div className="entry-list-empty">
            <Clock size={32} />
            <p>No history yet</p>
          </div>
        ) : (
          <>
            {entries.map((entry) => (
              <div
                key={entry.id}
                className={`entry-list-item history-item ${selectedEntry?.id === entry.id ? 'selected' : ''}`}
                onClick={() => {history.replaceState(null,'',entryLink(entry));setSelectedEntry(entry);setLinkError('');}}
              >
                <div className="entry-list-item-indicator">
                  {entry.outcome?.success ? (
                    <CheckCircle size={14} className="outcome-success" />
                  ) : (
                    <XCircle size={14} className="outcome-failed" />
                  )}
                </div>
                <div className="entry-list-item-content">
                  <div className="entry-list-item-title">{entry.title}</div>
                  <div className="entry-list-item-meta">
                    <span className="outcome-action">{entry.outcome?.action}</span>
                    <span className="entry-time">
                      {entry.outcome?.timestamp
                        ? formatDistanceToNow(entry.outcome.timestamp)
                        : formatDistanceToNow(entry.createdAt)}
                    </span>
                  </div>
                  {entry.tags.length > 0 && (
                    <div className="entry-list-item-tags">
                      {entry.tags.slice(0, MAX_VISIBLE_TAGS).map((tag) => (
                        <span
                          key={tag}
                          className="entry-tag clickable"
                          title={`Filter by "${tag}"`}
                          onClick={(e) => { e.stopPropagation(); binding.onTagClick(tag); }}
                        >
                          {tag}
                        </span>
                      ))}
                      {entry.tags.length > MAX_VISIBLE_TAGS && (
                        <span className="entry-tag-more" title={entry.tags.slice(MAX_VISIBLE_TAGS).join(', ')}>
                          +{entry.tags.length - MAX_VISIBLE_TAGS}
                        </span>
                      )}
                    </div>
                  )}
                </div>
              </div>
            ))}
            {hasMore && (
              <button
                type="button"
                className="history-load-more"
                onClick={() => loadPage(entries.length, true)}
                disabled={loadingMore}
              >
                {loadingMore ? 'Loading\u2026' : 'Load more'}
              </button>
            )}
          </>
        )}
      </div>

      {linkError && <p role="alert">{linkError}</p>}
      {selectedEntry && (
        <div className="entry-detail history-detail" key={`${selectedEntry.id}:${selectedEntry.receivedAt??''}`}>
          <div className="entry-detail-header">
            <button className="back-to-list" onClick={() => {history.replaceState(null,'',location.pathname+'?archived=1');setSelectedEntry(null);}}><ArrowLeft size={14} /> Back to history</button>
            <h2>{selectedEntry.title}</h2>
            {selectedEntry.subtitle && (
              <p className="entry-detail-subtitle">{selectedEntry.subtitle}</p>
            )}
            {selectedEntry.outcome && (
              <div className={`outcome-banner ${selectedEntry.outcome.success ? 'success' : 'failed'}`}>
                <span className="outcome-label">
                  {selectedEntry.outcome.success ? <CheckCircle size={16} /> : <XCircle size={16} />}
                  {selectedEntry.outcome.action}
                </span>
                <span className="outcome-time">
                  {new Date(selectedEntry.outcome.timestamp).toLocaleString()}
                </span>
                {selectedEntry.outcome.resultMessage && (
                  <span className="outcome-message">{selectedEntry.outcome.resultMessage}</span>
                )}
              </div>
            )}
          </div>
          <EntryVersions entry={selectedEntry} />
          {selectedEntry.workflow && <ResponseLedger state={selectedEntry.workflow}/>}
          <ReviewContext.Provider value={{entry:selectedEntry,targetPath:linkTarget(selectedEntry).path,targetItem:linkTarget(selectedEntry).item}}>
            <div className="entry-detail-content">
              {selectedEntry.content.map((block, i) => (
                <div id={`block-${i}`} data-block-type={block.type} key={block.id??i}><BlockRenderer block={block} entryId={selectedEntry.id} path={[i]} /></div>
              ))}
            </div>
          </ReviewContext.Provider>
        </div>
      )}
    </div>
  );
}
