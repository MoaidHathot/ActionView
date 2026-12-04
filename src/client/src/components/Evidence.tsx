import type { EvidenceStamp } from '../types';

import { useEvidenceExpiry } from '../hooks/useEvidenceExpiry';
export function Evidence({ stamp }: { stamp: EvidenceStamp }) {
  const stale = useEvidenceExpiry(stamp);
  return (
    <div className={`evidence-stamp ${stale ? 'evidence-stale' : ''}`}>
      {stamp.url && /^https?:\/\//i.test(stamp.url) ? (
        <a href={stamp.url} target="_blank" rel="noreferrer">
          {stamp.source}
        </a>
      ) : (
        <strong>{stamp.source}</strong>
      )}
      {' · Observed '}
      <time dateTime={stamp.observedAt}>{new Date(stamp.observedAt).toLocaleString()}</time>
      {stale && (stamp.requireFresh ? ' · Refresh required' : ' · Stale evidence')}
    </div>
  );
}
