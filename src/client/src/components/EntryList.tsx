import { formatDistanceToNow } from '../utils/time';
import type { Entry, Severity } from '../types';
import {
  GitPullRequest, AlertTriangle, Rocket, Zap, Bell,
  CircleDot, Circle, Pin, ChevronDown, ChevronRight, Archive,
} from 'lucide-react';
import { useState } from 'react';

interface Props {
  entries: Entry[];
  selectedId?: string;
  onSelect: (entry: Entry) => void;
  onDismiss: (id: string) => void;
  // Batch selection
  selectionMode: boolean;
  selectedIds: Set<string>;
  onToggleSelect: (id: string) => void;
  onToggleGroup: (ids: string[]) => void;
  onSourceClick: (source: string) => void;
  filtered: boolean;
  // Clicking a tag chip scopes the feed to that tag.
  onTagClick?: (tag: string) => void;
}

const MAX_VISIBLE_TAGS = 4;

const severityColors: Record<Severity, string> = {
  critical: '#ef4444',
  high: '#f97316',
  medium: '#eab308',
  low: '#22c55e',
};

const iconMap: Record<string, React.ComponentType<{ size?: number }>> = {
  'git-pull-request': GitPullRequest,
  'alert-triangle': AlertTriangle,
  'rocket': Rocket,
  'zap': Zap,
  'bell': Bell,
};

interface GroupedEntries {
  groupId: string | null;
  groupLabel: string | null;
  entries: Entry[];
}

function groupEntries(entries: Entry[]): GroupedEntries[] {
  const groups: GroupedEntries[] = [];
  const groupMap = new Map<string, GroupedEntries>();

  for (const entry of entries) {
    if (entry.groupId) {
      let group = groupMap.get(entry.groupId);
      if (!group) {
        group = { groupId: entry.groupId, groupLabel: entry.groupLabel ?? entry.groupId, entries: [] };
        groupMap.set(entry.groupId, group);
        groups.push(group);
      }
      group.entries.push(entry);
    } else {
      // Ungrouped entries go into individual "groups"
      groups.push({ groupId: null, groupLabel: null, entries: [entry] });
    }
  }

  return groups;
}

export function EntryList({
  entries, selectedId, onSelect, onDismiss, selectionMode, selectedIds, onToggleSelect, onToggleGroup, onTagClick, onSourceClick, filtered,
}: Props) {
  const [collapsedGroups, setCollapsedGroups] = useState<Set<string>>(new Set());

  if (entries.length === 0) {
    return (
      <div className="entry-list-empty">
        <Bell size={32} />
        <p>{filtered ? 'No matching entries' : 'No active entries'}</p>
        <p className="subtle">{filtered ? 'Change or clear the filters to see more entries.' : 'Entries appear here when a producer publishes them.'}</p>
      </div>
    );
  }

  const groups = groupEntries(entries);
  const hasGroups = groups.some((g) => g.groupId !== null);

  const toggleGroup = (groupId: string) => {
    setCollapsedGroups((prev) => {
      const next = new Set(prev);
      if (next.has(groupId)) next.delete(groupId);
      else next.add(groupId);
      return next;
    });
  };

  const renderEntry = (entry: Entry) => {
    const Icon = entry.icon ? iconMap[entry.icon] : CircleDot;
    const isSelected = entry.id === selectedId;
    const isViewed = entry.status === 'viewed';
    const isChecked = selectedIds.has(entry.id);

    return (
      <div
        key={entry.id}
        className={`entry-list-item ${isSelected ? 'selected' : ''} ${isChecked ? 'checked' : ''}`}
        data-severity={entry.severity}
        onClick={() => {
          if (selectionMode) {
            onToggleSelect(entry.id);
          } else {
            onSelect(entry);
          }
        }}
      >
        {selectionMode && (
          <div className="entry-checkbox" onClick={e => e.stopPropagation()}>
            <input
              type="checkbox"
              checked={isChecked}
              onChange={() => onToggleSelect(entry.id)}
              aria-label={`Select ${entry.title}`}
            />
          </div>
        )}
        <div className="entry-list-item-indicator">
          {isViewed ? (
            <Circle size={8} />
          ) : (
            <CircleDot size={8} style={{ color: severityColors[entry.severity] }} />
          )}
        </div>
        <div className="entry-list-item-content">
          <div className="entry-list-item-header">
            {entry.pinned && <Pin size={12} className="pin-icon" />}
            {Icon && <Icon size={14} />}
            {selectionMode ? <span className="entry-list-item-title" dir="auto">{entry.title}</span> :
              <button type="button" className="entry-list-item-title entry-open" dir="auto" title={entry.title}
                onClick={e => { e.stopPropagation(); onSelect(entry); }}>{entry.title}</button>}
          </div>
          {entry.subtitle && (
            <div className="entry-list-item-subtitle">{entry.subtitle}</div>
          )}
          {entry.workflow?.summary && <div className="work-list-reason">{entry.workflow.summary.reason}</div>}
          <div className="entry-list-item-meta">
            <button type="button" className="entry-source" title={`Filter by producer: ${entry.source}`}
              onClick={e => { e.stopPropagation(); onSourceClick(entry.source); }}>{entry.source}</button>
            <span className="entry-time">{formatDistanceToNow(entry.createdAt)}</span>
            {(entry.revision ?? 1) > 1 && <span className="entry-version-tag" title="Updated in place — open Changes to compare versions">v{entry.revision}</span>}
            <span
              className="severity-dot"
              style={{ backgroundColor: severityColors[entry.severity] }}
              title={entry.severity}
            />
            {entry.priority > 0 && (
              <span className="entry-priority" title={`Priority: ${entry.priority}`}>
                P{entry.priority}
              </span>
            )}
          </div>
          {entry.tags.length > 0 && (
            <div className="entry-list-item-tags">
              {entry.tags.slice(0, MAX_VISIBLE_TAGS).map((tag) => (
                <span
                  key={tag}
                  className={`entry-tag ${onTagClick ? 'clickable' : ''}`}
                  title={onTagClick ? `Filter by "${tag}"` : tag}
                  onClick={onTagClick ? (e) => { e.stopPropagation(); onTagClick(tag); } : undefined}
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
        {!selectionMode && (
          <button
            type="button"
            className="entry-list-item-dismiss"
            title="Archive (d)"
            aria-label={`Archive ${entry.title}`}
            onClick={(e) => {
              e.stopPropagation();
              onDismiss(entry.id);
            }}
          >
            <Archive size={14} />
          </button>
        )}
      </div>
    );
  };

  return (
    <div className="entry-list">
      {hasGroups
        ? groups.map((group) => {
            if (group.groupId === null || (group.entries.length === 1 && !group.entries[0].groupLabel)) {
              return group.entries.map(renderEntry);
            }

            const isCollapsed = collapsedGroups.has(group.groupId);
            return (
              <div key={group.groupId} className="entry-group">
                <div className="entry-group-header">
                  {selectionMode && <input type="checkbox" aria-label={`Select group ${group.groupLabel}`} checked={group.entries.every(e => selectedIds.has(e.id))}
                    ref={node => { if (node) node.indeterminate = group.entries.some(e => selectedIds.has(e.id)) && !node.checked; }}
                    onChange={() => onToggleGroup(group.entries.map(e => e.id))} />}
                  <button className="entry-group-toggle" aria-expanded={!isCollapsed} onClick={() => toggleGroup(group.groupId!)}>
                    {isCollapsed ? <ChevronRight size={14} /> : <ChevronDown size={14} />}
                    <span className="entry-group-label">{group.groupLabel}</span>
                    <span className="entry-group-count">{group.entries.length}</span>
                  </button>
                </div>
                {!isCollapsed && group.entries.map(renderEntry)}
              </div>
            );
          })
        : entries.map(renderEntry)}
    </div>
  );
}
