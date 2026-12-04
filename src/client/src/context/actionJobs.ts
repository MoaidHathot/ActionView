import { createContext, useContext } from 'react';
import type { ActionJob } from '../types';

interface ActionJobsContextValue {
  jobs: Map<string, ActionJob>;
  /** Insert or replace a job (from the POST response or SignalR started/finished). */
  upsert: (job: ActionJob) => void;
  /** Append a streamed output line to a running job. */
  progress: (jobId: string, line: string) => void;
  /** Request cancellation of a running job. */
  cancel: (jobId: string) => void;
}

export const ActionJobsContext = createContext<ActionJobsContextValue | null>(null);

export function useActionJobs(): ActionJobsContextValue {
  const ctx = useContext(ActionJobsContext);
  if (!ctx) throw new Error('useActionJobs must be used within an ActionJobsProvider');
  return ctx;
}

/** Convenience: read a single job (or undefined) by id. */
export function useActionJob(jobId: string | undefined): ActionJob | undefined {
  const { jobs } = useActionJobs();
  return jobId ? jobs.get(jobId) : undefined;
}
