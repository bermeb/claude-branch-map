// claude-branch-map – background service worker
// Based on ChatTree by rikardradovac (MIT). ChatGPT support removed:
// the extension no longer reads any request headers or login tokens.

const CLAUDE_ORIGIN = 'https://claude.ai';
const CLAUDE_ORG_PREFIX = `${CLAUDE_ORIGIN}/api/organizations/`;
const ANTHROPIC_API_URL = 'https://api.anthropic.com/v1/messages';

const API_KEY: string = __ANTHROPIC_API_KEY__;
const MODEL: string = __ANTHROPIC_MODEL__ || 'claude-haiku-5-5';

let claudeOrgId: string | null = null;
function captureClaudeOrgId() {
  chrome.webRequest.onBeforeRequest.addListener(
    (details) => {
      if (details.url.startsWith(CLAUDE_ORG_PREFIX)) {
        const orgId = details.url.substring(CLAUDE_ORG_PREFIX.length).split('/')[0];
        if (orgId) {
          claudeOrgId = orgId;
          chrome.storage.session.set({ claudeOrgId: orgId });
        }
      }
    },
    {
      urls: [`${CLAUDE_ORG_PREFIX}*`],
      types: ['xmlhttprequest'] as chrome.webRequest.ResourceType[]
    }
  );
}

async function getOrgId(): Promise<string | null> {
  if (claudeOrgId) return claudeOrgId;
  const result = await chrome.storage.session.get(['claudeOrgId']);
  claudeOrgId = result.claudeOrgId || null;
  return claudeOrgId;
}

type AsyncHandler = (request: any) => Promise<any>;

const handlers: Record<string, AsyncHandler> = {
  fetchConversationHistory: async () => ({ data: await fetchConversationHistory() }),
  checkNodesClaude: async (request) => {
    if (!request.nodeTexts || !Array.isArray(request.nodeTexts)) {
      throw new Error('Invalid nodeTexts provided');
    }
    return { existingNodes: await checkNodesExistenceClaude(request.nodeTexts) };
  },
  executeStepsClaude: async (request) => {
    await selectBranchClaude(request.steps);
    return { completed: true };
  },
  goToTargetClaude: async (request) => {
    await goToTargetClaude(request.targetId);
    return {};
  },
  respondToMessageClaude: async (request) => {
    await respondToMessageClaude(request.childrenIds, request.message);
    return { completed: true };
  },
  editMessageClaude: async (request) => {
    await editMessageClaude(request.messageId, request.message);
    return { completed: true };
  },
  summarizeBranch: async (request) => ({ summary: await summarizeBranch(request.system, request.prompt) }),
  getApiStatus: async () => ({ hasKey: Boolean(API_KEY), model: MODEL }),
  log: async (request) => {
    console.log(request.message);
    return {};
  },
};

chrome.runtime.onMessage.addListener((request, _sender, sendResponse) => {
  const handler = handlers[request?.action];
  if (!handler) return false;
  handler(request)
    .then((result) => sendResponse({ success: true, ...result }))
    .catch((error: any) => sendResponse({ success: false, completed: false, error: error?.message || String(error) }));
  return true; // keep the channel open for the async response
});

async function fetchConversationHistory() {
  const [currentTab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!currentTab?.url) throw new Error('No active tab URL found');

  const url = new URL(currentTab.url);
  if (url.origin !== CLAUDE_ORIGIN || !url.pathname.startsWith('/chat/')) {
    throw new Error('Open a conversation on claude.ai first');
  }
  const conversationId = url.pathname.split('/').pop();

  const orgId = await getOrgId();
  if (!orgId) throw new Error('Claude organization not detected yet – reload the claude.ai tab');

  const response = await fetch(
    `${CLAUDE_ORG_PREFIX}${orgId}/chat_conversations/${conversationId}?tree=True&rendering_mode=messages&render_all_tools=true`,
    { method: 'GET', credentials: 'include' }
  );
  if (!response.ok) throw new Error(`claude.ai answered ${response.status}`);

  const data = await response.json();
  if (!data?.chat_messages) throw new Error('Unexpected response from claude.ai');
  return data;
}

// Calls the Anthropic Messages API with the key from .env.
async function summarizeBranch(system: string, prompt: string): Promise<string> {
  if (!API_KEY) {
    throw new Error('No API key: create .env with ANTHROPIC_API_KEY and run npm run build again');
  }
  const response = await fetch(ANTHROPIC_API_URL, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-api-key': API_KEY,
      'anthropic-version': '2023-06-01',
      'anthropic-dangerous-direct-browser-access': 'true',
    },
    body: JSON.stringify({
      model: MODEL,
      max_tokens: 150,
      system,
      messages: [{ role: 'user', content: prompt }],
    }),
  });

  const body = await response.json().catch(() => null);
  if (!response.ok) {
    throw new Error(body?.error?.message || `Anthropic API answered ${response.status}`);
  }
  const text = (body?.content || [])
    .filter((block: any) => block.type === 'text')
    .map((block: any) => block.text)
    .join(' ')
    .trim();
  if (!text) throw new Error('Empty answer from the API');
  return text.replace(/^["„“]+|["“”]+$/g, '');
}

async function checkNodesExistenceClaude(nodeTexts: string[] | undefined) {
  if (!nodeTexts || !Array.isArray(nodeTexts)) {
    throw new Error('Invalid nodeTexts provided');
  }

  const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
  const currentTab = tabs[0];

  if (!currentTab?.id) {
    throw new Error('No active tab found');
  }

  // Ensure nodeTexts is serializable by converting to plain strings
  const serializableTexts = nodeTexts.map(text => String(text));

  const results = await chrome.scripting.executeScript({
    target: { tabId: currentTab.id },
    func: (texts: string[]) => {
      function htmlTextEqualsIgnoringArtifacts(html: string, text: string): boolean {
        const decodeEntities = (str: string) =>
          str
            .replace(/&nbsp;/g, ' ')
            .replace(/&amp;/g, '&')
            .replace(/&#39;/g, "'")
            .replace(/&quot;/g, '"');

        const stripMarkdown = (str: string) =>
          str
            .replace(/[*_`~>#-]/g, '')
            .replace(/\[(.*?)\]\(.*?\)/g, '$1')
            .replace(/!\[(.*?)\]\(.*?\)/g, '$1');

        const removeArtifactBlocks = (str: string) =>
          str.replace(/<antArtifact[^>]*title="([^"]+)"[^>]*>[\s\S]*?<\/antArtifact>/gi, '$1 Document');

        const normalize = (str: string) =>
          decodeEntities(stripMarkdown(removeArtifactBlocks(str)))
            .replace(/^\d+\.\s*/gm, '')   // remove numbered bullets
            .replace(/^•\s*/gm, '')       // remove bullets
            .replace(/\s+/g, ' ')         // collapse all whitespace
            .trim();
        

        const parser = new DOMParser();
        const doc = parser.parseFromString(html, 'text/html');

        function getVisibleTextWithSpacing(node: Node, listStack: number[] = []): string {
          let result = '';

        
          for (const child of node.childNodes) {
            if (child.nodeType === Node.TEXT_NODE) {
              result += child.textContent || '';
            } else if (child.nodeType === Node.ELEMENT_NODE) {
              const el = child as HTMLElement;
              const tag = el.tagName.toLowerCase();
        
              if (tag === 'br') {
                result += '\n';
                continue;
              }
        
              if (tag === 'ol') {
                const startAttr = parseInt(el.getAttribute('start') || '1', 10);
                listStack.push(startAttr);
                result += '\n' + getVisibleTextWithSpacing(el, listStack) + '\n';
                listStack.pop();
                continue;
              }
        
              if (tag === 'ul') {
                listStack.push(-1); // sentinel for unordered
                result += '\n' + getVisibleTextWithSpacing(el, listStack) + '\n';
                listStack.pop();
                continue;
              }
        
              if (tag === 'li') {
                let bullet = '• ';
                if (listStack[listStack.length - 1] !== -1) {
                  bullet = `${listStack[listStack.length - 1]++}. `;
                }
                result += bullet + getVisibleTextWithSpacing(el, listStack).trim() + '\n';
                continue;
              }
        
              result += getVisibleTextWithSpacing(el, listStack);
              if (['p', 'div', 'section', 'article', 'li'].includes(tag)) {
                result += '\n';
              }
            }
          }
        
          return result;
        }
        
        const htmlText = getVisibleTextWithSpacing(doc.body);

        const normalizedHTML = normalize(htmlText);
        const normalizedText = normalize(text);

        return normalizedHTML === normalizedText;
      }

      return texts.map(expectedText => {
        const containers = document.querySelectorAll('.grid-cols-1');
        
        for (const container of containers) {
          const containerHTML = container.innerHTML;
          if (htmlTextEqualsIgnoringArtifacts(containerHTML, expectedText)) {
            return false;
          }
        }
        return true;
      });
    },
    args: [serializableTexts]
  });

  return results[0].result;
}

async function selectBranchClaude(stepsToTake: any[]) {
  try {
    if (!Array.isArray(stepsToTake)) {
      throw new Error('stepsToTake must be an array');
    }


    const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tabs || tabs.length === 0) {
      throw new Error('No active tab found');
    }
    const currentTab = tabs[0];
    if (!currentTab.id) {
      throw new Error('Current tab has no ID');
    }


    await chrome.scripting.executeScript({
      target: { tabId: currentTab.id },
      func: (stepsToTake) => {


        function findButtons(element: Element | null, maxDepth = 5) {
          if (!element) {
            return null; // Base case: Element is null, return null.
          }
        
          if (maxDepth <= 0) {
            return null; // Base case: Reached maximum depth, return null.
          }
        
          // Find all buttons inside the current element
          const buttons = element.querySelectorAll('button');
        
          if (buttons.length > 0) {
            // If buttons are found, convert NodeList to an array and return it
            return Array.from(buttons);
          }
        
          // Recursive step: Move up to the parent element
          return findButtons(element.parentElement, maxDepth - 1);
        }

        const waitForDomChange = (): Promise<void> => {
          return new Promise((resolve) => {
            const observer = new MutationObserver((mutations) => {
              if (mutations.some(m => 
                  m.type === 'childList' && (m.addedNodes.length > 0 || m.removedNodes.length > 0) ||
                  (m.type === 'attributes' && ['style', 'class'].includes(m.attributeName || '')))) {
                observer.disconnect();
                resolve();
              }
            });

            const mainContent = document.querySelector('main') || document.body;
            observer.observe(mainContent, {
              childList: true,
              subtree: true,
              attributes: true,
              attributeFilter: ['style', 'class', 'aria-hidden']
            });
          });
        };


        // Process all steps as fast as possible
        const processSteps = async () => {
          try {
            for (const step of stepsToTake) {
              if (!step.nodeId) {
                throw new Error('Step missing nodeId');
                
              }

              // Find the target element
              const normalizedTargetText = step.nodeText.trim().replace(/\s+/g, ' ');
              const containers = document.querySelectorAll('.grid-cols-1');
              
              let element = null;
              for (const container of containers) {
                const containerText = container.textContent?.trim().replace(/\s+/g, ' ');
                if (containerText === normalizedTargetText) {
                  element = container; // Return the element that matches
                }
              }

              
              //0 is edit, 1 is previous, 2 is next
              let buttonIndex = step.stepsLeft > 0 ? 1 : 2;

              const buttons = findButtons(element);

              if (!buttons) {
                throw new Error(`Button with required aria-label not found for nodeId: ${step.nodeId}`);
              }

              const button = buttons[buttonIndex];

              // Click the button and wait for DOM changes
              button.click();
              await waitForDomChange();
            }
          } catch (error) {
            console.error('Error processing steps:', error);
            throw error;
          }
        };

        return processSteps();
      },
      args: [stepsToTake]
    });
  } catch (error) {
    console.error('selectBranchClaude failed:', error);
    throw error;
  }
}

async function goToTargetClaude(targetText: string) {
  const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
  const currentTab = tabs[0];

  await chrome.scripting.executeScript({
    target: { tabId: currentTab.id ?? 0 },
    func: (targetText) => {
      function htmlTextEqualsIgnoringArtifacts(html: string, text: string): boolean {
        const decodeEntities = (str: string) =>
          str
            .replace(/&nbsp;/g, ' ')
            .replace(/&amp;/g, '&')
            .replace(/&#39;/g, "'")
            .replace(/&quot;/g, '"');

        const stripMarkdown = (str: string) =>
          str
            .replace(/[*_`~>#-]/g, '')
            .replace(/\[(.*?)\]\(.*?\)/g, '$1')
            .replace(/!\[(.*?)\]\(.*?\)/g, '$1');

        const removeArtifactBlocks = (str: string) =>
          str.replace(/<antArtifact[^>]*title="([^"]+)"[^>]*>[\s\S]*?<\/antArtifact>/gi, '$1 Document');

        const normalize = (str: string) =>
          decodeEntities(stripMarkdown(removeArtifactBlocks(str)))
            .replace(/^\d+\.\s*/gm, '')   // remove numbered bullets
            .replace(/^•\s*/gm, '')       // remove bullets
            .replace(/\s+/g, ' ')         // collapse all whitespace
            .trim();
        

        const parser = new DOMParser();
        const doc = parser.parseFromString(html, 'text/html');

        function getVisibleTextWithSpacing(node: Node, listStack: number[] = []): string {
          let result = '';

        
          for (const child of node.childNodes) {
            if (child.nodeType === Node.TEXT_NODE) {
              result += child.textContent || '';
            } else if (child.nodeType === Node.ELEMENT_NODE) {
              const el = child as HTMLElement;
              const tag = el.tagName.toLowerCase();
        
              if (tag === 'br') {
                result += '\n';
                continue;
              }
        
              if (tag === 'ol') {
                const startAttr = parseInt(el.getAttribute('start') || '1', 10);
                listStack.push(startAttr);
                result += '\n' + getVisibleTextWithSpacing(el, listStack) + '\n';
                listStack.pop();
                continue;
              }
        
              if (tag === 'ul') {
                listStack.push(-1); // sentinel for unordered
                result += '\n' + getVisibleTextWithSpacing(el, listStack) + '\n';
                listStack.pop();
                continue;
              }
        
              if (tag === 'li') {
                let bullet = '• ';
                if (listStack[listStack.length - 1] !== -1) {
                  bullet = `${listStack[listStack.length - 1]++}. `;
                }
                result += bullet + getVisibleTextWithSpacing(el, listStack).trim() + '\n';
                continue;
              }
        
              result += getVisibleTextWithSpacing(el, listStack);
              if (['p', 'div', 'section', 'article', 'li'].includes(tag)) {
                result += '\n';
              }
            }
          }
        
          return result;
        }
        
        const htmlText = getVisibleTextWithSpacing(doc.body);

        const normalizedHTML = normalize(htmlText);
        const normalizedText = normalize(text);


        return normalizedHTML === normalizedText;
      }

      const containers = document.querySelectorAll('.grid-cols-1');
      
      for (const container of containers) {
        const containerHTML = container.innerHTML;
        if (htmlTextEqualsIgnoringArtifacts(containerHTML, targetText)) {
          container.scrollIntoView({ behavior: 'smooth', block: 'center' });
          break;
        }
      }
    },
    args: [targetText]
  })
}

async function respondToMessageClaude(childrenIds: string[], message: string) {
  try {
    
    if (!Array.isArray(childrenIds)) {
      throw new Error('childrenIds must be an array');
    }

    if (typeof message !== 'string') {
      throw new Error('message must be a string');
    }

    const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tabs || tabs.length === 0) {
      throw new Error('No active tab found');
    }
    const currentTab = tabs[0];
    if (!currentTab.id) {
      throw new Error('Current tab has no ID');
    }

    await chrome.scripting.executeScript({
      target: { tabId: currentTab.id },
      func: (childrenIds, message) => {
        // Helper function to wait for DOM changes with specific state check
        
        function findButtons(element: Element | null, maxDepth = 5) {
          if (!element) {
            console.log('No element provided to findButtons');
            return null;
          }
        
          if (maxDepth <= 0) {
            console.log('Reached maximum depth in findButtons');
            return null;
          }
        
          const buttons = element.querySelectorAll('button');
        
        
          if (buttons.length > 0) {
            return Array.from(buttons);
          }
        
          return findButtons(element.parentElement, maxDepth - 1);
        }

        const performResponse = async () => {
         
          
          // Find the first visible message element
          let element = null;
          for (const messageId of childrenIds) {
           
            const normalizedTargetText = messageId.trim().replace(/\s+/g, ' ');
            const containers = document.querySelectorAll('.grid-cols-1');
            
            
            for (const container of containers) {
              const containerText = container.textContent?.trim().replace(/\s+/g, ' ');
              if (containerText === normalizedTargetText) {
                
                element = container;
                break;
              }
            }
            if (element) break;
          }

          if (!element) {
            console.error('No visible message element found');
            throw new Error('No visible message element found');
          }

          // Find the edit button using the findButtons function
          const buttons = findButtons(element);
          if (!buttons) {
            console.error('No buttons found');
            throw new Error('No buttons found');
          }

          // Find the edit button (it's usually the first button)
          const editButton = buttons[0];
          if (!editButton) {
            console.error('Edit button not found');
            throw new Error('Edit button not found');
          }

          editButton.click();

          // Wait for the new textarea to appear
          let textArea: HTMLTextAreaElement | null = null;
          let attempts = 0;
          const maxAttempts = 10;
          
          while (!textArea && attempts < maxAttempts) {
            // Look for textarea with the specific class pattern
            textArea = document.querySelector('textarea.bg-bg-000.border.border-border-300') as HTMLTextAreaElement;
            if (!textArea) {
              await new Promise(resolve => setTimeout(resolve, 100));
              attempts++;
            }
          }

          if (!textArea) {
            console.error('Textarea not found after multiple attempts');
            throw new Error('Textarea not found after multiple attempts');
          }

          textArea.value = message as string;
          textArea.dispatchEvent(new Event('input', { bubbles: true }));

          // Find the parent element that contains the buttons
          let buttonContainer: HTMLElement | null = textArea;
          let iterations = 0;
          const maxIterations = 5;
          
          while (iterations < maxIterations) {
            buttonContainer = buttonContainer.parentElement;
            if (!buttonContainer) break;
            
            const buttons = buttonContainer.querySelectorAll('button');
            if (buttons.length > 0) {
              console.log('Found button container');
              break;
            }
            iterations++;
          }

          if (!buttonContainer) {
            console.error('Could not find button container');
            throw new Error('Could not find button container');
          }

          // Find and click the send button (usually the second button)
          const sendButton = buttonContainer.querySelectorAll('button')[1];
          if (!sendButton) {
            console.error('Send button not found');
            throw new Error('Send button not found');
          }

          sendButton.click();
        };

        return performResponse().catch(error => {
          console.error('Error in respondToMessageClaude:', error);
          throw error;
        });
      },
      args: [childrenIds, message]
    });
  } catch (error) {
    console.error('respondToMessageClaude failed:', error);
    throw error;
  }
}

async function editMessageClaude(messageText: string, newMessage: string) {
  try {
    
    if (typeof messageText !== 'string') {
      throw new Error('messageText must be a string');
    }

    if (typeof newMessage !== 'string') {
      throw new Error('newMessage must be a string');
    }

    const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tabs || tabs.length === 0) {
      throw new Error('No active tab found');
    }
    const currentTab = tabs[0];
    if (!currentTab.id) {
      throw new Error('Current tab has no ID');
    }

    await chrome.scripting.executeScript({
      target: { tabId: currentTab.id },
      func: (messageText, newMessage) => {
        function findButtons(element: Element | null, maxDepth = 5) {
          if (!element) {
            console.log('No element provided to findButtons');
            return null;
          }
        
          if (maxDepth <= 0) {
            console.log('Reached maximum depth in findButtons');
            return null;
          }
        
          const buttons = element.querySelectorAll('button');
         
        
          if (buttons.length > 0) {
            return Array.from(buttons);
          }
        
          return findButtons(element.parentElement, maxDepth - 1);
        }

        const performEdit = async () => {
          
          // Find the message element
          const normalizedTargetText = messageText.trim().replace(/\s+/g, ' ');
          const containers = document.querySelectorAll('.grid-cols-1');
          
          let element = null;
          for (const container of containers) {
            const containerText = container.textContent?.trim().replace(/\s+/g, ' ');
            if (containerText === normalizedTargetText) {
              element = container;
              break;
            }
          }

          if (!element) {
            console.error('No visible message element found');
            throw new Error('No visible message element found');
          }

          // Find the edit button using the findButtons function
          const buttons = findButtons(element);
          if (!buttons) {
            console.error('No buttons found');
            throw new Error('No buttons found');
          }

          // Find the edit button (it's usually the first button)
          const editButton = buttons[0];
          if (!editButton) {
            console.error('Edit button not found');
            throw new Error('Edit button not found');
          }

          editButton.click();

          // Wait for the new textarea to appear
          let textArea: HTMLTextAreaElement | null = null;
          let attempts = 0;
          const maxAttempts = 10;
          
          while (!textArea && attempts < maxAttempts) {
            // Look for textarea with the specific class pattern
            textArea = document.querySelector('textarea.bg-bg-000.border.border-border-300') as HTMLTextAreaElement;
            if (!textArea) {
              await new Promise(resolve => setTimeout(resolve, 100));
              attempts++;
            }
          }

          if (!textArea) {
            console.error('Textarea not found after multiple attempts');
            throw new Error('Textarea not found after multiple attempts');
          }

          textArea.value = newMessage;
          textArea.dispatchEvent(new Event('input', { bubbles: true }));

          // Find the parent element that contains the buttons
          let buttonContainer: HTMLElement | null = textArea;
          let iterations = 0;
          const maxIterations = 5;
          
          while (iterations < maxIterations) {
            buttonContainer = buttonContainer.parentElement;
            if (!buttonContainer) break;
            
            const buttons = buttonContainer.querySelectorAll('button');
            if (buttons.length > 0) {
              break;
            }
            iterations++;
          }

          if (!buttonContainer) {
            console.error('Could not find button container');
            throw new Error('Could not find button container');
          }

          // Find and click the send button (usually the second button)
          const sendButton = buttonContainer.querySelectorAll('button')[1];
          if (!sendButton) {
            console.error('Send button not found');
            throw new Error('Send button not found');
          }

          sendButton.click();
        };

        return performEdit().catch(error => {
          console.error('Error in editMessageClaude:', error);
          throw error;
        });
      },
      args: [messageText, newMessage]
    });
  } catch (error) {
    console.error('editMessageClaude failed:', error);
    throw error;
  }
}

captureClaudeOrgId();

async function updateSidePanel(tabId: number, tabUrl?: string) {
  if (!tabUrl) return;
  const isClaude = new URL(tabUrl).origin === CLAUDE_ORIGIN;
  await chrome.sidePanel.setOptions(
    isClaude ? { tabId, path: 'index.html', enabled: true } : { tabId, enabled: false }
  );
}

chrome.tabs.onUpdated.addListener((tabId, _info, tab) => {
  updateSidePanel(tabId, tab.url).catch((error) => console.error('Error in onUpdated listener:', error));
});

chrome.tabs.onActivated.addListener(async (activeInfo) => {
  try {
    const tab = await chrome.tabs.get(activeInfo.tabId);
    await updateSidePanel(activeInfo.tabId, tab.url);
  } catch (error) {
    console.error('Error in onActivated listener:', error);
  }
});

chrome.sidePanel
  .setPanelBehavior({ openPanelOnActionClick: true })
  .catch((error) => console.error(error));
