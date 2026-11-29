import { useEffect, useState } from 'react';
import { BranchMeta, ClaudeNode } from '../types/interfaces';
import { BRANCH_COLORS, BRANCH_COLOR_NAMES, branchColor, branchLabel } from '../utils/branches';
import { CloseIcon, RefreshIcon, SparkleIcon } from './icons';

interface BranchSheetProps {
  node: ClaudeNode;
  size: number;
  hasApiKey: boolean;
  onClose: () => void;
  onSaveMeta: (nodeId: string, patch: Partial<BranchMeta>) => void;
  onSummarize: (nodeId: string) => void;
  onSwitch: (nodeId: string) => void;
}

/** Bottom sheet to edit one branch: own note, AI note, colour, open in claude.ai. */
export const BranchSheet = ({ node, size, hasApiKey, onClose, onSaveMeta, onSummarize, onSwitch }: BranchSheetProps) => {
  const meta = node.data.branchMeta;
  const [note, setNote] = useState(meta?.note || '');
  const color = branchColor(node);
  const kind = node.data.role === 'assistant' ? 'Response regenerated' : 'Message edited';
  const noteChanged = note.trim() !== (meta?.note || '');

  useEffect(() => setNote(meta?.note || ''), [node.id]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') onClose(); };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onClose]);

  return (
    <div className="absolute inset-0 z-40 flex flex-col justify-end">
      <div className="absolute inset-0 bg-[#141413]/40" onClick={onClose} />
      <section
        role="dialog"
        aria-label="Edit branch"
        className="relative bg-white rounded-t-2xl px-[18px] pt-2.5 pb-[18px] flex flex-col gap-4 shadow-[0_-8px_24px_rgba(20,20,19,0.12)] max-h-[92%] overflow-y-auto"
      >
        <div className="self-center w-9 h-1 rounded-full bg-[#D9D6CC]" />

        <div className="flex items-start justify-between gap-3">
          <div className="flex flex-col gap-1 min-w-0">
            <span className="text-xs font-semibold text-[#5E5D59] flex items-center gap-1.5">
              <span className="w-2.5 h-2.5 rounded-full" style={{ background: color }} />
              Branch {node.data.branchIndex} of {node.data.branchCount} · {kind}
            </span>
            <h2 className="m-0 text-lg font-semibold leading-snug text-[#141413]">
              {branchLabel(node) || `Branch ${node.data.branchIndex}`}
            </h2>
          </div>
          <button
            onClick={onClose}
            aria-label="Close"
            className="w-9 h-9 shrink-0 rounded-full bg-[#F0EEE6] text-[#3D3D3A] flex items-center justify-center hover:bg-[#E8E6DC]"
          >
            <CloseIcon />
          </button>
        </div>

        <div className="flex flex-col gap-1.5">
          <label htmlFor="branch-note" className="text-xs font-semibold text-[#3D3D3A]">Your note</label>
          <textarea
            id="branch-note"
            rows={2}
            maxLength={120}
            value={note}
            onChange={(e) => setNote(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                onSaveMeta(node.id, { note: note.trim() });
              }
            }}
            placeholder="e.g. Python version instead of Excel"
            className="w-full resize-none rounded-[9px] border-[1.5px] border-[#D9D6CC] bg-[#FAF9F5] px-3 py-2 text-sm leading-snug text-[#141413] focus:outline-none focus:border-[#B3532F]"
          />
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11.5px] text-[#5E5D59]">Overrides the AI note · empty = delete</span>
            <button
              onClick={() => onSaveMeta(node.id, { note: note.trim() })}
              disabled={!noteChanged}
              className="h-8 px-3 rounded-lg bg-[#141413] text-white text-[13px] font-semibold disabled:opacity-30"
            >
              Save
            </button>
          </div>
        </div>

        <div className="flex flex-col gap-1.5">
          <span className="text-xs font-semibold text-[#3D3D3A]">AI note</span>
          <div className="rounded-[10px] bg-[#F0EEE6] px-3 py-2.5 flex gap-2.5 items-start">
            <span className="text-[#B3532F] mt-0.5 shrink-0"><SparkleIcon /></span>
            <div className="flex-1 min-w-0 flex flex-col gap-0.5">
              {node.data.summarizing ? (
                <span className="text-sm italic text-[#5E5D59]">Claude is writing a note …</span>
              ) : meta?.aiSummary ? (
                <span className="text-sm leading-snug text-[#141413]">{meta.aiSummary}</span>
              ) : (
                <span className="text-sm italic text-[#5E5D59]">No AI note yet</span>
              )}
              <span className="text-[11.5px] text-[#5E5D59]">
                {!hasApiKey
                  ? 'No API key in .env'
                  : node.data.branchStale
                    ? 'The branch has grown since then'
                    : meta?.aiUpdatedAt
                      ? `Written ${new Date(meta.aiUpdatedAt).toLocaleString(undefined, { dateStyle: 'short', timeStyle: 'short' })}`
                      : 'Claude sums up the branch in a few words'}
              </span>
            </div>
          </div>
          <button
            onClick={() => onSummarize(node.id)}
            disabled={!hasApiKey || node.data.summarizing}
            className="self-start h-[34px] px-3 rounded-lg border border-[#E8E6DC] bg-white text-[13px] font-semibold text-[#3D3D3A] flex items-center gap-1.5 hover:bg-[#FAF9F5] disabled:opacity-40"
          >
            {meta?.aiSummary ? <RefreshIcon size={14} /> : <SparkleIcon size={14} />}
            {meta?.aiSummary ? 'Rewrite' : 'Write'}
          </button>
        </div>

        <div className="flex flex-col gap-2">
          <span id="branch-color-label" className="text-xs font-semibold text-[#3D3D3A]">Colour</span>
          <div role="radiogroup" aria-labelledby="branch-color-label" className="flex flex-wrap gap-2.5">
            {BRANCH_COLORS.map((hex, index) => {
              const checked = hex === color;
              return (
                <button
                  key={hex}
                  role="radio"
                  aria-checked={checked}
                  aria-label={BRANCH_COLOR_NAMES[index]}
                  onClick={() => onSaveMeta(node.id, { color: hex })}
                  className="w-9 h-9 rounded-full"
                  style={{
                    background: hex,
                    border: `3px solid ${checked ? '#FFFFFF' : hex}`,
                    boxShadow: checked ? '0 0 0 2px #141413' : 'none',
                  }}
                />
              );
            })}
          </div>
        </div>

        <div className="border-t border-[#E8E6DC] pt-3 flex flex-col gap-1">
          <span className="text-xs font-semibold text-[#3D3D3A]">In this branch</span>
          <span className="text-[13px] leading-[1.45] text-[#5E5D59]">
            {size} {size === 1 ? 'message' : 'messages'} · starts with “{node.data.text.slice(0, 90)}{node.data.text.length > 90 ? '…' : ''}”
          </span>
        </div>

        <div className="flex gap-2">
          <button
            onClick={() => { onSwitch(node.id); onClose(); }}
            disabled={!node.data.hidden}
            className="flex-1 h-11 rounded-[10px] bg-[#B3532F] text-white text-sm font-semibold hover:bg-[#9C4628] disabled:opacity-40"
          >
            {node.data.hidden ? 'Jump here' : 'Currently open'}
          </button>
          <button
            onClick={onClose}
            className="flex-1 h-11 rounded-[10px] border border-[#D9D6CC] bg-white text-[#141413] text-sm font-semibold hover:bg-[#FAF9F5]"
          >
            Done
          </button>
        </div>
      </section>
    </div>
  );
};
