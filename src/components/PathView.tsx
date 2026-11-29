import { useEffect, useMemo, useRef, useState } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { ClaudeNode } from '../types/interfaces';
import { PathStep, branchColor, branchLabel, getVisiblePath, subtreeSize } from '../utils/branches';
import { formatTimestamp } from '../utils/claudeContent';
import { BranchIcon, PencilIcon, SparkleIcon } from './icons';

interface PathViewProps {
  nodes: ClaudeNode[];
  hasApiKey: boolean;
  onSwitch: (nodeId: string) => void;     // open this branch in claude.ai
  onOpenBranch: (nodeId: string) => void; // open the branch sheet
  onSummarize: (nodeId: string) => void;
}

/**
 * Default view: the conversation as it is open in claude.ai, top to bottom.
 * At every fork the alternatives are listed as cards with their note.
 */
export const PathView = ({ nodes, hasApiKey, onSwitch, onOpenBranch, onSummarize }: PathViewProps) => {
  const steps = useMemo(() => getVisiblePath(nodes), [nodes]);
  const byId = useMemo(() => new Map(nodes.map((node) => [node.id, node])), [nodes]);
  const lastRef = useRef<HTMLDivElement>(null);
  const lastId = steps.length ? steps[steps.length - 1].node.id : undefined;

  // Start at the newest message, like claude.ai does
  useEffect(() => {
    lastRef.current?.scrollIntoView({ block: 'end' });
  }, [lastId]);

  return (
    <div className="flex flex-col gap-2.5 px-4 pt-4 pb-6">
      {steps.map((step) => (
        <PathItem
          key={step.node.id}
          step={step}
          isLast={step.node.id === lastId}
          lastRef={lastRef}
          byId={byId}
          hasApiKey={hasApiKey}
          onSwitch={onSwitch}
          onOpenBranch={onOpenBranch}
          onSummarize={onSummarize}
        />
      ))}
    </div>
  );
};

const PathItem = ({
  step,
  isLast,
  lastRef,
  byId,
  hasApiKey,
  onSwitch,
  onOpenBranch,
  onSummarize,
}: {
  step: PathStep;
  isLast: boolean;
  lastRef: React.RefObject<HTMLDivElement | null>;
  byId: Map<string, ClaudeNode>;
} & Omit<PathViewProps, 'nodes'>) => (
  <>
    {step.node.id !== 'root' && (
      <div ref={isLast ? lastRef : undefined}>
        <MessageCard node={step.node} isLast={isLast} />
      </div>
    )}
    {step.fork && (
      <section
        aria-label="Fork"
        className="ml-6 rounded-xl bg-[#F0EEE6] p-2.5 flex flex-col gap-1.5"
      >
        <div className="flex items-center gap-1.5 px-0.5 pb-0.5 text-xs text-[#5E5D59]">
          <BranchIcon size={14} />
          <span>
            <b className="font-semibold text-[#3D3D3A]">Fork</b> ·{' '}
            {step.fork.kind === 'edit' ? 'Message edited' : 'Response regenerated'}
          </span>
        </div>
        {step.fork.branches.map((branch) => (
          <BranchCard
            key={branch.id}
            node={branch}
            active={branch.id === step.fork!.activeId}
            size={subtreeSize(branch.id, byId)}
            hasApiKey={hasApiKey}
            onSwitch={onSwitch}
            onOpenBranch={onOpenBranch}
            onSummarize={onSummarize}
          />
        ))}
      </section>
    )}
  </>
);

const MessageCard = ({ node, isLast }: { node: ClaudeNode; isLast: boolean }) => {
  const [expanded, setExpanded] = useState(false);
  const isUser = node.data.role === 'human';
  const long = node.data.text.length > 220;

  return (
    <div className="flex gap-3">
      <div className="w-3 flex justify-center pt-3.5 shrink-0">
        <span
          className="w-2.5 h-2.5 rounded-full"
          style={{
            background: isLast ? '#B3532F' : isUser ? '#C99A2E' : '#87867F',
            boxShadow: isLast ? '0 0 0 4px #F7E4DC' : undefined,
          }}
        />
      </div>
      <article
        className={`flex-1 min-w-0 bg-white rounded-[10px] px-3 py-2.5 flex flex-col gap-1 ${
          isLast ? 'border-[1.5px] border-[#B3532F]' : 'border border-[#E8E6DC]'
        }`}
      >
        <div className="flex justify-between text-[11px] text-[#5E5D59]">
          <span className="font-semibold tracking-wide uppercase">
            {isUser ? 'You' : 'Claude'}{isLast ? ' · latest' : ''}
          </span>
          <span>{formatTimestamp(node.data.timestamp)}</span>
        </div>
        <div
          className={`node-md text-[13.5px] leading-[1.45] text-[#141413] ${expanded ? '' : isUser ? 'line-clamp-4' : 'line-clamp-3'}`}
          style={{ wordBreak: 'break-word' }}
        >
          <ReactMarkdown remarkPlugins={[remarkGfm]}>{node.data.text}</ReactMarkdown>
        </div>
        {long && (
          <button
            onClick={() => setExpanded(!expanded)}
            className="self-start text-xs font-medium text-[#8F3F22] hover:underline"
          >
            {expanded ? 'Show less' : 'Show full text'}
          </button>
        )}
      </article>
    </div>
  );
};

const BranchCard = ({
  node,
  active,
  size,
  hasApiKey,
  onSwitch,
  onOpenBranch,
  onSummarize,
}: {
  node: ClaudeNode;
  active: boolean;
  size: number;
} & Omit<PathViewProps, 'nodes'>) => {
  const meta = node.data.branchMeta;
  const label = branchLabel(node);
  const source = meta?.note ? 'your note' : meta?.aiSummary ? 'AI note' : '';
  const color = branchColor(node);

  const metaLine = [
    `Branch ${node.data.branchIndex}`,
    `${size} ${size === 1 ? 'message' : 'messages'}`,
    source,
    node.data.branchStale && !meta?.note ? 'outdated' : '',
  ].filter(Boolean).join(' · ');

  return (
    <div
      className={`rounded-[9px] flex items-stretch ${
        active
          ? 'bg-white border-[1.5px] border-[#B3532F] shadow-sm'
          : label
            ? 'bg-[#FAF9F5] border border-[#E8E6DC]'
            : 'bg-[#FAF9F5] border border-dashed border-[#C8C5B9]'
      }`}
    >
      <button
        onClick={() => (active ? onOpenBranch(node.id) : onSwitch(node.id))}
        title={active ? 'Edit branch' : 'Jump to this branch in claude.ai'}
        className="flex-1 min-w-0 text-left px-2.5 py-2 flex gap-2.5 items-start"
      >
        <span className="w-2.5 h-2.5 rounded-full mt-1 shrink-0" style={{ background: color }} />
        <span className="flex-1 min-w-0 flex flex-col gap-0.5">
          <span className="text-[11px] font-semibold text-[#5E5D59]">{metaLine}</span>
          {node.data.summarizing ? (
            <span className="text-[13px] italic text-[#5E5D59]">Claude is writing a note …</span>
          ) : label ? (
            <span className="text-[13.5px] font-medium leading-snug text-[#141413]">{label}</span>
          ) : (
            <span className="text-[13px] italic text-[#5E5D59] line-clamp-1">
              No note yet – “{node.data.text.slice(0, 60)}”
            </span>
          )}
        </span>
        {active && (
          <span className="shrink-0 text-[11px] font-semibold text-[#8F3F22] bg-[#F7E4DC] rounded px-1.5 py-0.5">
            open
          </span>
        )}
      </button>
      <div className="flex items-center pr-1.5 gap-1">
        {!label && hasApiKey && !node.data.summarizing && (
          <button
            onClick={() => onSummarize(node.id)}
            className="h-8 px-2 rounded-md border border-[#E8E6DC] bg-white text-xs font-semibold text-[#3D3D3A] flex items-center gap-1 hover:bg-[#F0EEE6]"
            title="Let Claude write an AI note"
          >
            <SparkleIcon size={13} /> Note
          </button>
        )}
        <button
          onClick={() => onOpenBranch(node.id)}
          aria-label="Edit branch"
          title="Note, colour, actions"
          className="w-8 h-8 rounded-md text-[#5E5D59] hover:bg-[#F0EEE6] flex items-center justify-center"
        >
          <PencilIcon size={14} />
        </button>
      </div>
    </div>
  );
};
