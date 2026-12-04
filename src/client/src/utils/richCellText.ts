import type { RichCell } from '../types';

/**
 * Extracts plain-text representation of a cell, used by sorting and filtering.
 */
export function richCellText(cell: RichCell): string {
  if (typeof cell === 'string') return cell;
  if (!cell || typeof cell !== 'object') return String(cell ?? '');
  switch (cell.type) {
    case 'text':
    case 'code':
    case 'copy':
    case 'markdown':
      return cell.value ?? '';
    case 'link':
      return cell.label ?? cell.url ?? '';
    case 'status':
    case 'badge':
      return cell.label ?? '';
    case 'image':
      return cell.alt ?? cell.url ?? '';
    default:
      return JSON.stringify(cell);
  }
}
