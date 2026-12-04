import type { ContentBlock, RichCell } from '../../types';
import { RichCellView } from '../RichCellView';

interface Props {
  block: ContentBlock;
}

/**
 * Responsive grid of label/value pairs. Values may be plain strings or rich-cell
 * objects (link, status, code, copy, badge, markdown, image).
 *
 * Compact fields share a row when space permits. Longer explanations get the
 * width of the block; wrapping never truncates the underlying value.
 */
export function KeyValueBlock({ block }: Props) {
  if (!block.pairs) return null;
  const entries = Object.entries(block.pairs);
  const shortFacts = entries.every(([key, value]) => key.length <= 24 && typeof value === 'string' && value.length <= 12);

  return (
    <div className="block-keyvalue">
      {block.label && <h4 className="block-label">{block.label}</h4>}
      <dl className={`kv-grid${shortFacts ? ' kv-short-facts' : ''}`}>
        {entries.map(([key, value]) => (
          <div key={key} className={`kv-row${typeof value === 'string' && value.length > 100 ? ' kv-wide' : ''}`}>
            <dt className="kv-key">{key}</dt>
            <dd className="kv-value">
              <RichCellView cell={value as RichCell} />
            </dd>
          </div>
        ))}
      </dl>
    </div>
  );
}
