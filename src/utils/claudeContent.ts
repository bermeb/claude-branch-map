import { ClaudeChatMessage } from '../types/interfaces';

/**
 * Returns the readable text of a claude.ai message.
 *
 * Newer conversations often start an answer with a thinking or tool block, so
 * `content[0].text` is empty – that produces "No content available" nodes.
 * Here all text blocks are joined; other block types become a short marker.
 */
export const getClaudeMessageText = (message: ClaudeChatMessage): string => {
  const blocks = Array.isArray(message.content) ? message.content : [];

  const text = blocks
    .filter((block) => block?.type === 'text' && typeof block.text === 'string')
    .map((block) => block.text.trim())
    .filter(Boolean)
    .join('\n\n');
  if (text) return text;

  if (typeof message.text === 'string' && message.text.trim()) return message.text.trim();

  const otherTypes = Array.from(new Set(blocks.map((block) => block?.type).filter(Boolean)));
  const attachments = (message.attachments?.length || 0) + (message.files?.length || 0) + (message.files_v2?.length || 0);
  if (otherTypes.length) return `_(no text – ${otherTypes.join(', ')})_`;
  if (attachments) return `_(${attachments} attachment${attachments === 1 ? '' : 's'})_`;
  return '_(empty message)_';
};

/** Primary content type, used for the attachment icon on a node. */
export const getClaudeContentType = (message: ClaudeChatMessage): string => {
  const hasFiles = (message.attachments?.length || 0) + (message.files?.length || 0) + (message.files_v2?.length || 0) > 0;
  return hasFiles ? 'multimodal_text' : 'text';
};

/** Message text for one-line previews: markdown characters removed, on one line. */
export const toPlainText = (markdown: string): string =>
  markdown
    .replace(/```[^\n]*\n?([\s\S]*?)```/g, '$1')          // code blocks: keep the code
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')               // images: alt text
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')                // links: link text
    .replace(/`([^`]*)`/g, '$1')                            // inline code
    .replace(/^\s{0,3}(#{1,6}\s+|>\s?|[-*+]\s+|\d+[.)]\s+)/gm, '') // headings, quotes, lists
    .replace(/(\*\*|__|~~|\*)(?=\S)([\s\S]*?\S)\1/g, '$2')  // bold, italic, strikethrough
    .replace(/(^|[\s(])_(?=\S)([^_]*?\S)_(?=[\s.,;:!?)]|$)/g, '$1$2') // _italic_, not snake_case
    .replace(/\s+/g, ' ')
    .trim();

/** Timestamps of Claude nodes are milliseconds. */
export const formatTimestamp = (timestamp?: number): string => {
  if (!timestamp) return '';
  const date = new Date(timestamp);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleString(undefined, { dateStyle: 'short', timeStyle: 'short' });
};
