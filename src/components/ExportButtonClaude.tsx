import { ClaudeNode, ClaudeContentBlock } from '../types/interfaces';
import { useState } from 'react';
import { ExportModal } from './ExportModal';
import { DownloadIcon } from './icons';

const escapeXml = (value: string) =>
  value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');

const safeName = (name?: string) =>
  (name || 'claude-conversation').replace(/[\\/:*?"<>|]+/g, '_').slice(0, 100);

// "]]>" inside a message would end the CDATA section early
const cdata = (value: string) => `<![CDATA[${value.split(']]>').join(']]]]><![CDATA[>')}]]>`;

const branchLine = (node: ClaudeNode) => {
  if (!node.data?.isBranchStart) return '';
  const label = node.data.branchMeta?.note || node.data.branchMeta?.aiSummary;
  return `Branch ${node.data.branchIndex}/${node.data.branchCount}${label ? `: ${label}` : ''}`;
};

interface ExportButtonClaudeProps {
  nodes: ClaudeNode[];
  conversationData: any;
  className?: string;
}

export const ExportButtonClaude = ({ nodes, conversationData, className }: ExportButtonClaudeProps) => {
  const [showModal, setShowModal] = useState(false);

  const processMessageContent = (contentBlocks: ClaudeContentBlock[]) => {
    if (!contentBlocks || contentBlocks.length === 0) return '';
    
    return contentBlocks
      .filter(block => block.type === 'text') // Only process text blocks for now
      .map(block => block.text)
      .join('\n\n');
  };
  
  const handleExport = (format: 'markdown' | 'xml' | 'obsidian') => {
    const visibleNodes = nodes
      .filter(node => node.id !== 'root' && !node.data?.hidden)
      .sort((a, b) => (a.data?.timestamp || 0) - (b.data?.timestamp || 0));

    let content: string;
    let filename: string;
    let mimeType: string;

    if (format === 'markdown') {
      content = `# ${conversationData.name || 'Claude Conversation'}\n\n`;
      content += `Created on ${new Date(conversationData.created_at).toLocaleString()}\n\n---\n\n`;

      visibleNodes.forEach(node => {
        const role = node.data?.role === 'human' ? 'You' : 'Claude';
        const messageContent = processMessageContent(node.message?.content || []);
        const timestamp = node.data?.timestamp ? new Date(node.data.timestamp).toLocaleString() : '';
        const model = node.data?.model_slug ? ` (${node.data.model_slug})` : '';

        const branch = branchLine(node);
        content += `## ${role}${model}\n\n`;
        if (branch) content += `> ${branch}\n\n`;
        content += `${messageContent}\n\n`;
        if (timestamp) {
          content += `*${timestamp}*\n\n`;
        }
        content += '---\n\n';
      });

      filename = `${safeName(conversationData.name)}.md`;
      mimeType = 'text/markdown';
    } else if (format === 'obsidian') {
      content = `# ${conversationData.name || 'Claude Conversation'}\n\n`;
      content += `>[!info]- Conversation Info\n`;
      content += `>Created on ${new Date(conversationData.created_at).toLocaleString()}\n\n`;

      visibleNodes.forEach(node => {
        const role = node.data?.role === 'human' ? 'You' : 'Claude';
        const messageContent = processMessageContent(node.message?.content || []);
        const timestamp = node.data?.timestamp ? new Date(node.data.timestamp).toLocaleString() : '';
        const model = node.data?.model_slug ? ` using ${node.data.model_slug}` : '';

        if (role === 'You') {
          content += `>[!question] You\n`;
        } else {
          content += `>[!note] Assistant${model}\n`;
        }
        
        content += messageContent.split('\n').map(line => `>${line}`).join('\n');
        content += '\n\n';
        
        if (timestamp) {
          content += `^[${timestamp}]\n\n`;
        }
      });

      filename = `${safeName(conversationData.name)}_obsidian.md`;
      mimeType = 'text/markdown';
    } else {
      // XML format
      content = `<?xml version="1.0" encoding="UTF-8"?>\n`;
      content += `<conversation title="${escapeXml(conversationData.name || 'Claude Conversation')}" created="${new Date(conversationData.created_at).toISOString()}">\n`;

      visibleNodes.forEach(node => {
        const role = node.data?.role === 'human' ? 'You' : 'Claude';
        const messageContent = processMessageContent(node.message?.content || []);
        const timestamp = node.data?.timestamp ? new Date(node.data.timestamp).toISOString() : '';
        const model = node.data?.model_slug || '';

        const branch = branchLine(node);
        content += `  <message role="${escapeXml(role)}" model="${escapeXml(model)}" timestamp="${escapeXml(timestamp)}"${branch ? ` branch="${escapeXml(branch)}"` : ''}>\n`;
        content += `    <content>${cdata(messageContent)}</content>\n`;
        content += `  </message>\n`;
      });

      content += `</conversation>`;
      filename = `${safeName(conversationData.name)}.xml`;
      mimeType = 'application/xml';
    }

    // Create and trigger download
    const blob = new Blob([content], { type: mimeType });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
    setShowModal(false);
  };

  return (
    <>
      <button
        onClick={() => setShowModal(true)}
        className={className || "p-2.5 hover:bg-gray-50 transition-colors group"}
        title="Export" aria-label="Export"
      >
        <DownloadIcon />
      </button>
      {showModal && (
        <ExportModal
          onClose={() => setShowModal(false)}
          onExport={handleExport}
          visibleNodesCount={nodes.filter(node => node.id !== 'root' && !node.data?.hidden).length}
        />
      )}
    </>
  );
};
