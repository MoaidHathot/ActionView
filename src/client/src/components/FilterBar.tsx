import { useId, useState } from 'react';
import { Search, X, Filter } from 'lucide-react';
import type { EntryFilters, SortOption, TagMatchMode } from '../types';
import { SortControl } from './SortControl';

interface Props {
  filters: EntryFilters;
  onChange: (filters: EntryFilters) => void;
  types: string[];
  sources: string[];
  defaultTagMode?: TagMatchMode;
  sort?: SortOption;
  onSortChange?: (sort: SortOption) => void;
}

export function FilterBar({
  filters, onChange, types, sources, defaultTagMode = 'any', sort, onSortChange,
}: Props) {
  const [expanded, setExpanded] = useState(false);
  const id = useId();
  const hasFilters = !!(filters.type || filters.severity || filters.source || filters.tags || filters.search || filters.titleContains || filters.lane);

  const update = (partial: Partial<EntryFilters>) => {
    onChange({ ...filters, ...partial });
  };

  // Effective tag-match mode shown on the toggle: explicit override, else the
  // server's configured default.
  const effectiveTagMode: TagMatchMode = filters.tagMode ?? defaultTagMode;

  return (
    <div className="filter-bar">
      <div className="filter-bar-main">
        <div className="filter-search">
          <Search size={14} />
          <input
            type="text"
            placeholder="Search entries..."
            aria-label="Search entries"
            value={filters.search ?? ''}
            onChange={(e) => update({ search: e.target.value || undefined })}
            className="filter-search-input"
          />
          {filters.search && (
            <button className="filter-clear-btn" aria-label="Clear search" onClick={() => update({ search: undefined })}>
              <X size={12} />
            </button>
          )}
        </div>
        <button
          className={`filter-toggle-btn ${expanded ? 'active' : ''}`}
          onClick={() => setExpanded(!expanded)}
          title="Filter by type, producer, title, tags or severity" aria-label="Filters" aria-expanded={expanded}
        >
          <Filter size={14} /> Filters
          {hasFilters && <span className="filter-indicator" />}
        </button>
        {hasFilters && (
          <button className="filter-clear-all" onClick={() => onChange({})}>
            Clear
          </button>
        )}
        {sort && onSortChange && (
          <SortControl sort={sort} onChange={onSortChange} />
        )}
      </div>

      {expanded && (
        <div className="filter-bar-expanded">
          <div className="filter-group">
            <label htmlFor={`${id}-type`} className="filter-label">Type</label>
            <select
              id={`${id}-type`}
              className="filter-select"
              value={filters.type ?? ''}
              onChange={(e) => update({ type: e.target.value || undefined })}
            >
              <option value="">All</option>
              {types.map((t) => (
                <option key={t} value={t}>{t}</option>
              ))}
            </select>
          </div>
          <div className="filter-group">
            <label htmlFor={`${id}-severity`} className="filter-label">Severity</label>
            <select
              id={`${id}-severity`}
              className="filter-select"
              value={filters.severity ?? ''}
              onChange={(e) => update({ severity: e.target.value || undefined })}
            >
              <option value="">All</option>
              <option value="critical">Critical</option>
              <option value="high">High</option>
              <option value="medium">Medium</option>
              <option value="low">Low</option>
            </select>
          </div>
          <div className="filter-group">
            <label htmlFor={`${id}-source`} className="filter-label">Producer (source)</label>
            <select
              id={`${id}-source`}
              className="filter-select"
              value={filters.source ?? ''}
              onChange={(e) => update({ source: e.target.value || undefined })}
            >
              <option value="">All</option>
              {sources.map((s) => (
                <option key={s} value={s}>{s}</option>
              ))}
            </select>
          </div>
          <label className="filter-group"><span className="filter-label">Title contains</span>
            <input className="filter-input" placeholder="e.g. Daily digest" value={filters.titleContains ?? ''}
              onChange={e => update({ titleContains: e.target.value || undefined })} />
          </label>
          <div className="filter-group">
            <div className="filter-label">
              Tags
              <span className="tag-mode-toggle" role="group" aria-label="Tag match mode">
                <button
                  type="button"
                  className={effectiveTagMode === 'any' ? 'active' : ''}
                  onClick={() => update({ tagMode: 'any' })}
                  title="Match entries with ANY of these tags"
                >
                  Any
                </button>
                <button
                  type="button"
                  className={effectiveTagMode === 'all' ? 'active' : ''}
                  onClick={() => update({ tagMode: 'all' })}
                  title="Match entries with ALL of these tags"
                >
                  All
                </button>
              </span>
            </div>
            <input
              type="text"
              className="filter-input"
              placeholder="tag1,tag2"
              aria-label="Tags"
              value={filters.tags ?? ''}
              onChange={(e) => update({ tags: e.target.value || undefined })}
            />
          </div>
        </div>
      )}
      {!expanded && (filters.type || filters.source || filters.titleContains) && <div className="filter-summary">
        {filters.type && <span>Type: {filters.type}</span>}{filters.source && <span>Producer: {filters.source}</span>}
        {filters.titleContains && <span>Title contains: {filters.titleContains}</span>}
      </div>}
    </div>
  );
}
