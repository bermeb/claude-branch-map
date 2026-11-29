import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ReactFlow, Controls, Background, BackgroundVariant, Edge, NodeChange, NodeTypes, useNodesState } from '@xyflow/react';
import { ContextMenu } from './ContextMenu';
import { LoadingSpinner, ErrorState } from "./LoadingStates";
import { useConversationTree } from '../hooks/useConversationTree';
import { checkNodesClaude, createClaudeContextMenuHandler } from '../utils/conversationTreeHandlers';
import { createClaudeNodesInOrder } from '../utils/claudeNodeCreation';
import { ExportButtonClaude } from './ExportButtonClaude';
import { CopyButton } from './CopyButton';
import { OpenCloseChevron, SegmentFlowNode, SegmentMenu, SegmentNode } from './SegmentNode';
import { SearchBar } from './SearchBar';
import { PathView } from './PathView';
import { useExpandedSegments } from '../hooks/useExpandedSegments';
import { BranchSheet } from './BranchSheet';
import { RefreshIcon, SearchIcon, SparkleIcon } from './icons';
import { ClaudeConversation, ClaudeNode, BranchMeta, BranchMetaMap } from '../types/interfaces';
import { calculateStepsClaude } from '../utils/nodeNavigationClaude';
import {
  applyBranchMeta,
  branchesNeedingSummary,
  branchLeaf,
  buildSegments,
  pathTo,
  buildSummaryPrompt,
  layoutSegments,
  segmentHeight,
  subtreeSize,
  SummaryLanguage,
} from '../utils/branches';
import { loadBranchMeta, saveBranchMeta } from '../utils/branchStore';
import '@xyflow/react/dist/style.css';

const nodeTypes: NodeTypes = {
  segment: SegmentNode,
};

const MAP_ZOOM = 1.2;

const heightKey = (segmentId: string, expanded: boolean) => `${segmentId}:${expanded ? 'open' : 'closed'}`;

const SUMMARY_LANGUAGE: SummaryLanguage = {
  fromChat: __SUMMARY_LANGUAGE_FROM_CHAT__,
  fallback: __SUMMARY_LANGUAGE__ || 'English',
};
const PARALLEL_SUMMARIES = 3;
const VIEW_KEY = 'branchmap:view';

// Without claude.ai's confirmation of its own switch, the page shows a switched
// branch only once claude.ai's timeline has it: after minutes, sometimes much
// longer. Check often during the first minute, then less often (every check
// loads the whole chat), and stop waiting after this long
const TIMELINE_POLL_MS = 5_000;
const TIMELINE_POLL_SLOW_MS = 30_000;
const TIMELINE_FAST_FOR_MS = 60_000;
const TIMELINE_WAIT_MS = 8 * 60_000;
// Then the open page switches by itself (its timeline stream reconnects at
// least every 40 s); after this long without that, the tab is reloaded
const PAGE_POLL_MS = 1_000;
const PAGE_FOLLOW_MS = 45_000;
const PAGE_FOLLOW_FRESH_MS = 3_000; // the timeline had the branch at once: the page chose another one
const PAGE_FOLLOW_CONFIRMED_MS = 10_000; // after claude.ai confirmed its own switch (about 2 s in tests)
// How long the page may show another branch while scrolling: after a reload,
// claude.ai first paints its stored copy of the chat, then the server's
const SCROLL_GRACE_MS = 1_500;
const SCROLL_GRACE_AFTER_RELOAD_MS = 10_000;

const count = (n: number, singular: string, plural: string) => `${n} ${n === 1 ? singular : plural}`;
const minutesAndSeconds = (ms: number) => {
  const seconds = Math.max(0, Math.round(ms / 1000));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
};

type View = 'path' | 'map';

const ConversationTree = () => {
  const {
    nodes,
    setNodes,
    edges,
    setEdges,
    conversationData,
    setConversationData,
    isLoading,
    setIsLoading,
    menu,
    setMenu,
    ref,
    reactFlowInstance,
  } = useConversationTree();

  const [view, setView] = useState<View>('path');
  const [showSearch, setShowSearch] = useState(false);
  const [lastActiveChildMap, setLastActiveChildMap] = useState<Record<string, string>>({});
  const [loadError, setLoadError] = useState<string | null>(null);
  const [loadedAt, setLoadedAt] = useState<number | null>(null);

  // --- branch notes ---
  const [metaMap, setMetaMap] = useState<BranchMetaMap>({});
  const [busy, setBusy] = useState<Set<string>>(new Set());
  const [bulkProgress, setBulkProgress] = useState<{ done: number; total: number } | null>(null);
  // A notice: text that hides itself after a while, or one that stays until closed
  const [notice, setNotice] = useState<string | { text: string; sticky: true } | null>(null);
  const noticeText = typeof notice === 'string' ? notice : notice?.text;
  const [waitingSince, setWaitingSince] = useState<number | null>(null); // a jump waits for claude.ai
  const [clock, setClock] = useState(() => Date.now());
  const jumpRun = useRef(0); // the newest jump; older ones stop
  const [hasApiKey, setHasApiKey] = useState(true);
  const [sheetNodeId, setSheetNodeId] = useState<string | null>(null);
  const metaMapRef = useRef<BranchMetaMap>({});
  metaMapRef.current = metaMap;

  // --- map tab ---
  const [flowNodes, setFlowNodes, onFlowNodesChange] = useNodesState<SegmentFlowNode>([]);
  const [segmentMenu, setSegmentMenu] = useState<{ segmentId: string; x: number; y: number } | null>(null);
  const [flowReady, setFlowReady] = useState(false);
  const [focusSegmentId, setFocusSegmentId] = useState<string | null>(null);
  const [measuredHeights, setMeasuredHeights] = useState<Map<string, number>>(new Map());
  const centeredFor = useRef<string | null>(null); // chat the map was last centred for

  const conversation = conversationData as ClaudeConversation | null;
  const conversationId = conversation?.uuid;
  const expandedSegments = useExpandedSegments(conversationId);

  useEffect(() => {
    chrome.runtime.sendMessage({ action: 'getApiStatus' })
      .then((response) => setHasApiKey(Boolean(response?.hasKey)))
      .catch(() => setHasApiKey(false));
    chrome.storage.local.get(VIEW_KEY)
      .then((result) => { if (result[VIEW_KEY] === 'map') setView('map'); })
      .catch(() => undefined);
  }, []);

  const changeView = (next: View) => {
    setView(next);
    setMenu(null);
    setSegmentMenu(null);
    if (next !== 'map') {
      setFlowReady(false);
      centeredFor.current = null;
    }
    chrome.storage.local.set({ [VIEW_KEY]: next }).catch(() => undefined);
  };

  useEffect(() => {
    if (!conversation) return;
    createClaudeNodesInOrder(conversation, checkNodesClaude)
      .then(({ nodes: newNodes, edges: newEdges }) => {
        setNodes(newNodes as any);
        setEdges(newEdges as any);
        setIsLoading(false);
      })
      .catch(error => {
        setIsLoading(false);
        console.error("Error creating nodes:", error);
      });
  }, [conversationData]);

  useEffect(() => {
    if (!conversationId) return;
    loadBranchMeta(conversationId).then(setMetaMap).catch(console.error);
  }, [conversationId]);

  useEffect(() => {
    handleRefresh();
  }, []);

  const handleRefresh = useCallback(async () => {
    setIsLoading(true);
    setLoadError(null);
    try {
      const response = await chrome.runtime.sendMessage({ action: "fetchConversationHistory" });
      if (response?.success) {
        setConversationData(response.data);
        setLoadedAt(Date.now());
      } else {
        setLoadError(response?.error || 'Unknown error');
      }
    } catch (error: any) {
      setLoadError(error?.message || String(error));
    } finally {
      setIsLoading(false);
    }
  }, []);

  const refreshQuietly = useCallback(async (): Promise<ClaudeConversation> => {
    const response = await chrome.runtime.sendMessage({ action: 'fetchConversationHistory' });
    if (!response?.success) throw new Error(response?.error || 'Reload failed');
    setConversationData(response.data);
    setLoadedAt(Date.now());
    return response.data;
  }, []);

  const updateNodesVisibility = useCallback(async () => {
    try {
      await refreshQuietly();
    } catch (error) {
      console.error('Reload after a change failed:', error);
    }
  }, [refreshQuietly]);

  const handleNodeClick = useCallback((messageId: string) => {
    setMenu(null);

    const parentEdge = (edges as any[]).find(edge => edge.target === messageId);
    if (parentEdge) {
      setLastActiveChildMap(prev => ({ ...prev, [parentEdge.source]: messageId }));
    }

    const steps = calculateStepsClaude(nodes as ClaudeNode[], messageId, lastActiveChildMap);
    setTimeout(async () => {
      await updateNodesVisibility();
    }, 100);
    return steps;
  }, [nodes, lastActiveChildMap, edges, updateNodesVisibility]);

  // Switch claude.ai to the branch that contains this message and scroll to it.
  // A message on another branch is opened with claude.ai's own action for the
  // current leaf: the open page then follows within seconds, or claude.ai
  // refuses it for this chat (nothing changes then). Without an answer, the
  // switch is stored through the REST endpoint alone; claude.ai's page follows
  // a timeline that has the new leaf only minutes later, sometimes much later
  // (reloading earlier shows the old branch). In every case the open page
  // switches by itself, and the tab is reloaded only if it does not.
  const switchToBranch = useCallback(async (nodeId: string) => {
    const all = nodes as ClaudeNode[];
    const target = all.find(node => node.id === nodeId);
    if (!target || !conversationId) return;
    setMenu(null);
    const run = ++jumpRun.current;
    const current = () => jumpRun.current === run;
    const pause = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
    setWaitingSince(null);

    // Waits until claude.ai's page shows `leaf`: first until claude.ai's
    // timeline has it, then until the open page has switched by itself, else
    // reloads the tab. `previousLeaf`: the branch the page showed before;
    // `confirmed`: claude.ai confirmed its own switch, so the page gets longer
    // to follow before a reload. 'shown' or 'reloaded'; false if the jump ends
    // here (stopped, tab left, waited too long).
    const showOnPage = async (leaf: string, tabId?: number, previousLeaf?: string, confirmed = false): Promise<'shown' | 'reloaded' | false> => {
      const since = Date.now();
      const left = () => {
        setWaitingSince(null);
        setNotice('Jump stopped: the claude.ai tab no longer shows this chat.');
        return false as const;
      };

      // What the page shows now: 'target', 'other', 'unknown' or 'gone'
      const pathIds = pathTo(leaf, all);
      const previousIds = previousLeaf ? pathTo(previousLeaf, all) : [];
      const askPage = async (): Promise<string> => {
        const page = await chrome.runtime.sendMessage({ action: 'pageBranchClaude', pathIds, previousIds, tabId, conversationId });
        if (!page?.success) throw new Error(page?.error || 'claude.ai did not answer');
        return page.shows;
      };

      // 1. claude.ai's timeline, every 5 s and after the first minute every
      // 30 s; meanwhile the page, every second (it switches by itself as soon
      // as its timeline has the branch)
      let staleLeaf: string | null = null;
      let timelineReadable = true;
      for (let nextTimeline = 0; ; ) {
        if (Date.now() >= nextTimeline) {
          const answer = await chrome.runtime.sendMessage({ action: 'timelineLeafClaude', tabId, conversationId });
          if (!current()) return false;
          if (!answer?.success) throw new Error(answer?.error || 'claude.ai did not answer');
          if (answer.gone) return left();
          if (answer.leaf === null) {
            // Cannot tell what the page will show: reload and see
            console.warn('claude.ai timeline not readable:', answer.reason);
            timelineReadable = false;
            break;
          }
          if (answer.leaf === leaf) break;
          if (staleLeaf === null) staleLeaf = answer.leaf;
          else if (answer.leaf !== staleLeaf) throw new Error('the branch was changed on claude.ai in the meantime.');
          if (Date.now() - since > TIMELINE_WAIT_MS) {
            // Not an error: the switch is saved and the page follows later.
            // Stays until closed, so it can be read in full
            setWaitingSince(null);
            setNotice({
              text: `The switch is saved, but claude.ai's page still shows the previous branch after ${TIMELINE_WAIT_MS / 60_000} minutes. claude.ai cannot be made to switch sooner: its page follows by itself once claude.ai's server catches up, which sometimes takes much longer. Jump again then to go to the message.`,
              sticky: true,
            });
            return false;
          }
          setWaitingSince(since);
          nextTimeline = Date.now() + (Date.now() - since < TIMELINE_FAST_FOR_MS ? TIMELINE_POLL_MS : TIMELINE_POLL_SLOW_MS);
        } else {
          const shows = await askPage();
          if (!current()) return false;
          if (shows === 'gone') return left();
          if (shows === 'target') {
            setWaitingSince(null);
            return 'shown';
          }
        }
        await pause(PAGE_POLL_MS);
        if (!current()) return false;
      }

      // 2. The open page switches by itself once its timeline has the branch
      if (timelineReadable) {
        const followFor = staleLeaf !== null ? PAGE_FOLLOW_MS : confirmed ? PAGE_FOLLOW_CONFIRMED_MS : PAGE_FOLLOW_FRESH_MS;
        for (const followSince = Date.now(); ; ) {
          const shows = await askPage();
          if (!current()) return false;
          if (shows === 'gone') return left();
          if (shows !== 'other') {
            setWaitingSince(null);
            return 'shown';
          }
          if (Date.now() - followSince > followFor) break;
          if (staleLeaf !== null) setWaitingSince(since);
          await pause(PAGE_POLL_MS);
          if (!current()) return false;
        }
      }

      // 3. Reload: the page loads the branch from the timeline
      setWaitingSince(null);
      const reloaded = await chrome.runtime.sendMessage({ action: 'reloadClaudeTab', tabId, conversationId });
      if (!reloaded?.success) throw new Error(reloaded?.error || 'Reload failed');
      if (!current()) return false;
      return reloaded.gone ? left() : 'reloaded';
    };

    const previousLeaf = conversation?.current_leaf_message_uuid || undefined;

    // claude.ai's own switch to `leaf`. Returns null when the jump ends here
    // (claude.ai refused, or another jump started), else whether claude.ai
    // confirmed the switch and the tab it was sent to. `shownLeaf`: claude.ai
    // refused, but its page already shows the target on this leaf's branch
    const ownSwitch = async (leaf: string): Promise<{ confirmed: boolean; tabId: number; shownLeaf?: string } | null> => {
      const applied = await chrome.runtime.sendMessage({ action: 'applyLeafClaude', leafId: leaf, conversationId });
      if (!current()) return null;
      if (!applied?.success) throw new Error(applied?.error || 'claude.ai did not answer');
      if (applied.outcome === 'refused') {
        console.warn('claude.ai refused the switch:', applied.reason);
        // claude.ai keeps this chat on the branch its page shows. If the panel
        // has another one open (stored by an earlier jump), store the page's
        // branch, so that the panel and the page agree again
        let aligned = false;
        const page = await chrome.runtime.sendMessage({ action: 'timelineLeafClaude', tabId: applied.tabId, conversationId });
        if (!current()) return null;
        if (page?.success && page.leaf && page.leaf !== previousLeaf) {
          const stored = await chrome.runtime.sendMessage({ action: 'setCurrentLeafClaude', leafId: page.leaf, tabId: applied.tabId, conversationId });
          if (!current()) return null;
          aligned = Boolean(stored?.completed);
          if (aligned) await refreshQuietly().catch(() => null);
          else console.warn('Storing the page\'s branch failed:', stored?.error);
          if (!current()) return null;
          if (aligned && pathTo(page.leaf, all).includes(nodeId)) {
            return { confirmed: true, tabId: applied.tabId, shownLeaf: page.leaf };
          }
        }
        if (!current()) return null;
        setNotice({
          text: `Could not jump: claude.ai does not allow switching branches in this chat (it answered "${applied.reason}"). ${aligned ? 'The panel now shows the branch claude.ai\'s page shows.' : 'Nothing was changed.'}`,
          sticky: true,
        });
        return null;
      }
      if (applied.outcome === 'applied') console.info('claude.ai switched the branch itself');
      else console.warn('claude.ai did not confirm the switch, waiting for its page:', applied.reason);
      return { confirmed: applied.outcome === 'applied', tabId: applied.tabId };
    };

    let switchedTo: string | null = null;
    try {
      const onOpenBranch = !target.data.hidden;
      let leafId = onOpenBranch && previousLeaf ? previousLeaf : branchLeaf(nodeId, all);
      let tabId: number | undefined;
      let shown: 'shown' | 'reloaded' | false = 'shown';
      const own = onOpenBranch ? null : await ownSwitch(leafId);
      if (!onOpenBranch && !own) return;
      if (own?.shownLeaf) {
        // The panel now has the page's branch, which holds the target
        leafId = own.shownLeaf;
        tabId = own.tabId;
      } else if (own) {
        const switched = await chrome.runtime.sendMessage({ action: 'setCurrentLeafClaude', leafId, tabId: own.tabId, conversationId });
        if (!current()) return;
        if (!switched?.completed) {
          // After claude.ai's own switch the page follows anyway
          if (!own.confirmed) throw new Error(switched?.error || 'Switch failed');
          console.warn('Storing the switch failed:', switched?.error);
        }
        switchedTo = leafId;
        tabId = own.tabId;
        await refreshQuietly(); // the panel shows the new branch at once
        shown = await showOnPage(leafId, tabId, previousLeaf, own.confirmed);
        if (!shown) return;
      }
      const scroll = (after: 'shown' | 'reloaded') => chrome.runtime.sendMessage({
        action: 'goToTargetClaude',
        messageId: nodeId,
        pathIds: pathTo(leafId, all), // read at each call: leafId may change below
        tabId,
        conversationId,
        graceMs: after === 'reloaded' ? SCROLL_GRACE_AFTER_RELOAD_MS : SCROLL_GRACE_MS,
        role: target.data.role,
      });
      let scrolled = await scroll(shown);
      // The page shows another branch than the panel's open one (e.g. after a
      // jump whose wait was stopped): switch the page as above, then try again
      if (onOpenBranch && !scrolled?.success && String(scrolled?.error).includes('another branch')) {
        const again = await ownSwitch(leafId);
        if (!again) return;
        tabId = again.tabId;
        if (again.shownLeaf) leafId = again.shownLeaf;
        else {
          shown = await showOnPage(leafId, tabId, undefined, again.confirmed);
          if (!shown) return;
        }
        scrolled = await scroll(shown);
      }
      if (!current()) return;
      if (!scrolled?.success) throw new Error(scrolled?.error || 'the message was not found on the page');
    } catch (error: any) {
      if (!current()) return;
      setWaitingSince(null);
      const reason = String(error?.message || error);
      let message = reason;
      const latest = switchedTo ? await refreshQuietly().catch(() => null) : null;
      // The page shows another branch than the one just set: ask claude.ai why
      if (switchedTo && reason.includes('another branch')) {
        const detail = reason.match(/\(([^)]*)\)\s*$/)?.[1];
        message = (latest?.current_leaf_message_uuid === switchedTo
          ? 'claude.ai saved the switch, but its page still shows the previous branch. It follows by itself once claude.ai\'s server catches up, often within minutes, sometimes much later; then jump again.'
          : 'claude.ai switched back to the previous branch.') + (detail ? ` (${detail})` : '');
      }
      console.warn('Jump failed:', reason, { message: nodeId, role: target.data.role });
      // Stays until closed, so it can be read and copied
      setNotice({ text: `Could not jump: ${message}`, sticky: true });
    }
  }, [nodes, conversation, conversationId, refreshQuietly, setMenu]);

  // The jump keeps the switch on claude.ai, it only stops waiting for the page
  const stopWaiting = useCallback(() => {
    jumpRun.current++;
    setWaitingSince(null);
    setNotice('Stopped waiting. The switch is saved: claude.ai\'s page follows by itself once claude.ai\'s server catches up.');
  }, []);

  useEffect(() => {
    if (waitingSince === null) return;
    setClock(Date.now());
    const timer = setInterval(() => setClock(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [waitingSince]);

  // A jump still running when the panel closes stops
  useEffect(() => () => { jumpRun.current++; }, []);

  // ---------------------------------------------------------------------------
  // Branch notes & AI summaries
  // ---------------------------------------------------------------------------

  const saveMeta = useCallback(async (nodeId: string, patch: Partial<BranchMeta>) => {
    if (!conversationId) return;
    const next = await saveBranchMeta(conversationId, nodeId, patch);
    setMetaMap(next);
  }, [conversationId]);

  const summarize = useCallback(async (nodeId: string) => {
    if (!conversationId) return;
    setBusy(prev => new Set(prev).add(nodeId));
    try {
      const { system, prompt, segmentEndId } = buildSummaryPrompt(
        nodeId, nodes as ClaudeNode[], metaMapRef.current, SUMMARY_LANGUAGE
      );
      const response = await chrome.runtime.sendMessage({ action: 'summarizeBranch', system, prompt });
      if (!response?.success) throw new Error(response?.error || 'Summary failed');
      const next = await saveBranchMeta(conversationId, nodeId, {
        aiSummary: response.summary,
        aiSegmentEnd: segmentEndId,
        aiUpdatedAt: Date.now(),
      });
      setMetaMap(next);
    } catch (error: any) {
      setNotice(`AI note failed: ${error?.message || error}`);
    } finally {
      setBusy(prev => {
        const next = new Set(prev);
        next.delete(nodeId);
        return next;
      });
    }
  }, [conversationId, nodes]);

  const missingNotes = useMemo(
    () => branchesNeedingSummary(nodes as ClaudeNode[], metaMap).length,
    [nodes, metaMap]
  );

  const summarizeAll = useCallback(async () => {
    const todo = branchesNeedingSummary(nodes as ClaudeNode[], metaMapRef.current).map(node => node.id);
    if (!todo.length) {
      setNotice('All branches already have an up-to-date note.');
      return;
    }
    setBulkProgress({ done: 0, total: todo.length });
    let done = 0;
    const queue = [...todo];
    const worker = async () => {
      while (queue.length) {
        const id = queue.shift()!;
        await summarize(id);
        done++;
        setBulkProgress({ done, total: todo.length });
      }
    };
    await Promise.all(Array.from({ length: Math.min(PARALLEL_SUMMARIES, todo.length) }, worker));
    setBulkProgress(null);
  }, [nodes, summarize]);

  // Nodes with notes applied; the last open message is marked as current
  const displayNodes = useMemo(() => {
    const withMeta = applyBranchMeta(nodes as ClaudeNode[], metaMap, busy);
    const byId = new Map(withMeta.map(node => [node.id, node]));
    return withMeta.map(node => {
      const visible = node.id !== 'root' && !node.data.hidden;
      const hasVisibleChild = node.children.some(id => byId.get(id) && !byId.get(id)!.data.hidden);
      const isCurrent = visible && !hasVisibleChild;
      return isCurrent === Boolean(node.data.isCurrent) ? node : { ...node, data: { ...node.data, isCurrent } };
    });
  }, [nodes, metaMap, busy]);

  const nodeById = useMemo(() => new Map(displayNodes.map(node => [node.id, node])), [displayNodes]);

  const stats = useMemo(() => ({
    forks: displayNodes.filter(node => node.children.length > 1).length,
    branches: displayNodes.filter(node => node.data?.isBranchStart).length,
    messages: displayNodes.length - 1,
  }), [displayNodes]);

  // ---------------------------------------------------------------------------
  // Map tab: segments (one node per branch up to the next fork)
  // ---------------------------------------------------------------------------

  const segments = useMemo(() => buildSegments(displayNodes), [displayNodes]);
  const segmentById = useMemo(() => new Map(segments.map(segment => [segment.id, segment])), [segments]);
  // Heights React Flow measured for the nodes as they are open or closed right now
  const currentHeights = useMemo(() => {
    const heights = new Map<string, number>();
    segments.forEach(segment => {
      const height = measuredHeights.get(heightKey(segment.id, expandedSegments.expanded.has(segment.id)));
      if (height) heights.set(segment.id, height);
    });
    return heights;
  }, [segments, expandedSegments.expanded, measuredHeights]);
  const allMeasured = currentHeights.size === segments.length;

  const segmentBoxes = useMemo(
    () => new Map(layoutSegments(segments, expandedSegments.expanded, currentHeights).map(box => [box.id, box])),
    [segments, expandedSegments.expanded, currentHeights]
  );
  const currentSegmentId = segments.find(segment => segment.isCurrent)?.id;
  const anyExpanded = segments.some(segment => expandedSegments.expanded.has(segment.id));

  // React Flow reports node sizes here; long notes make nodes taller than their
  // minimum height, so the layout is redone with what was measured
  const expandedRef = useRef(expandedSegments.expanded);
  expandedRef.current = expandedSegments.expanded;
  const onMapNodesChange = useCallback((changes: NodeChange<SegmentFlowNode>[]) => {
    onFlowNodesChange(changes);
    const sizes = changes.flatMap(change =>
      change.type === 'dimensions' && change.dimensions ? [{ id: change.id, height: change.dimensions.height }] : []
    );
    if (!sizes.length) return;
    setMeasuredHeights(previous => {
      let next: Map<string, number> | null = null;
      for (const { id, height } of sizes) {
        const key = heightKey(id, expandedRef.current.has(id));
        if (Math.abs((previous.get(key) ?? 0) - height) < 0.5) continue;
        next = next || new Map(previous);
        next.set(key, height);
      }
      return next || previous;
    });
  }, [onFlowNodesChange]);

  const closeMenus = useCallback(() => {
    setMenu(null);
    setSegmentMenu(null);
  }, [setMenu]);

  // Click on a segment node (outside its footer and messages): small branch menu
  const onSegmentClick = useCallback((event: React.MouseEvent, node: { id: string }) => {
    event.preventDefault();
    const pane = ref.current?.getBoundingClientRect();
    if (!pane) return;
    setMenu(null);
    setSegmentMenu({ segmentId: node.id, x: event.clientX - pane.left, y: event.clientY - pane.top });
  }, [ref, setMenu]);

  // Click on a message in an open segment: the message menu for exactly that message
  const openMessageMenu = (event: React.MouseEvent, nodeId: string) => {
    const node = nodeById.get(nodeId);
    if (!node) return;
    setSegmentMenu(null);
    createClaudeContextMenuHandler(ref as React.RefObject<HTMLDivElement>, setMenu, displayNodes)(event, node);
  };

  const toggleSegment = (segmentId: string) => {
    expandedSegments.toggle(segmentId);
    setFocusSegmentId(segmentId);
  };

  // The nodes get stable callbacks that call the latest handlers, so the node
  // list only changes when segments, layout or the open state change
  const handlers = useRef({ toggleSegment, openMessageMenu });
  handlers.current = { toggleSegment, openMessageMenu };
  const nodeCallbacks = useMemo(() => ({
    onToggle: (segmentId: string) => handlers.current.toggleSegment(segmentId),
    onMessageClick: (event: React.MouseEvent, nodeId: string) => handlers.current.openMessageMenu(event, nodeId),
  }), []);

  // Re-layout on every change, without fitView: the view stays where it is
  useEffect(() => {
    setFlowNodes(previous => {
      const before = new Map(previous.map(node => [node.id, node]));
      return segments.map((segment): SegmentFlowNode => {
        const box = segmentBoxes.get(segment.id)!;
        const expanded = expandedSegments.expanded.has(segment.id);
        return {
          ...before.get(segment.id), // keeps what React Flow measured
          id: segment.id,
          type: 'segment',
          position: { x: box.x, y: box.y },
          data: { segment, expanded, minHeight: segmentHeight(segment, expanded), ...nodeCallbacks },
        };
      });
    });
  }, [segments, segmentBoxes, expandedSegments.expanded, nodeCallbacks]);

  // Edges between segments; the open path is drawn last so it lies on top
  const flowEdges = useMemo<Edge[]>(() => segments
    .filter(segment => segment.parentId)
    .sort((a, b) => Number(a.isActive) - Number(b.isActive))
    .map(segment => ({
      id: `${segment.parentId}->${segment.id}`,
      source: segment.parentId!,
      target: segment.id,
      type: 'step',
      style: segment.isActive
        ? { stroke: '#B3532F', strokeWidth: 2.5 }
        : { stroke: '#A8A598', strokeWidth: 1.5, strokeDasharray: '6 4' },
    })), [segments]);

  const centerOnSegment = useCallback((segmentId: string, zoom?: number) => {
    const instance = reactFlowInstance.current;
    const box = segmentBoxes.get(segmentId);
    if (!instance || !box) return false;
    const z = zoom ?? instance.getZoom();
    const paneHeight = ref.current?.clientHeight || 600;
    // An open node can be taller than the panel: centre on its upper part
    const shownHeight = Math.min(box.height, paneHeight / z - 48);
    instance.setCenter(box.x + box.width / 2, box.y + shownHeight / 2, { zoom: z });
    return true;
  }, [segmentBoxes, ref, reactFlowInstance]);

  // When the map opens: centre on the branch that is open in claude.ai
  // (once all nodes are measured, so the layout no longer moves)
  useEffect(() => {
    if (view !== 'map' || !flowReady || !expandedSegments.ready || !allMeasured || !conversationId || !segments.length) return;
    if (centeredFor.current === conversationId) return;
    if (centerOnSegment(currentSegmentId || segments[0].id, MAP_ZOOM)) centeredFor.current = conversationId;
  }, [view, flowReady, expandedSegments.ready, allMeasured, conversationId, segments, currentSegmentId, centerOnSegment]);

  // After opening or closing a node: keep it in view (only move if it left the view).
  // Waits until the node has been measured in its new state.
  useEffect(() => {
    if (!focusSegmentId || !currentHeights.has(focusSegmentId)) return;
    setFocusSegmentId(null);
    const instance = reactFlowInstance.current;
    const box = segmentBoxes.get(focusSegmentId);
    const pane = ref.current;
    if (!instance || !box || !pane) return;
    const { x, y, zoom } = instance.getViewport();
    const left = box.x * zoom + x;
    const top = box.y * zoom + y;
    const headerBottom = top + Math.min(box.height, 90) * zoom;
    const inView = left >= 0 && left + box.width * zoom <= pane.clientWidth && top >= 0 && headerBottom <= pane.clientHeight;
    if (!inView) centerOnSegment(focusSegmentId);
  }, [focusSegmentId, currentHeights, segmentBoxes, centerOnSegment, ref, reactFlowInstance]);

  const openSegmentMenu = segmentMenu ? segmentById.get(segmentMenu.segmentId) : undefined;

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key === 'k') {
        e.preventDefault();
        setShowSearch(true);
      }
    };
    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, []);

  useEffect(() => {
    if (typeof notice !== 'string') return;
    const timer = setTimeout(() => setNotice(null), Math.max(6000, notice.length * 70));
    return () => clearTimeout(timer);
  }, [notice]);

  if (isLoading) return <LoadingSpinner />;
  if (!conversationData) return <ErrorState message={loadError} onRetry={handleRefresh} />;

  const sheetNode = sheetNodeId ? nodeById.get(sheetNodeId) : undefined;
  const iconButton = "w-9 h-9 rounded-lg border border-[#E8E6DC] bg-white text-[#3D3D3A] flex items-center justify-center hover:bg-[#F0EEE6]";
  const treeButton = "h-9 px-2.5 rounded-[9px] border border-[#E8E6DC] bg-white text-[12.5px] font-semibold text-[#3D3D3A] flex items-center gap-1.5 whitespace-nowrap hover:bg-[#F0EEE6]";
  const notesLabel = bulkProgress
    ? `${bulkProgress.done}/${bulkProgress.total} …`
    : missingNotes === 0
      ? 'Notes up to date'
      : `${count(missingNotes, 'note', 'notes')} missing`;
  const notesShortLabel = bulkProgress
    ? `${bulkProgress.done}/${bulkProgress.total}`
    : missingNotes === 0
      ? 'Notes ✓'
      : count(missingNotes, 'note', 'notes');

  return (
    <div className="w-full h-full flex flex-col bg-[#FAF9F5] text-[#141413] relative">
      <header className="px-4 pt-4 pb-3 border-b border-[#E8E6DC] flex flex-col gap-3 shrink-0">
        <div className="flex items-start justify-between gap-3">
          <div className="flex flex-col gap-0.5 min-w-0">
            <h1 className="m-0 text-base font-semibold leading-snug truncate">{conversation?.name || 'Chat'}</h1>
            <p className="m-0 text-xs text-[#5E5D59]">
              {count(stats.forks, 'fork', 'forks')} · {count(stats.branches, 'branch', 'branches')} · {count(stats.messages, 'message', 'messages')}
            </p>
          </div>
          <div className="flex gap-1 shrink-0">
            <button onClick={() => setShowSearch(true)} className={iconButton} aria-label="Search" title="Search (Ctrl/⌘+K)">
              <SearchIcon />
            </button>
            <button onClick={handleRefresh} className={iconButton} aria-label="Reload" title="Reload">
              <RefreshIcon />
            </button>
            <CopyButton nodes={nodes as any} onNodeClick={handleNodeClick} provider="claude" className={iconButton} />
            <ExportButtonClaude nodes={displayNodes} conversationData={conversationData} className={iconButton} />
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2">
          <div role="group" aria-label="View" className="flex bg-[#F0EEE6] rounded-[9px] p-[3px] gap-0.5">
            {(['path', 'map'] as View[]).map(option => (
              <button
                key={option}
                onClick={() => changeView(option)}
                aria-pressed={view === option}
                className={`h-[30px] px-3.5 rounded-[7px] text-[13px] ${
                  view === option ? 'bg-white font-semibold text-[#141413] shadow-sm' : 'font-medium text-[#5E5D59] hover:text-[#141413]'
                }`}
              >
                {option === 'path' ? 'Path' : 'Map'}
              </button>
            ))}
          </div>
          <div className="flex items-center gap-1.5">
            {/* The map also has the expand button, so the notes button is shorter there */}
            <button
              onClick={summarizeAll}
              disabled={!hasApiKey || Boolean(bulkProgress) || missingNotes === 0}
              title={hasApiKey ? `${notesLabel} – AI notes for all branches without an up-to-date note` : 'No API key in .env – see README'}
              className={`h-9 ${view === 'map' ? 'px-2.5' : 'px-3.5'} rounded-[9px] bg-[#B3532F] text-white text-[13px] font-semibold flex items-center gap-1.5 whitespace-nowrap hover:bg-[#9C4628] disabled:bg-[#E8E6DC] disabled:text-[#5E5D59]`}
            >
              <SparkleIcon size={15} />
              {view === 'map' ? notesShortLabel : notesLabel}
            </button>
            {view === 'map' && (
              <button
                onClick={() => expandedSegments.setAll(anyExpanded ? [] : segments.map(segment => segment.id))}
                aria-expanded={anyExpanded}
                className={treeButton}
              >
                <OpenCloseChevron open={anyExpanded} size={14} />
                {anyExpanded ? 'Collapse all' : 'Expand all'}
              </button>
            )}
          </div>
        </div>
      </header>

      {!hasApiKey && (
        <div className="mx-4 mt-3 text-xs bg-[#F7E4DC] text-[#5C2A17] rounded-lg px-3 py-2 shrink-0">
          No API key: create <code>.env</code> with <code>ANTHROPIC_API_KEY</code> and run <code>npm run build</code>. Your own notes still work.
        </div>
      )}

      <main className="flex-1 min-h-0 relative">
        {view === 'path' ? (
          <div className="h-full overflow-y-auto">
            <PathView
              nodes={displayNodes}
              hasApiKey={hasApiKey}
              onSwitch={switchToBranch}
              onOpenBranch={setSheetNodeId}
              onSummarize={summarize}
            />
          </div>
        ) : (
          <ReactFlow
            ref={ref}
            nodes={flowNodes}
            edges={flowEdges}
            onNodesChange={onMapNodesChange}
            nodeTypes={nodeTypes}
            onNodeClick={onSegmentClick}
            onNodeContextMenu={onSegmentClick}
            onPaneClick={closeMenus}
            onInit={instance => {
              reactFlowInstance.current = instance;
              setFlowReady(true);
            }}
            nodesDraggable={false}
            nodesConnectable={false}
            elementsSelectable={false}
            proOptions={{ hideAttribution: true }}
            minZoom={0.1}
            maxZoom={1.5}
            defaultViewport={{ x: 0, y: 0, zoom: MAP_ZOOM }}
          >
            <Controls className="!shadow-none border border-[#E8E6DC] rounded-[10px] overflow-hidden" showInteractive={false} position="bottom-right" />
            <Background variant={BackgroundVariant.Dots} gap={16} size={1} color="#E3E1D7" />
            {menu && <ContextMenu
              provider="claude"
              onClick={closeMenus}
              onNodeClick={handleNodeClick}
              onRefresh={updateNodesVisibility}
              refreshNodes={handleRefresh}
              onOpenBranch={setSheetNodeId}
              onJump={switchToBranch}
              {...menu}
            />}
            {segmentMenu && openSegmentMenu && (
              <SegmentMenu
                segment={openSegmentMenu}
                x={segmentMenu.x}
                y={segmentMenu.y}
                onClose={closeMenus}
                onSwitch={switchToBranch}
                onOpenBranch={setSheetNodeId}
              />
            )}
          </ReactFlow>
        )}
      </main>

      <footer className="px-4 py-2.5 border-t border-[#E8E6DC] text-xs text-[#5E5D59] flex items-center gap-2 shrink-0">
        <span className="w-2 h-2 rounded-full bg-[#2F8F5B]" />
        {loadedAt ? `Loaded ${new Date(loadedAt).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })}` : 'Loaded'}
        {' · '}
        {view === 'path' ? 'Click a branch to switch' : 'One node = one branch up to the next fork'}
      </footer>

      {(noticeText || waitingSince !== null) && (
        <div className="absolute bottom-12 left-3 right-3 z-50 flex flex-col gap-2">
          {noticeText && (
            <div role="alert" className="bg-[#141413] text-white rounded-lg pl-3 pr-1 py-1 shadow-lg flex items-start gap-1">
              <p className="m-0 py-1 flex-1 min-w-0 text-sm select-text">{noticeText}</p>
              <button
                onClick={() => setNotice(null)}
                aria-label="Close"
                title="Close"
                className="shrink-0 w-7 h-7 rounded-md text-base leading-none text-[#C8C5B9] hover:text-white hover:bg-[#3D3D3A]"
              >
                ×
              </button>
            </div>
          )}
          {waitingSince !== null && (
            <div role="status" className="bg-[#141413] text-white rounded-lg pl-3 pr-2 py-2 shadow-lg flex items-start gap-3">
              <div className="flex-1 min-w-0">
                <p className="m-0 text-sm font-semibold">
                  Waiting for claude.ai · <span className="tabular-nums">{minutesAndSeconds(clock - waitingSince)}</span>
                </p>
                <p className="m-0 mt-0.5 text-xs leading-snug text-[#C8C5B9]">
                  The switch is saved. claude.ai's page follows once claude.ai's server catches up, often within minutes, sometimes much later; the panel then takes you to the message.
                </p>
              </div>
              <button
                onClick={stopWaiting}
                className="shrink-0 h-8 px-3 rounded-md border border-[#5E5D59] text-[13px] font-semibold text-white hover:bg-[#3D3D3A]"
              >
                Stop
              </button>
            </div>
          )}
        </div>
      )}

      {sheetNode && (
        <BranchSheet
          node={sheetNode}
          size={subtreeSize(sheetNode.id, nodeById)}
          hasApiKey={hasApiKey}
          onClose={() => setSheetNodeId(null)}
          onSaveMeta={saveMeta}
          onSummarize={summarize}
          onSwitch={switchToBranch}
        />
      )}

      {showSearch && (
        <SearchBar
          nodes={displayNodes}
          onJump={switchToBranch}
          onClose={() => setShowSearch(false)}
        />
      )}
    </div>
  );
};

export default ConversationTree;
