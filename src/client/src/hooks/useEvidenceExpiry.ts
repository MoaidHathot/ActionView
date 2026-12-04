import { useEffect, useState } from 'react';
import type { EvidenceStamp } from '../types';
import { staleEvidence } from '../utils/evidence';

export function useEvidenceExpiry(stamp?: EvidenceStamp) {
  const [tick, refresh] = useState(0);
  const observed = stamp?.observedAt,
    windowSeconds = stamp?.freshForSeconds;
  useEffect(() => {
    if (!observed || !windowSeconds) return;
    const remaining = Date.parse(observed) + windowSeconds * 1000 - Date.now();
    if (remaining < 0) return;
    const t = window.setTimeout(() => refresh((n) => n + 1), Math.min(2147483000, remaining + 5));
    return () => clearTimeout(t);
  }, [observed, windowSeconds, tick]);
  return staleEvidence(stamp);
}
