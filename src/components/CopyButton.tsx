import { OpenAINode } from '../types/interfaces';
import { useState } from 'react';
import { CopyModal } from './CopyModal';
import { CopyIcon } from './icons';

interface CopyButtonProps {
  nodes: OpenAINode[];
  onNodeClick?: (nodeId: string) => void;
  provider?: 'openai' | 'claude';
  className?: string;
}

export const CopyButton = ({ nodes, onNodeClick, provider = 'openai', className }: CopyButtonProps) => {
  const [isModalOpen, setIsModalOpen] = useState(false);

  const handleCopy = async (selectedNodeIds: string[]) => {
    const selectedNodes = nodes.filter(node => node.id !== 'root' && selectedNodeIds.includes(node.id));
    const markdown = selectedNodes.map(node => {
      const role = node.data?.role === 'human' || node.data?.role === 'user' ? 'You' : 'Claude';
      const content = node.data?.label || '';
      return `**${role}**: ${content}`;
    }).join('\n\n');

    try {
      await navigator.clipboard.writeText(markdown);
    } catch (err) {
      console.error('Failed to copy text: ', err);
    }
  };

  return (
    <>
      <button
        onClick={() => setIsModalOpen(true)}
        className={className || "p-2 text-gray-600 hover:text-gray-800 transition-colors"}
        aria-label="Copy messages"
        title="Copy messages"
      >
        <CopyIcon />
      </button>

      {isModalOpen && (
        <CopyModal
          onClose={() => setIsModalOpen(false)}
          onCopy={handleCopy}
          nodes={nodes}
          onNodeClick={onNodeClick}
          provider={provider}
        />
      )}
    </>
  );
}; 