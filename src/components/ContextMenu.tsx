import { useState } from 'react';
import { ContextMenuProps } from '../types/interfaces';
import { FloatingMenu, menuItemClass } from './FloatingMenu';

export const ContextMenu = (props: ContextMenuProps) => {
    const isUser = props.role === 'user' || props.role === 'human';
    const [showInput, setShowInput] = useState(false);
    const [inputValue, setInputValue] = useState('');

    const handleActionClick = () => {
        setInputValue(isUser ? (props.message || '') : '');
        setShowInput(true);
    };

    const handleSend = async () => {
        if (!inputValue.trim()) return;
        await selectBranch();
        if (isUser) await editMessage();
        else if (props.role === 'assistant') await respondToMessage();
        setShowInput(false);
        setInputValue('');
        props.refreshNodes();
    };

    const editMessage = async () => {
        const response = await chrome.runtime.sendMessage({
            action: 'editMessageClaude',
            messageId: props.message,
            message: inputValue,
        });
        if (!response?.completed) {
            console.error('Edit message failed:', response?.error);
            return;
        }
        await new Promise(resolve => setTimeout(resolve, 2000));
        props.refreshNodes();
    };

    const respondToMessage = async () => {
        const response = await chrome.runtime.sendMessage({
            action: 'respondToMessageClaude',
            childrenIds: props.childrenTexts,
            message: inputValue,
        });
        if (!response?.completed) {
            console.error('Response message failed:', response?.error);
            return;
        }
        await new Promise(resolve => setTimeout(resolve, 2000));
        props.refreshNodes();
    };

    const selectBranch = async () => {
        if (!props.messageId) return;
        const steps = props.onNodeClick(props.messageId);
        if (!steps) return;
        try {
            const execResponse = await chrome.runtime.sendMessage({ action: 'executeStepsClaude', steps });
            if (!execResponse?.completed) throw new Error(execResponse?.error || 'Branch switch failed');
            props.onRefresh();
            await chrome.runtime.sendMessage({ action: 'goToTargetClaude', messageId: props.messageId });
        } catch (error) {
            console.error('Error executing steps:', error);
        }
    };

    const hasChildren = props.childrenTexts && props.childrenTexts.length > 0;

    return (
        <FloatingMenu
            x={typeof props.left === 'number' ? props.left : 0}
            y={typeof props.top === 'number' ? props.top : 0}
            resetKey={props.messageId}
            title={isUser ? 'Your message' : 'Response from Claude'}
            onClose={() => props.onClick?.()}
        >
            <div className="mt-1 space-y-0.5">
                <button
                    className={menuItemClass}
                    onClick={() => {
                        if (!props.onJump) return selectBranch();
                        props.onClick?.();
                        props.onJump(props.messageId);
                    }}
                >
                    Jump here
                </button>

                {props.isBranchStart && (
                    <button
                        className={menuItemClass}
                        onClick={() => { props.onOpenBranch?.(props.messageId); props.onClick?.(); }}
                    >
                        Edit branch (note, colour) …
                    </button>
                )}

                {hasChildren && (
                    <>
                        <div className="border-t border-[#E8E6DC] my-1" />
                        <button className={menuItemClass} onClick={handleActionClick}>
                            {isUser ? 'Edit message (new branch)' : 'Reply to this (new branch)'}
                        </button>
                    </>
                )}
                {showInput && (
                    <div className="mt-2">
                        <textarea
                            value={inputValue}
                            onChange={(e) => setInputValue(e.target.value)}
                            onKeyDown={(e) => {
                                if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) handleSend();
                            }}
                            className="w-full px-3 py-2 text-sm text-gray-700 border rounded-lg focus:outline-none focus:border-[#B3532F] min-h-[100px] resize-y"
                            placeholder={isUser ? 'Edit message …' : 'Your reply …'}
                            autoFocus
                        />
                        <div className="flex justify-between items-center mt-2">
                            <span className="text-xs text-gray-500">Ctrl/⌘ + Enter</span>
                            <button
                                onClick={handleSend}
                                className="px-3 py-1 text-sm text-white bg-[#B3532F] rounded-md hover:bg-[#9C4628] transition-colors disabled:opacity-50"
                                disabled={!inputValue.trim()}
                            >
                                Send
                            </button>
                        </div>
                    </div>
                )}
            </div>
        </FloatingMenu>
    );
};
