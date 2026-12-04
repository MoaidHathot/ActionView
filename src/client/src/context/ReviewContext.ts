import { createContext } from 'react';
import type { Entry } from '../types';
export const ReviewContext = createContext<{
  entry: Entry;
  update?: (e: Entry) => void;
  targetPath?: number[];
  targetItem?: string | null;
} | null>(null);
