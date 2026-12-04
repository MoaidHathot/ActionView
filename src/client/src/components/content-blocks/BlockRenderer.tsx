import type { ContentBlock, Entry, ActionJob } from '../../types';
import {useContext} from 'react';
import {ReviewContext} from '../../context/ReviewContext';
import {entryLink} from '../../utils/entryLinks';
import {CopyButton} from '../CopyButton';
import type { DerivedMarkers } from '../../utils/markers';
import { MarkdownBlock } from './MarkdownBlock';
import { CodeBlock } from './CodeBlock';
import { JsonBlock } from './JsonBlock';
import { TableBlock } from './TableBlock';
import { KeyValueBlock } from './KeyValueBlock';
import { LinkBlock } from './LinkBlock';
import { SectionBlock } from './SectionBlock';
import { AlertBlock } from './AlertBlock';
import { ImageBlock } from './ImageBlock';
import { DiffBlock } from './DiffBlock';
import { VideoBlock } from './VideoBlock';
import { GalleryBlock } from './GalleryBlock';
import { TimelineBlock } from './TimelineBlock';
import { TabsBlock } from './TabsBlock';
import { StatBlock } from './StatBlock';
import { FileBlock } from './FileBlock';
import { ChartBlock } from './ChartBlock';
import { DiagramBlock } from './DiagramBlock';
import { BeforeAfterBlock } from './BeforeAfterBlock';
import { PluginBlockWrapper } from './PluginBlockWrapper';
import { EditableBlock } from '../EditableBlock';
import { Evidence } from '../Evidence';
import { WorkflowBlock } from './WorkflowBlock';

export interface BlockRendererProps {
  block: ContentBlock;
  entryId: string;
  /** Positional path to this block (indices into content/children at each level). */
  path?: number[];
  /** Stable key for blocks that persist UI state in localStorage (alert dismiss, etc). */
  blockKey?: string;
  /** Executes an action owned by a nested block, addressed by its full path. */
  onBlockAction?: (path: number[], actionIndex: number, parameters?: Record<string, string>) => Promise<ActionJob | void> | ActionJob | void;
  /** Derived outcome markers so nested sections can show their last result. */
  markers?: DerivedMarkers;
  /** Called with the updated entry after a block is edited/reverted inline. */
  onEntryChanged?: (entry: Entry) => void;
  /** Expands {{content.*}}/{{entry.*}} in action parameter defaults for display. */
  expandRef?: (text: string, self?: ContentBlock) => string;
}

export function BlockRenderer(props: BlockRendererProps) {
  const ctx=useContext(ReviewContext);
  const inner = props.block.evidence ? <div><Evidence stamp={props.block.evidence} /><BlockInner {...props} /></div> : <BlockInner {...props} />;
  const body = props.block.editable && props.onEntryChanged ? (
      <EditableBlock
        block={props.block}
        entryId={props.entryId}
        path={props.path ?? []}
        onEntryChanged={props.onEntryChanged}
      >
        {inner}
      </EditableBlock>
    ) : inner;
  return ctx && props.path && props.path.length>1 && (props.block.id || ctx.targetPath?.join('.')===props.path.join('.')) ? <div className="nested-block" data-block-type={props.block.type} id={`block-${props.path.join('.')}`}>
    {props.block.id && <CopyButton value={entryLink(ctx.entry,props.block,props.path)} title="Copy link to nested block"/>}{body}</div> : body;
}

function BlockInner({ block, entryId, path = [], blockKey, onBlockAction, markers, onEntryChanged, expandRef }: BlockRendererProps) {
  switch (block.type) {
    case 'markdown':
      return <MarkdownBlock block={block} />;
    case 'code':
      return <CodeBlock block={block} />;
    case 'json':
      return <JsonBlock block={block} />;
    case 'table':
      return <TableBlock block={block} />;
    case 'keyValue':
      return <KeyValueBlock block={block} />;
    case 'link':
      return <LinkBlock block={block} />;
    case 'section':
      return (
        <SectionBlock
          block={block}
          entryId={entryId}
          path={path}
          onBlockAction={onBlockAction}
          markers={markers}
          onEntryChanged={onEntryChanged}
          expandRef={expandRef}
        />
      );
    case 'divider':
      return <hr className="block-divider" />;
    case 'alert':
      return <AlertBlock block={block} entryId={entryId} blockKey={block.id ?? blockKey ?? path.join('.')} expandRef={expandRef}
        onAction={onBlockAction ? (i, p) => onBlockAction(path,i,p) : undefined} />;
    case 'image':
      return <ImageBlock block={block} />;
    case 'diff':
      return <DiffBlock block={block} />;
    case 'video':
      return <VideoBlock block={block} />;
    case 'gallery':
      return <GalleryBlock block={block} />;
    case 'timeline':
      return <TimelineBlock block={block} />;
    case 'tabs':
      return <TabsBlock {...{block,entryId,path,onBlockAction,markers,onEntryChanged,expandRef}} />;
    case 'question':
    case 'reviewList':
      return <WorkflowBlock block={block} path={path} />;
    case 'stat':
      return <StatBlock block={block} />;
    case 'file':
      return <FileBlock block={block} />;
    case 'chart':
      return <ChartBlock block={block} />;
    case 'diagram':
      return <DiagramBlock block={block} />;
    case 'beforeAfter':
      return <BeforeAfterBlock block={block} />;
    default:
      // Unknown block type: delegate to the plugin system
      return <PluginBlockWrapper block={block} blockType={block.type} />;
  }
}
