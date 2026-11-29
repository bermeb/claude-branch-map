import { Handle, Node, NodeProps, Position } from '@xyflow/react';
import { ClaudeNode } from '../types/interfaces';
import { SEGMENT_WIDTH, Segment, branchColor, branchLabel } from '../utils/branches';
import { toPlainText } from '../utils/claudeContent';
import { FloatingMenu, menuItemClass } from './FloatingMenu';
import { useMessagePeek } from './MessagePeek';
import { BranchIcon, ChevronIcon } from './icons';

const TRUNK_COLOR = '#87867F';

export type SegmentNodeData = {
  segment: Segment;
  expanded: boolean;
  /** Minimum height (segmentHeight); a long note makes the node taller */
  minHeight: number;
  onToggle: (segmentId: string) => void;
  /** A message in the open list was clicked: open the message menu for it */
  onMessageClick: (event: React.MouseEvent, nodeId: string) => void;
};

export type SegmentFlowNode = Node<SegmentNodeData, 'segment'>;

const roleName = (node: ClaudeNode) => (node.data.role === 'human' ? 'You' : 'Claude');

// 24-hour clock, so "10:05–10:12" fits into the narrow footer
const clock = (node: ClaudeNode) =>
  node.data.timestamp
    ? new Date(node.data.timestamp).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
    : '';

const plural = (n: number, singular: string, pluralWord: string) => `${n} ${n === 1 ? singular : pluralWord}`;

/** "Shared start" or "Branch 2" */
export const segmentName = (segment: Segment) =>
  segment.isTrunk ? 'Shared start' : `Branch ${segment.startNode.data.branchIndex}`;

const handleStyle = { opacity: 0, width: 1, height: 1, minWidth: 0, minHeight: 0, border: 0 };

/** Chevron that points down (opens) or up (closes) */
export const OpenCloseChevron = ({ open, size }: { open: boolean; size: number }) => (
  <span className="flex transition-transform duration-150" style={{ transform: `rotate(${open ? -90 : 90}deg)` }}>
    <ChevronIcon size={size} />
  </span>
);

/**
 * Map node for one branch: all messages up to the next fork, collapsed to a
 * header with the note and the first message, or open with the message list.
 */
export const SegmentNode = ({ data }: NodeProps<SegmentFlowNode>) => {
  const { segment, expanded, minHeight, onToggle, onMessageClick } = data;
  const { startNode, nodes, isTrunk, isActive, isCurrent } = segment;
  const { peekProps, popover } = useMessagePeek();
  const meta = startNode.data.branchMeta;
  const title = isTrunk ? 'Start of the chat' : branchLabel(startNode);
  const metaLine = isTrunk
    ? segmentName(segment)
    : [segmentName(segment), meta?.note ? 'your note' : meta?.aiSummary ? 'AI note' : ''].filter(Boolean).join(' · ');

  const first = nodes[0];
  const lastNode = nodes[nodes.length - 1];
  const start = clock(first);
  const end = clock(lastNode);
  const range = start && end && start !== end ? `${start}–${end}` : start;

  const cardStyle: React.CSSProperties = isCurrent
    ? { background: '#FFFFFF', border: '2px solid #B3532F', boxShadow: '0 0 0 4px #F7E4DC' }
    : isActive
      ? { background: '#FFFFFF', border: '1.5px solid #B3532F' }
      : { background: '#FAF9F5', border: '1.5px dashed #C8C5B9' };

  return (
    <div className="relative" style={{ width: SEGMENT_WIDTH }}>
      <Handle type="target" position={Position.Top} isConnectable={false} style={handleStyle} />

      <div className="rounded-[10px] overflow-hidden flex flex-col" style={{ ...cardStyle, minHeight }}>
        <div className="shrink-0 pt-[9px] px-2.5 pb-1.5 flex flex-col gap-[3px]">
          <div className="flex items-center gap-1.5 text-[11px] leading-[15px] font-semibold text-[#5E5D59]">
            <span
              className="w-2 h-2 rounded-full shrink-0"
              style={{ background: isTrunk ? TRUNK_COLOR : branchColor(startNode) }}
            />
            <span className="flex-1 min-w-0 truncate">{metaLine}</span>
            {isCurrent && (
              <span className="shrink-0 text-[#8F3F22] bg-[#F7E4DC] rounded-[5px] px-1.5">open</span>
            )}
          </div>
          {startNode.data.summarizing && !title ? (
            <span className="text-[13px] leading-[1.35] italic text-[#5E5D59]">Claude is writing …</span>
          ) : title ? (
            <span className="text-[13px] leading-[1.35] font-semibold text-[#141413]" style={{ overflowWrap: 'anywhere' }}>
              {title}
            </span>
          ) : (
            <span className="text-[13px] leading-[1.35] italic text-[#5E5D59]">No note yet</span>
          )}
          {!expanded && (
            <span className="text-xs leading-[1.4] text-[#5E5D59] truncate" {...peekProps(first)}>
              {roleName(first)}: {toPlainText(first.data.text)}
            </span>
          )}
        </div>

        {expanded && (
          <div className="border-t border-[#E8E6DC] px-2.5 py-0.5 flex flex-col">
            {nodes.map((node, index) => (
              <button
                key={node.id}
                onClick={(event) => {
                  event.stopPropagation();
                  onMessageClick(event, node.id);
                }}
                {...peekProps(node, 'Click for options')}
                className={`shrink-0 h-[60px] overflow-hidden text-left flex flex-col gap-px py-1.5 hover:bg-[#FAF9F5] ${
                  index ? 'border-t border-[#F0EEE6]' : ''
                }`}
              >
                <span className="flex justify-between gap-2 text-[10.5px] leading-[14px] text-[#5E5D59]">
                  <span className="font-semibold tracking-[0.04em] uppercase">{roleName(node)}</span>
                  <span>{clock(node)}</span>
                </span>
                <span className="text-xs leading-4 text-[#141413] line-clamp-2" style={{ wordBreak: 'break-word' }}>
                  {toPlainText(node.data.text)}
                </span>
              </button>
            ))}
          </div>
        )}

        <button
          onClick={(event) => {
            event.stopPropagation();
            onToggle(segment.id);
          }}
          aria-expanded={expanded}
          className="mt-auto shrink-0 w-full h-8 border-t border-[#E8E6DC] bg-transparent px-2.5 flex items-center justify-between gap-2 text-[11.5px] font-semibold text-[#3D3D3A] hover:bg-[#F0EEE6]"
        >
          <span className="flex items-center gap-[5px] whitespace-nowrap">
            <OpenCloseChevron open={expanded} size={12} />
            {plural(nodes.length, 'message', 'messages')}
          </span>
          <span className="font-medium text-[#5E5D59] whitespace-nowrap">{range}</span>
        </button>
      </div>

      <Handle type="source" position={Position.Bottom} isConnectable={false} style={handleStyle} />

      {segment.forkKind && (
        <span className="absolute top-full mt-2 left-[calc(50%+8px)] flex items-center gap-1 whitespace-nowrap pointer-events-none text-[10.5px] font-semibold text-[#5E5D59] bg-[#F0EEE6] rounded-[5px] px-1.5 py-0.5">
          <BranchIcon size={11} />
          {segment.forkKind === 'retry' ? 'regenerated' : 'edited'}
        </span>
      )}

      {popover}
    </div>
  );
};

interface SegmentMenuProps {
  segment: Segment;
  x: number;
  y: number;
  onClose: () => void;
  onSwitch: (nodeId: string) => void;
  onOpenBranch: (nodeId: string) => void;
}

/** Menu for a click on a segment node (outside its footer and message list). */
export const SegmentMenu = ({ segment, x, y, onClose, onSwitch, onOpenBranch }: SegmentMenuProps) => (
  <FloatingMenu x={x} y={y} resetKey={segment.id} title={segmentName(segment)} onClose={onClose}>
    <div className="mt-1 space-y-0.5">
      <button
        className={menuItemClass}
        onClick={() => {
          onClose();
          onSwitch(segment.endNode.id);
        }}
      >
        Jump here
      </button>
      {!segment.isTrunk && (
        <button
          className={menuItemClass}
          onClick={() => {
            onClose();
            onOpenBranch(segment.id);
          }}
        >
          Note &amp; colour
        </button>
      )}
    </div>
  </FloatingMenu>
);
