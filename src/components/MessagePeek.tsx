import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { ClaudeNode } from '../types/interfaces';
import { formatTimestamp } from '../utils/claudeContent';

// Rest this long on a message before its full text shows
const OPEN_DELAY_MS = 400;
// Grace time when the pointer leaves, so moving to the next message switches at once
const CLOSE_DELAY_MS = 120;
const GAP = 6;
const MARGIN = 8;
const MAX_WIDTH = 420;
const MIN_HEIGHT = 120;
// Pixels per line for wheel events that count in lines
const WHEEL_LINE_PX = 16;

/** User input is matched literally, so characters like ( or [ are escaped */
export const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

interface Peek {
  node: ClaudeNode;
  anchor: HTMLElement;
  hint?: string;
}

/**
 * Shows a message's full text in a popover while the pointer rests on it.
 * Spread `peekProps(node)` on the element that shows the message and render
 * `popover` anywhere (it goes to the end of the page). With `highlight`, the
 * matches are marked and the popover starts at the first one.
 */
export const useMessagePeek = ({ highlight }: { highlight?: string } = {}) => {
  const [peek, setPeek] = useState<Peek | null>(null);
  const isOpen = useRef(false);
  isOpen.current = peek !== null;
  const timer = useRef<number | undefined>(undefined);

  useEffect(() => () => window.clearTimeout(timer.current), []);

  const close = useCallback(() => {
    window.clearTimeout(timer.current);
    setPeek(null);
  }, []);

  const peekProps = (node: ClaudeNode, hint?: string) => ({
    onMouseEnter: (event: React.MouseEvent<HTMLElement>) => {
      const anchor = event.currentTarget;
      window.clearTimeout(timer.current);
      // One is open already: switch at once, like tooltips do
      if (isOpen.current) setPeek({ node, anchor, hint });
      else timer.current = window.setTimeout(() => setPeek({ node, anchor, hint }), OPEN_DELAY_MS);
    },
    onMouseLeave: () => {
      window.clearTimeout(timer.current);
      timer.current = window.setTimeout(() => setPeek(null), CLOSE_DELAY_MS);
    },
  });

  const popover = peek
    ? createPortal(
        <MessagePeek key={peek.node.id} peek={peek} highlight={highlight?.trim()} onClose={close} />,
        document.body
      )
    : null;

  return { peekProps, popover };
};

// ---------------------------------------------------------------------------

type HastNode = {
  type: string;
  tagName?: string;
  value?: string;
  properties?: Record<string, unknown>;
  children?: HastNode[];
};

const MARK_CLASS = ['rounded-sm', 'bg-[#F5D9A8]', 'text-inherit'];

/** rehype plugin: wraps every match of `query` (any case) in <mark> */
const markMatches = (query: string) => () => (tree: HastNode) => {
  const pattern = new RegExp(`(${escapeRegExp(query)})`, 'gi');
  const walk = (node: HastNode) => {
    if (!node.children) return;
    node.children = node.children.flatMap((child) => {
      if (child.type !== 'text') {
        walk(child);
        return [child];
      }
      // split() with a capture group: odd parts are the matches
      const parts = (child.value || '').split(pattern);
      if (parts.length === 1) return [child];
      return parts.flatMap((part, index): HastNode[] =>
        !part
          ? []
          : index % 2
            ? [{ type: 'element', tagName: 'mark', properties: { className: MARK_CLASS }, children: [{ type: 'text', value: part }] }]
            : [{ type: 'text', value: part }]
      );
    });
  };
  walk(tree);
};

interface MessagePeekProps {
  peek: Peek;
  highlight?: string;
  onClose: () => void;
}

/**
 * The popover itself. It lets the pointer through (so the next message is
 * reached directly); a long text scrolls with the wheel while the pointer
 * stays on the message. A click, a key, scrolling or zooming elsewhere closes it.
 */
const MessagePeek = ({ peek, highlight, onClose }: MessagePeekProps) => {
  const { node, anchor, hint } = peek;
  const boxRef = useRef<HTMLDivElement>(null);
  const [more, setMore] = useState(false);

  const updateMore = () => {
    const box = boxRef.current;
    if (box) setMore(box.scrollTop + box.clientHeight < box.scrollHeight - 2);
  };

  // Place it below the message, or above when there is more room there
  useLayoutEffect(() => {
    const box = boxRef.current;
    if (!box) return;
    if (!anchor.isConnected) {
      onClose();
      return;
    }
    const rect = anchor.getBoundingClientRect();
    const viewWidth = document.documentElement.clientWidth;
    const viewHeight = document.documentElement.clientHeight;
    const width = Math.min(MAX_WIDTH, viewWidth - 2 * MARGIN);
    box.style.width = `${width}px`;
    box.style.left = `${Math.max(MARGIN, Math.min(rect.left, viewWidth - MARGIN - width))}px`;
    box.style.maxHeight = 'none';

    const natural = box.offsetHeight;
    const below = viewHeight - rect.bottom - GAP - MARGIN;
    const above = rect.top - GAP - MARGIN;
    const placeBelow = natural <= below || below >= above;
    const room = Math.max(MIN_HEIGHT, placeBelow ? below : above);
    box.style.maxHeight = `${room}px`;
    box.style.top = `${placeBelow ? rect.bottom + GAP : Math.max(MARGIN, rect.top - GAP - Math.min(natural, room))}px`;

    const mark = box.querySelector('mark');
    box.scrollTop = mark ? Math.max(0, mark.offsetTop - box.clientHeight / 3) : 0;
    box.style.visibility = 'visible';
    updateMore();
  }, [anchor, onClose]);

  useEffect(() => {
    const box = boxRef.current;
    if (!box) return;
    const onWheel = (event: WheelEvent) => {
      const scrolls = box.scrollHeight > box.clientHeight + 1;
      if (!scrolls || !anchor.contains(event.target as Node)) {
        onClose();
        return;
      }
      // Read on instead of zooming the map or scrolling the list
      event.preventDefault();
      event.stopPropagation();
      const unit = event.deltaMode === 1 ? WHEEL_LINE_PX : event.deltaMode === 2 ? box.clientHeight : 1;
      box.scrollTop += event.deltaY * unit;
    };
    const onScroll = (event: Event) => {
      if (event.target !== box) onClose();
    };
    window.addEventListener('wheel', onWheel, { capture: true, passive: false });
    window.addEventListener('scroll', onScroll, true);
    window.addEventListener('pointerdown', onClose, true);
    window.addEventListener('keydown', onClose, true);
    window.addEventListener('resize', onClose);
    window.addEventListener('blur', onClose);
    return () => {
      window.removeEventListener('wheel', onWheel, { capture: true });
      window.removeEventListener('scroll', onScroll, true);
      window.removeEventListener('pointerdown', onClose, true);
      window.removeEventListener('keydown', onClose, true);
      window.removeEventListener('resize', onClose);
      window.removeEventListener('blur', onClose);
    };
  }, [anchor, onClose]);

  const footer = more ? 'Scroll to read on' : hint;

  return (
    <div
      ref={boxRef}
      role="tooltip"
      onScroll={updateMore}
      className="fixed z-[60] pointer-events-none overflow-y-auto bg-white border border-[#E8E6DC] rounded-[10px] shadow-[0_8px_24px_rgba(20,20,19,0.16)] px-3 pt-2.5 pb-2 flex flex-col gap-1"
      style={{ visibility: 'hidden', top: 0, left: 0 }}
    >
      <div className="flex justify-between gap-2 text-[11px] text-[#5E5D59]">
        <span className="font-semibold tracking-wide uppercase">{node.data.role === 'human' ? 'You' : 'Claude'}</span>
        <span>{formatTimestamp(node.data.timestamp)}</span>
      </div>
      {node.data.text ? (
        <div className="node-md text-[13px] leading-[1.45] text-[#141413]" style={{ wordBreak: 'break-word' }}>
          <ReactMarkdown remarkPlugins={[remarkGfm]} rehypePlugins={highlight ? [markMatches(highlight)] : []}>
            {node.data.text}
          </ReactMarkdown>
        </div>
      ) : (
        <span className="text-[13px] italic text-[#5E5D59]">No text in this message</span>
      )}
      {footer && (
        <span className="sticky -bottom-2 bg-white pt-1 pb-0.5 text-[11px] font-medium text-[#8F3F22]">{footer}</span>
      )}
    </div>
  );
};
