import type { EvidenceStamp } from '../types';

export function staleEvidence(stamp?: EvidenceStamp) {
  return (
    !!stamp?.freshForSeconds && Date.now() >= Date.parse(stamp.observedAt) + stamp.freshForSeconds * 1000
  );
}
