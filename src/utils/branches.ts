import dagre from '@dagrejs/dagre';
import { ClaudeNode, BranchMeta, BranchMetaMap } from '../types/interfaces';

export const BRANCH_COLORS = ['#B3532F', '#3A6FD8', '#2F8F5B', '#7C5CC4', '#C99A2E', '#C2417A', '#1F7A7A', '#5E5D59'];
export const BRANCH_COLOR_NAMES = ['Clay', 'Blue', 'Green', 'Violet', 'Mustard', 'Pink', 'Teal', 'Grey'];

const last = <T,>(items: T[]): T | undefined => items[items.length - 1];

export const defaultBranchColor = (branchIndex = 1) =>
  BRANCH_COLORS[branchIndex % BRANCH_COLORS.length];

export const branchColor = (node?: ClaudeNode) =>
  node?.data?.branchMeta?.color || defaultBranchColor(node?.data?.branchIndex);

/** Label shown for a branch: own note wins over the AI note. */
export const branchLabel = (node?: ClaudeNode) =>
  node?.data?.branchMeta?.note || node?.data?.branchMeta?.aiSummary || '';

/** Number of messages in the subtree that starts at `startId`. */
export const subtreeSize = (startId: string, byId: Map<string, ClaudeNode>): number => {
  let count = 0;
  const stack = [startId];
  const seen = new Set<string>();
  while (stack.length) {
    const id = stack.pop()!;
    if (seen.has(id)) continue;
    seen.add(id);
    const node = byId.get(id);
    if (!node) continue;
    count++;
    stack.push(...node.children);
  }
  return count;
};

export type ForkKind = 'edit' | 'retry';

const childNodes = (node: ClaudeNode, byId: Map<string, ClaudeNode>): ClaudeNode[] =>
  node.children.map((id) => byId.get(id)).filter((n): n is ClaudeNode => Boolean(n));

const forkKindOf = (children: ClaudeNode[]): ForkKind =>
  children[0]?.data.role === 'assistant' ? 'retry' : 'edit';

export interface PathStep {
  node: ClaudeNode;
  /** Set when this node's children fork: the alternatives, in claude.ai order */
  fork?: { kind: ForkKind; branches: ClaudeNode[]; activeId: string };
}

/**
 * The conversation as claude.ai currently shows it: from the root, always follow
 * the visible child. Every fork on the way is returned with its alternatives.
 */
export const getVisiblePath = (nodes: ClaudeNode[]): PathStep[] => {
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const steps: PathStep[] = [];
  let current = byId.get('root');
  const seen = new Set<string>();
  while (current && !seen.has(current.id)) {
    seen.add(current.id);
    const children = childNodes(current, byId);
    const next = children.find((child) => !child.data.hidden) || last(children);
    const step: PathStep = { node: current };
    if (children.length > 1 && next) {
      step.fork = {
        kind: forkKindOf(children),
        branches: children,
        activeId: next.id,
      };
    }
    steps.push(step);
    current = next;
  }
  return steps;
};

/**
 * Marks every child of a fork as a branch start and records how far the branch
 * runs before the next fork. Mutates and returns the given nodes.
 */
export const annotateBranches = (nodes: ClaudeNode[]): ClaudeNode[] => {
  const byId = new Map(nodes.map((node) => [node.id, node]));

  for (const parent of nodes) {
    if (parent.children.length < 2) continue;
    parent.children.forEach((childId, index) => {
      const child = byId.get(childId);
      if (!child) return;
      child.data.isBranchStart = true;
      child.data.branchIndex = index + 1;
      child.data.branchCount = parent.children.length;
      child.data.segmentEndId = last(getSegment(child.id, byId))?.id;
    });
  }
  return nodes;
};

/** Nodes from `startId` down to the next fork (inclusive) or the leaf. */
export const getSegment = (startId: string, byId: Map<string, ClaudeNode>): ClaudeNode[] => {
  const segment: ClaudeNode[] = [];
  let current = byId.get(startId);
  const seen = new Set<string>();
  while (current && !seen.has(current.id)) {
    seen.add(current.id);
    segment.push(current);
    if (current.children.length !== 1) break;
    current = byId.get(current.children[0]);
  }
  return segment;
};

/** Message ids from the first message down to `leafId`, in order: the branch claude.ai shows for that leaf. */
export const pathTo = (leafId: string, nodes: ClaudeNode[]): string[] => {
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const path: string[] = [];
  const seen = new Set<string>();
  let current = byId.get(leafId);
  while (current && current.id !== 'root' && !seen.has(current.id)) {
    seen.add(current.id);
    path.unshift(current.id);
    current = current.parent ? byId.get(current.parent) : undefined;
  }
  return path;
};

/**
 * The last message of the branch through `nodeId`: below it, follows the newest
 * reply at every fork. Used as claude.ai's "current leaf" when jumping there.
 */
export const branchLeaf = (nodeId: string, nodes: ClaudeNode[]): string => {
  const byId = new Map(nodes.map((node) => [node.id, node]));
  let current = byId.get(nodeId);
  const seen = new Set<string>();
  while (current && !seen.has(current.id)) {
    seen.add(current.id);
    const children = childNodes(current, byId);
    if (!children.length) break;
    current = children.reduce((newest, child) =>
      (child.data.timestamp || 0) >= (newest.data.timestamp || 0) ? child : newest
    );
  }
  return current?.id || nodeId;
};

/** One node of the map: a branch from its start to the next fork or the leaf. */
export interface Segment {
  /** Id of the start node */
  id: string;
  nodes: ClaudeNode[];
  /** Segment that ends in the fork this one starts from (null at the top) */
  parentId: string | null;
  startNode: ClaudeNode;
  endNode: ClaudeNode;
  /** The shared start before the first fork */
  isTrunk: boolean;
  /** On the branch that is open in claude.ai */
  isActive: boolean;
  /** Contains the last open message */
  isCurrent: boolean;
  /** Set when the segment ends in a fork */
  forkKind?: ForkKind;
}

/**
 * The conversation as segments, each running to the next fork. The first one
 * is the shared start from the root's child to the first fork; if the root
 * itself has several children, there is none and those branches are the roots.
 * Order: depth-first, siblings in claude.ai order.
 */
export const buildSegments = (nodes: ClaudeNode[]): Segment[] => {
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const segments: Segment[] = [];
  const seen = new Set<string>();

  const visit = (start: ClaudeNode, parentId: string | null, isTrunk: boolean) => {
    if (seen.has(start.id)) return;
    seen.add(start.id);
    const segmentNodes = getSegment(start.id, byId);
    const endNode = last(segmentNodes) || start;
    const children = childNodes(endNode, byId);
    const forks = children.length > 1;
    segments.push({
      id: start.id,
      nodes: segmentNodes,
      parentId,
      startNode: start,
      endNode,
      isTrunk,
      isActive: !start.data.hidden,
      isCurrent: segmentNodes.some((node) => Boolean(node.data.isCurrent)),
      forkKind: forks ? forkKindOf(children) : undefined,
    });
    if (forks) children.forEach((child) => visit(child, start.id, false));
  };

  const root = byId.get('root');
  if (!root) return segments;
  const first = childNodes(root, byId);
  if (first.length === 1) visit(first[0], null, true);
  else first.forEach((child) => visit(child, null, false));
  return segments;
};

export const SEGMENT_WIDTH = 190;
export const SEGMENT_COLLAPSED_HEIGHT = 124;
export const SEGMENT_EXPANDED_BASE = 107;
export const SEGMENT_MESSAGE_HEIGHT = 60;

export const segmentHeight = (segment: Segment, expanded: boolean) =>
  expanded ? SEGMENT_EXPANDED_BASE + SEGMENT_MESSAGE_HEIGHT * segment.nodes.length : SEGMENT_COLLAPSED_HEIGHT;

/** Top-left corner and size of a segment node */
export interface SegmentBox {
  id: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

/**
 * Positions of the segment nodes, top to bottom with dagre. `heights` holds
 * measured node heights; segments without one get their minimum height.
 */
export const layoutSegments = (
  segments: Segment[],
  expandedIds: Set<string>,
  heights?: Map<string, number>
): SegmentBox[] => {
  const graph = new dagre.graphlib.Graph();
  graph.setGraph({ rankdir: 'TB', nodesep: 18, ranksep: 64 });
  graph.setDefaultEdgeLabel(() => ({}));
  segments.forEach((segment) =>
    graph.setNode(segment.id, {
      width: SEGMENT_WIDTH,
      height: heights?.get(segment.id) ?? segmentHeight(segment, expandedIds.has(segment.id)),
    })
  );
  segments.forEach((segment) => {
    if (segment.parentId) graph.setEdge(segment.parentId, segment.id);
  });
  dagre.layout(graph);

  // dagre centres the nodes of a row on one line. Align them at the top
  // instead, so an open node grows downwards and its neighbours stay level.
  const rowHeight = new Map<number, number>();
  segments.forEach((segment) => {
    const { y, height } = graph.node(segment.id);
    rowHeight.set(y, Math.max(rowHeight.get(y) || 0, height));
  });
  return segments.map((segment) => {
    const { x, y, width, height } = graph.node(segment.id);
    return { id: segment.id, x: x - width / 2, y: y - (rowHeight.get(y) || height) / 2, width, height };
  });
};

/** Ids from the given leaf up to the root: the branch claude.ai currently shows. */
export const getActivePath = (nodes: ClaudeNode[], leafId?: string | null): Set<string> => {
  const path = new Set<string>();
  if (!leafId) return path;
  const byId = new Map(nodes.map((node) => [node.id, node]));
  let current = byId.get(leafId);
  while (current && !path.has(current.id)) {
    path.add(current.id);
    current = current.parent ? byId.get(current.parent) : undefined;
  }
  return path;
};

/** Copies stored notes/summaries onto the node data. */
export const applyBranchMeta = (nodes: ClaudeNode[], metaMap: BranchMetaMap, busy: Set<string>): ClaudeNode[] =>
  nodes.map((node) => {
    if (!node.data?.isBranchStart) return node;
    const meta = metaMap[node.id];
    const stale = Boolean(meta?.aiSummary && meta.aiSegmentEnd && meta.aiSegmentEnd !== node.data.segmentEndId);
    return {
      ...node,
      data: { ...node.data, branchMeta: meta, branchStale: stale, summarizing: busy.has(node.id) },
    };
  });

/** Branch starts that have no AI summary yet or whose branch has grown since. */
export const branchesNeedingSummary = (nodes: ClaudeNode[], metaMap: BranchMetaMap): ClaudeNode[] =>
  nodes.filter((node) => {
    if (!node.data?.isBranchStart) return false;
    const meta = metaMap[node.id];
    if (meta?.note) return false; // your own note is shown instead
    return !meta?.aiSummary || meta.aiSegmentEnd !== node.data.segmentEndId;
  });

// ---------------------------------------------------------------------------
// Prompt for the AI note
// ---------------------------------------------------------------------------

const MAX_PARENT_CHARS = 1200;
const MAX_SIBLING_CHARS = 300;
const MAX_MESSAGE_CHARS = 1500;
const MAX_BRANCH_CHARS = 6000;

const clip = (text: string, max: number) =>
  text.length > max ? `${text.slice(0, max)} […]` : text;

const speaker = (node: ClaudeNode) => (node.data.role === 'assistant' ? 'Claude' : 'User');

export interface SummaryLanguage {
  /** Write the note in the language the user writes in within the branch */
  fromChat: boolean;
  /** Fixed language when `fromChat` is off, otherwise used when the branch's language is unclear */
  fallback: string;
}

// The prompt is in English (with English tags and labels) so it does not pull
// the note towards one language; the language rule alone decides it.
// A regenerated response without follow-up has no user message in the branch;
// then the user's message it answers (the context before the fork) counts.
const languageRule = ({ fromChat, fallback }: SummaryLanguage, branchHasUserMessage: boolean) => {
  if (!fromChat) return `Write the note in ${fallback}.`;
  const source = branchHasUserMessage
    ? 'Write the note in the language the user writes in within <this_branch>.'
    : '<this_branch> contains no user message, so write the note in the language of the ' +
      "user's message in <context_before_fork>.";
  return `${source} If that is unclear (for example only code, or mixed languages), use ${fallback}.`;
};

export const buildSummaryPrompt = (
  startId: string,
  nodes: ClaudeNode[],
  metaMap: BranchMetaMap,
  language: SummaryLanguage
): { system: string; prompt: string; segmentEndId: string } => {
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const start = byId.get(startId);
  if (!start) throw new Error('Branch not found');

  const parent = start.parent ? byId.get(start.parent) : undefined;
  const segment = getSegment(startId, byId);

  const context =
    parent && parent.id !== 'root'
      ? `[${speaker(parent)}]: ${clip(parent.data.text, MAX_PARENT_CHARS)}`
      : '(start of the conversation)';

  const siblings = (parent?.children || [])
    .filter((id) => id !== startId)
    .map((id) => byId.get(id))
    .filter((node): node is ClaudeNode => Boolean(node))
    .map((node) => {
      const known = metaMap[node.id]?.note || metaMap[node.id]?.aiSummary;
      return `- Branch ${node.data.branchIndex}: ${clip(node.data.text, MAX_SIBLING_CHARS)}${known ? ` (note: ${known})` : ''}`;
    });

  // Keep the start of the branch and its latest message, drop the middle if too long
  const lines: string[] = [];
  let used = 0;
  let skipped = 0;
  segment.forEach((node, index) => {
    const line = `[${speaker(node)}]: ${clip(node.data.text, MAX_MESSAGE_CHARS)}`;
    const isLast = index === segment.length - 1;
    if (used + line.length <= MAX_BRANCH_CHARS || index === 0 || isLast) {
      if (skipped && isLast) lines.push(`[… ${skipped} more messages …]`);
      lines.push(line);
      used += line.length;
    } else {
      skipped++;
    }
  });

  const kind = start.data.role === 'assistant' ? 'regenerated response' : 'edited message';

  const system =
    'You label branches in a branching chat history. A branch is created when the user ' +
    'edits an earlier message or regenerates a response. ' +
    'Reply with nothing but a note of at most 12 words: ' +
    'what this branch is about and what sets it apart from the other branches at the same point. ' +
    `${languageRule(language, segment.some((node) => node.data.role !== 'assistant'))} ` +
    'No preamble, no quotation marks, no full stop at the end.';

  const prompt = [
    '<context_before_fork>',
    context,
    '</context_before_fork>',
    '<other_branches>',
    siblings.join('\n') || '(none)',
    '</other_branches>',
    `<this_branch kind="${kind}" number="${start.data.branchIndex}/${start.data.branchCount}">`,
    lines.join('\n\n'),
    '</this_branch>',
  ].join('\n');

  return { system, prompt, segmentEndId: last(segment)?.id || startId };
};

export type { BranchMeta };
