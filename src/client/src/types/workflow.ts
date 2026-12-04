export interface EvidenceStamp {
  source: string;
  observedAt: string;
  freshForSeconds?: number;
  requireFresh?: boolean;
  url?: string;
}
export interface QuestionField {
  name: string;
  label: string;
  type?: 'text' | 'multiline' | 'boolean' | 'number' | 'select' | 'multiSelect';
  required?: boolean;
  options?: string[];
  when?: { field: string; equalsValue: string };
}
export interface ReviewItem {
  id: string;
  title: string;
  body: string;
  detail?: string;
  diff?: string;
  evidence?: EvidenceStamp;
  effect?: string;
}
export type Answers = Record<string, string | boolean | number | string[]>;
export interface WorkResponse {
  id: string;
  kind: string;
  target: string;
  status: string;
  revision: number;
  instance: string;
  createdAt: string;
  payload: Record<string, unknown>;
  message?: string;
  externalRef?: string;
  retrySafe: boolean;
}
export interface ReviewDecision {
  status: string;
  draft?: string;
  answers: Answers;
  previousSource?: string;
  changedSource?: string;
  lastResponse?: string;
  discussion: { author: string; text: string; at: string; responseId: string }[];
}
export interface WorkflowState {
  sequence: number;
  decisions: Record<string, ReviewDecision>;
  responses: WorkResponse[];
  focus?: string;
  summary: {
    lane: string;
    reason: string;
    target?: string;
    lanes: string[];
    nextByLane?: Record<string, string>;
  };
}
export interface WorkInput {
  op: string;
  blockId: string;
  itemId?: string;
  itemIds?: string[];
  draft?: string;
  answers?: Answers;
  note?: string;
  revision: number;
  sequence: number;
  instance: string | null;
}
