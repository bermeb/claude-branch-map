import { ClaudeNode, ClaudeEdge, ClaudeConversation } from '../types/interfaces';
import { nodeWidth, nodeHeight } from "../constants/constants";
import { getClaudeMessageText, getClaudeContentType } from './claudeContent';
import { annotateBranches, getActivePath } from './branches';
import dagre from '@dagrejs/dagre';

const ROOT_PARENT = '00000000-0000-4000-8000-000000000000';

export const createClaudeNodesInOrder = async (
  conversationData: ClaudeConversation,
  checkNodes: (nodeTexts: string[]) => Promise<boolean[]>
) => {
  const messages = conversationData.chat_messages;
  const newNodes = new Array<ClaudeNode>();
  const newEdges = new Array<ClaudeEdge>();

  // Create root node
  const rootNode: ClaudeNode = {
    id: 'root',
    type: 'custom',
    parent: null,
    children: [],
    position: { x: 0, y: 0 },
    message: null,
    data: {
      label: conversationData.name || 'Start of your conversation',
      text: conversationData.name || 'Start of your conversation',
      role: 'system',
      timestamp: new Date(conversationData.created_at).getTime(),
      id: 'root',
      hidden: false,
      contentType: 'text'
    }
  };
  newNodes.push(rootNode);
  const byId = new Map<string, ClaudeNode>([['root', rootNode]]);

  // Create nodes for each message
  messages.forEach((message) => {
    const parentId = !message.parent_message_uuid || message.parent_message_uuid === ROOT_PARENT
      ? 'root'
      : message.parent_message_uuid;
    const text = getClaudeMessageText(message);
    const node: ClaudeNode = {
      id: message.uuid,
      type: 'custom',
      parent: parentId,
      children: [],
      position: { x: 0, y: 0 }, // Will be set by dagre layout
      message: message,
      data: {
        label: text,
        text: text,
        role: message.sender,
        timestamp: new Date(message.created_at).getTime(),
        id: message.uuid,
        hidden: true,
        contentType: getClaudeContentType(message)
      }
    };
    newNodes.push(node);
    byId.set(node.id, node);
  });

  // Child relationships in creation order (= order of claude.ai's ‹ 1/2 › arrows).
  // Done in a second pass so the order of chat_messages does not matter.
  newNodes.forEach((node) => {
    if (!node.parent) return;
    const parent = byId.get(node.parent) || rootNode;
    if (parent !== byId.get(node.parent)) node.parent = 'root';
    parent.children.push(node.id);
  });
  newNodes.forEach((node) => {
    node.children.sort((a, b) => (byId.get(a)?.data.timestamp || 0) - (byId.get(b)?.data.timestamp || 0));
  });

  annotateBranches(newNodes);

  // Create edges between parent and child nodes
  newNodes.forEach(node => {
    if (node.parent) {
      newEdges.push({
        id: `${node.parent}-${node.id}`,
        source: node.parent,
        target: node.id,
        type: 'smoothstep',
      });
    }
  });

  // Visible branch = path from the current leaf to the root (reported by claude.ai).
  // Falls back to comparing texts with the page if the leaf is unknown.
  const activePath = getActivePath(newNodes, conversationData.current_leaf_message_uuid);
  const messageNodes = newNodes.filter(node => node.id !== 'root');
  if (activePath.size > 1) {
    messageNodes.forEach(node => { node.data.hidden = !activePath.has(node.id); });
  } else {
    const existingNodes = await checkNodes(messageNodes.map(node => node.data.text));
    existingNodes.forEach((hidden: boolean, index: number) => {
      if (messageNodes[index]) messageNodes[index].data.hidden = hidden;
    });
  }

  return layoutNodes(newNodes, newEdges);
};

const layoutNodes = (nodes: ClaudeNode[], edges: ClaudeEdge[]) => {
  // New graph per layout – a shared one kept nodes from earlier conversations
  const dagreGraph = new dagre.graphlib.Graph().setDefaultEdgeLabel(() => ({}));
  dagreGraph.setGraph({ rankdir: 'TB', nodesep: 40, ranksep: 50 });

  nodes.forEach((node) => {
    dagreGraph.setNode(node.id, { width: nodeWidth, height: nodeHeight });
  });
  edges.forEach((edge) => {
    dagreGraph.setEdge(edge.source, edge.target);
  });

  dagre.layout(dagreGraph);

  const nodesWithPositions = nodes.map((node) => {
    const nodeWithPosition = dagreGraph.node(node.id);
    return {
      ...node,
      targetPosition: 'top',
      sourcePosition: 'bottom',
      position: {
        x: nodeWithPosition.x - nodeWidth / 2,
        y: nodeWithPosition.y - nodeHeight / 2,
      },
    };
  });

  return { nodes: nodesWithPositions, edges };
};
