import { ClaudeNode, ClaudeMenuState } from '../types/interfaces';

export const createClaudeContextMenuHandler = (
  ref: React.RefObject<HTMLDivElement>,
  setMenu: (menu: ClaudeMenuState) => void,
  nodes: ClaudeNode[]
) => {
  return (event: React.MouseEvent, node: ClaudeNode) => {
    event.preventDefault();
    if (node.id === 'root') return;

    const pane = ref?.current?.getBoundingClientRect();
    if (!pane) return;

    // Click point inside the map; the menu itself keeps within the edges
    const yPos = event.clientY - pane.top;
    const xPos = event.clientX - pane.left;

    // Children texts are used to find the message on the claude.ai page
    const childrenTexts = node.children.map(childId => {
      const childNode = nodes.find(n => n.id === childId);
      return childNode?.data?.text || '';
    });

    setMenu({
      message: node.data.text,
      messageId: node.id,
      childrenTexts,
      role: node.data?.role ?? '',
      top: yPos,
      left: xPos,
      right: false,
      bottom: false,
      hidden: node.data?.hidden,
      isBranchStart: node.data?.isBranchStart,
      branchMeta: node.data?.branchMeta,
      branchIndex: node.data?.branchIndex,
    });
  };
};

export const checkNodesClaude = async (nodeTexts: string[]) => {
  if (!nodeTexts || !Array.isArray(nodeTexts)) {
    throw new Error('Invalid nodeTexts provided');
  }

  const response = await chrome.runtime.sendMessage({
    action: "checkNodesClaude",
    nodeTexts
  });

  if (response?.success) {
    return response.existingNodes;
  } else {
    console.error('Error checking nodes:', response?.error);
    throw new Error(response?.error);
  }
};
