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
    await goToTargetClaude(request.messageId, request.pathIds, request.tabId, request.conversationId, request.graceMs, request.role);
    return {};
  },
  pageBranchClaude: async (request) => ({
    shows: await pageBranchClaude(request.pathIds, request.previousIds, request.tabId, request.conversationId),
  }),
  applyLeafClaude: async (request) => applyLeafClaude(request.leafId, request.conversationId),
  setCurrentLeafClaude: async (request) => ({ completed: true, ...(await setCurrentLeafClaude(request.leafId, request.tabId, request.conversationId)) }),
  timelineLeafClaude: async (request) => timelineLeafClaude(request.tabId, request.conversationId),
  reloadClaudeTab: async (request) => {
    const tab = await claudeTab(request.tabId, request.conversationId);
    if (!tab) return { gone: true };
    await chrome.tabs.reload(tab.tabId);
    await waitForTabComplete(tab.tabId);
    return { gone: false };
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

// The active claude.ai tab with an open conversation, and the organization
async function activeConversation() {
  const [currentTab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!currentTab?.url || currentTab.id === undefined) throw new Error('No active tab URL found');

  const url = new URL(currentTab.url);
  if (url.origin !== CLAUDE_ORIGIN || !url.pathname.startsWith('/chat/')) {
    throw new Error('Open a conversation on claude.ai first');
  }
  const conversationId = url.pathname.split('/').pop();

  const orgId = await getOrgId();
  if (!orgId) throw new Error('Claude organization not detected yet – reload the claude.ai tab');
  return { tabId: currentTab.id, orgId, conversationId };
}

// The claude.ai tab of a jump: the given tab as long as it still shows the same
// chat (null if it does not any more), without a tab id the active tab
async function claudeTab(tabId?: number, conversationId?: string) {
  if (typeof tabId !== 'number') {
    const active = await activeConversation();
    return active.conversationId ? { ...active, conversationId: active.conversationId } : null;
  }
  const tab = await chrome.tabs.get(tabId).catch(() => undefined);
  const url = tab?.url ? new URL(tab.url) : undefined;
  if (!url || url.origin !== CLAUDE_ORIGIN || !url.pathname.startsWith('/chat/')) return null;
  const shown = url.pathname.split('/').pop();
  if (!shown || (conversationId && shown !== conversationId)) return null;

  const orgId = await getOrgId();
  if (!orgId) throw new Error('Claude organization not detected yet – reload the claude.ai tab');
  return { tabId, orgId, conversationId: shown };
}

async function fetchConversationHistory() {
  const { orgId, conversationId } = await activeConversation();
  const response = await fetch(
    `${CLAUDE_ORG_PREFIX}${orgId}/chat_conversations/${conversationId}?tree=True&rendering_mode=messages&render_all_tools=true`,
    { method: 'GET', credentials: 'include' }
  );
  if (!response.ok) throw new Error(`claude.ai answered ${response.status}`);

  const data = await response.json();
  if (!data?.chat_messages) throw new Error('Unexpected response from claude.ai');
  return data;
}

// The note comes back as JSON with a single field, so nothing but the note
// (no preamble, no drafts) can end up in it.
const NOTE_FORMAT = {
  type: 'json_schema',
  schema: {
    type: 'object',
    properties: { note: { type: 'string', description: 'The finished note only' } },
    required: ['note'],
    additionalProperties: false,
  },
};

// The prompt asks for at most 12 words; a much longer answer is the model's
// drafting written into the note, not a note.
const NOTE_MAX_WORDS = 24;
const NOTE_MAX_CHARS = 200;
const isNoteTooLong = (note: string) =>
  note.length > NOTE_MAX_CHARS || note.split(/\s+/).filter(Boolean).length > NOTE_MAX_WORDS;

// Writes the AI note; asks once more if the answer is far too long for a note.
async function summarizeBranch(system: string, prompt: string): Promise<string> {
  if (!API_KEY) {
    throw new Error('No API key: create .env with ANTHROPIC_API_KEY and run npm run build again');
  }
  for (let attempt = 0; attempt < 2; attempt++) {
    const note = await requestNote(system, prompt);
    if (!isNoteTooLong(note)) return note;
    console.warn('AI note far too long, asking again:', note.length, 'characters');
  }
  throw new Error('Claude answered with a long text instead of a short note; try again');
}

// Calls the Anthropic Messages API with the key from .env.
async function requestNote(system: string, prompt: string): Promise<string> {
  const response = await fetch(ANTHROPIC_API_URL, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-api-key': API_KEY,
      'anthropic-version': '2023-06-01',
      'anthropic-dangerous-direct-browser-access': 'true',
    },
    // Current models think before they answer, and thinking counts towards
    // max_tokens: leave room for it. Effort 'medium' (Haiku 5.5's default):
    // with 'low' the model sometimes skipped thinking and wrote its drafts
    // and corrections into the note instead.
    body: JSON.stringify({
      model: MODEL,
      max_tokens: 4096,
      output_config: { effort: 'medium', format: NOTE_FORMAT },
      system,
      messages: [{ role: 'user', content: prompt }],
    }),
  });

  const body = await response.json().catch(() => null);
  if (!response.ok) {
    throw new Error(body?.error?.message || `Anthropic API answered ${response.status}`);
  }
  if (body?.stop_reason === 'refusal') {
    throw new Error('Claude declined to write a note for this branch');
  }
  const text = (body?.content || [])
    .filter((block: any) => block.type === 'text')
    .map((block: any) => block.text)
    .join(' ')
    .trim();
  if (!text || body?.stop_reason === 'max_tokens') {
    throw new Error(
      body?.stop_reason === 'max_tokens'
        ? 'Answer cut off: the model used its token limit before writing the note'
        : `Empty answer from the API (stop reason: ${body?.stop_reason || 'unknown'})`
    );
  }
  let note: unknown;
  try {
    note = JSON.parse(text)?.note;
  } catch {
    note = undefined;
  }
  if (typeof note !== 'string' || !note.trim()) {
    throw new Error('Unexpected answer from the API: no note in it');
  }
  return note.trim().replace(/^["„“]+|["“”]+$/g, '');
}

// Switch the branch the way claude.ai shows it: claude.ai's own (unofficial,
// undocumented) action for the current leaf, ConversationService/PerformAction
// with set_current_leaf, sent inside the page like the page's own requests.
// Its outcome arrives on the chat's timeline, so a timeline that asks for
// outcomes is opened first; if no outcome comes there within 6 s, a new
// timeline is read, which starts with the latest outcomes and the current
// leaf. 'applied': the open page switches within seconds.
// 'refused': claude.ai keeps the chat on its branch (some chats answer
// "ccrproxy_set_current_leaf_unsupported"; their page never followed a switch).
// 'unknown': no answer (e.g. an older claude.ai page); the caller falls back to
// the REST endpoint and waits.
async function applyLeafClaude(leafId: string, conversationId?: string) {
  if (typeof leafId !== 'string' || !leafId) throw new Error('No message to switch to');
  const tab = await claudeTab();
  if (!tab) throw new Error('Open a conversation on claude.ai first');
  if (conversationId && tab.conversationId !== conversationId) {
    throw new Error('the claude.ai tab shows another chat than the panel; reload the panel');
  }

  const [injection] = await chrome.scripting.executeScript({
    target: { tabId: tab.tabId },
    func: async (orgId: string, chatId: string, leaf: string) => {
      const RPC = '/claudeai-rpc/anthropic.bard.api.v1alpha.ConversationService/';
      const headers = {
        'connect-protocol-version': '1',
        'x-organization-uuid': orgId,
        'anthropic-client-platform': 'web_claude_ai',
      };
      // Protobuf by hand, only as far as needed
      const encoder = new TextEncoder();
      const varint = (value: number) => {
        const bytes: number[] = [];
        while (value > 127) {
          bytes.push((value % 128) | 128);
          value = Math.floor(value / 128);
        }
        bytes.push(value);
        return bytes;
      };
      const bytesField = (no: number, bytes: number[]) => [...varint(no * 8 + 2), ...varint(bytes.length), ...bytes];
      const textField = (no: number, value: string) => bytesField(no, [...encoder.encode(value)]);
      const numberField = (no: number, value: number) => [...varint(no * 8), ...varint(value)];
      type Field = { no: number; value: number | Uint8Array };
      const readFields = (bytes: Uint8Array): Field[] => {
        const fields: Field[] = [];
        let at = 0;
        const read = () => {
          let value = 0;
          for (let factor = 1; ; factor *= 128) {
            if (at >= bytes.length) throw new Error('truncated answer');
            const byte = bytes[at++];
            value += (byte % 128) * factor;
            if (byte < 128) return value;
          }
        };
        while (at < bytes.length) {
          const key = read();
          const no = Math.floor(key / 8);
          const wire = key % 8;
          if (wire === 0) fields.push({ no, value: read() });
          else if (wire === 2) {
            const length = read();
            fields.push({ no, value: bytes.subarray(at, at + length) });
            at += length;
          } else if (wire === 1) at += 8;
          else if (wire === 5) at += 4;
          else throw new Error('unexpected answer');
        }
        return fields;
      };
      const get = (bytes: unknown, no: number) =>
        bytes instanceof Uint8Array ? readFields(bytes).find((field) => field.no === no)?.value : undefined;
      const all = (bytes: unknown, no: number) =>
        bytes instanceof Uint8Array ? readFields(bytes).filter((field) => field.no === no).map((field) => field.value) : [];
      const asText = (bytes: unknown) => (bytes instanceof Uint8Array ? new TextDecoder().decode(bytes) : '');

      type Outcome = { outcome: 'applied' | 'refused' | 'unknown'; reason: string };
      const sessionId = crypto.randomUUID();
      // MutationAck: high_water_mark (1) = MutationId { session_id (1) }, applied (2),
      // error (3) → MutationError.error (1) → StreamError { type (1), message (2) }
      const ackOutcome = (ack: unknown): Outcome | null => {
        if (asText(get(get(ack, 1), 1)) !== sessionId) return null; // another client's action
        if (get(ack, 2) === 1) return { outcome: 'applied', reason: '' };
        const error = get(get(ack, 3), 1);
        const reason = [asText(get(error, 1)), asText(get(error, 2))].filter(Boolean).join(': ').slice(0, 200);
        return { outcome: 'refused', reason: reason || 'refused without a reason' };
      };
      // PerformActionRequest: header (1) = ActionHeader { mutation_id (1) = MutationId
      // { session_id (1), version (2) }, conversation_id (2) }, set_current_leaf (23)
      // = SetCurrentLeaf { current_leaf_message_id (1) }
      const perform = async (): Promise<Outcome | null> => {
        const header = [...bytesField(1, [...textField(1, sessionId), ...numberField(2, 1)]), ...textField(2, chatId)];
        const response = await fetch(RPC + 'PerformAction', {
          method: 'POST',
          credentials: 'include',
          headers: { ...headers, 'content-type': 'application/proto' },
          body: new Uint8Array([...bytesField(1, header), ...bytesField(23, textField(1, leaf))]),
        });
        const bytes = new Uint8Array(await response.arrayBuffer());
        if (!response.ok) {
          let detail = '';
          try {
            const json = JSON.parse(new TextDecoder().decode(bytes));
            detail = [json.code, json.message].filter(Boolean).join(': ');
          } catch {
            // not a Connect error
          }
          return { outcome: 'unknown', reason: `set_current_leaf: HTTP ${response.status}${detail ? ` (${detail.slice(0, 160)})` : ''}` };
        }
        // An immediate ack is possible (PerformActionResponse.ack, 1); usually it comes on the timeline
        return ackOutcome(get(bytes, 1));
      };

      // StreamTimelineRequest: conversation_id (1), outcome_acks (3, true),
      // display_language (5), existing_only (6, true), timezone (8)
      const message = [
        ...textField(1, chatId),
        ...numberField(3, 1),
        ...textField(5, navigator.language || 'en-US'),
        ...numberField(6, 1),
        ...textField(8, Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'),
      ];
      const body = new Uint8Array(5 + message.length);
      new DataView(body.buffer).setUint32(1, message.length);
      body.set(message, 5);

      // Opens a timeline and hands each StreamEvent to onEvent until it returns
      // an outcome. 'aborted' when the signal ends it
      const readTimeline = async (
        signal: AbortSignal,
        onEvent: (event: Uint8Array) => Promise<Outcome | null> | Outcome | null,
      ): Promise<Outcome | 'aborted'> => {
        try {
          const response = await fetch(RPC + 'StreamTimeline', {
            method: 'POST',
            credentials: 'include',
            headers: { ...headers, 'content-type': 'application/connect+proto' },
            body,
            signal,
          });
          if (!response.ok || !response.body) return { outcome: 'unknown', reason: `timeline: HTTP ${response.status}` };
          const reader = response.body.getReader();
          let buffer = new Uint8Array(0);
          const frameLength = () =>
            buffer.length < 5 ? Infinity : new DataView(buffer.buffer, buffer.byteOffset).getUint32(1);
          for (;;) {
            // A frame: flags (1 byte), length (4 bytes), message
            while (buffer.length < 5 + frameLength()) {
              const { value, done } = await reader.read();
              if (done) return { outcome: 'unknown', reason: 'the timeline ended before claude.ai answered' };
              const joined = new Uint8Array(buffer.length + value.length);
              joined.set(buffer);
              joined.set(value, buffer.length);
              buffer = joined;
            }
            const length = frameLength();
            const flags = buffer[0];
            let frame = buffer.slice(5, 5 + length);
            buffer = buffer.slice(5 + length);
            if (flags & 2) {
              return { outcome: 'unknown', reason: `the timeline ended: ${new TextDecoder().decode(frame).slice(0, 160)}` };
            }
            if (flags & 1) {
              const unzipped = new Blob([frame]).stream().pipeThrough(new DecompressionStream('gzip'));
              frame = new Uint8Array(await new Response(unzipped).arrayBuffer());
            }
            const event = get(frame, 1); // StreamTimelineResponse.event
            if (!(event instanceof Uint8Array)) continue;
            const outcome = await onEvent(event);
            if (outcome) return outcome;
          }
        } catch (error: any) {
          if (error?.name === 'AbortError') return 'aborted';
          return { outcome: 'unknown', reason: error?.message || String(error) };
        }
      };
      const LATE = 'claude.ai did not confirm the switch in time';

      // 1. A live timeline: once it has sent the chat, send the action and
      // wait for its outcome (StreamEvent.mutation_ack, 5, or
      // ConversationUpdate.mutation_acks, 20, in an update, 1)
      const live = new AbortController();
      let timer = setTimeout(() => live.abort(), 15000);
      let sent = false;
      let result: Outcome | 'aborted';
      try {
        result = await readTimeline(live.signal, async (event) => {
          let update = false;
          for (const { no, value } of readFields(event)) {
            const acks = no === 5 ? [value] : no === 1 ? all(value, 20) : [];
            for (const ack of acks) {
              const outcome = sent ? ackOutcome(ack) : null;
              if (outcome) return outcome;
            }
            if (no === 1) update = true;
          }
          if (update && !sent) {
            sent = true;
            // A moment for the timeline to follow the chat before the action
            await new Promise((resolve) => setTimeout(resolve, 500));
            const outcome = await perform();
            if (outcome) return outcome;
            clearTimeout(timer);
            timer = setTimeout(() => live.abort(), 6000);
          }
          return null;
        });
      } finally {
        clearTimeout(timer);
        live.abort(); // the timeline stays open otherwise
      }
      if (result === 'aborted') result = { outcome: 'unknown', reason: sent ? LATE : 'the timeline did not answer' };
      if (!sent || result.outcome !== 'unknown') return result;

      // 2. No outcome on the live timeline: a new timeline starts with the
      // latest outcomes and the current leaf
      const fresh = new AbortController();
      const freshTimer = setTimeout(() => fresh.abort(), 15000);
      try {
        const later = await readTimeline(fresh.signal, (event) => {
          const update = get(event, 1);
          if (!(update instanceof Uint8Array)) return null;
          for (const ack of all(update, 20)) {
            const outcome = ackOutcome(ack);
            if (outcome) return outcome;
          }
          // Conversation (2) → current_leaf_message_id (7)
          if (asText(get(get(update, 2), 7)) === leaf) return { outcome: 'applied', reason: '' };
          return { outcome: 'unknown', reason: result.reason };
        });
        return later === 'aborted' || later.outcome === 'unknown' ? result : later;
      } finally {
        clearTimeout(freshTimer);
        fresh.abort();
      }
    },
    args: [tab.orgId, tab.conversationId, leafId],
  });
  const result = injection?.result;
  return {
    tabId: tab.tabId,
    conversationId: tab.conversationId,
    outcome: result?.outcome ?? 'unknown',
    reason: result ? result.reason : 'no answer from the page',
  };
}

// Store the switch the way claude.ai's REST API keeps it: its own (unofficial,
// undocumented) endpoint for the conversation's current leaf, which the panel
// reads. The request runs inside the claude.ai page, like the page's own
// requests. The page itself shows the branch only once its timeline has it
// (see applyLeafClaude and timelineLeafClaude).
async function setCurrentLeafClaude(leafId: string, tabId?: number, conversationId?: string) {
  if (typeof leafId !== 'string' || !leafId) throw new Error('No message to switch to');
  const tab = await claudeTab(tabId, conversationId);
  if (!tab) throw new Error('the claude.ai tab no longer shows this chat');

  const [injection] = await chrome.scripting.executeScript({
    target: { tabId: tab.tabId },
    func: async (path: string, leaf: string) => {
      try {
        const response = await fetch(path, {
          method: 'PUT',
          credentials: 'include',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ current_leaf_message_uuid: leaf }),
        });
        return { ok: response.ok, status: response.status, error: '' };
      } catch (error: any) {
        return { ok: false, status: 0, error: error?.message || String(error) };
      }
    },
    args: [`/api/organizations/${tab.orgId}/chat_conversations/${tab.conversationId}/current_leaf_message_uuid`, leafId],
  });
  const outcome = injection?.result;
  if (!outcome?.ok) {
    const reason = outcome?.status ? `HTTP ${outcome.status}` : outcome?.error || 'no answer';
    throw new Error(`claude.ai did not accept the branch switch (${reason})`);
  }
  return { tabId: tab.tabId, conversationId: tab.conversationId };
}

// The branch the claude.ai page shows when it loads. The page loads a chat
// through claude.ai's (unofficial, undocumented) ConversationService/StreamTimeline
// call, not through the REST endpoint above. After a switch, that timeline keeps
// the previous leaf for minutes, sometimes much longer, while the REST endpoint
// already has the new one; reloading the page does not change this. Used when
// claude.ai's own set_current_leaf action gave no answer (see applyLeafClaude).
// Reads the first update of
// the timeline and returns its current leaf (null with a reason if it cannot).
async function timelineLeafClaude(tabId?: number, conversationId?: string) {
  const tab = await claudeTab(tabId, conversationId);
  if (!tab) return { gone: true, leaf: null, reason: 'the claude.ai tab no longer shows this chat' };

  const [injection] = await chrome.scripting.executeScript({
    target: { tabId: tab.tabId },
    func: async (orgId: string, chatId: string) => {
      const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
      const encoder = new TextEncoder();
      const varint = (value: number) => {
        const bytes: number[] = [];
        while (value > 127) {
          bytes.push((value % 128) | 128);
          value = Math.floor(value / 128);
        }
        bytes.push(value);
        return bytes;
      };
      const text = (field: number, value: string) => {
        const bytes = encoder.encode(value);
        return [...varint(field * 8 + 2), ...varint(bytes.length), ...bytes];
      };
      // StreamTimelineRequest: conversation_id (1), display_language (5),
      // existing_only (6, true), timezone (8)
      const message = [
        ...text(1, chatId),
        ...text(5, navigator.language || 'en-US'),
        ...varint(6 * 8), 1,
        ...text(8, Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'),
      ];
      // Connect envelope: flags (none), message length, message
      const body = new Uint8Array(5 + message.length);
      new DataView(body.buffer).setUint32(1, message.length);
      body.set(message, 5);

      // Protobuf, only as far as needed: the bytes of a length-delimited field
      const readVarint = (bytes: Uint8Array, at: number): [number, number] => {
        let value = 0;
        for (let factor = 1; at < bytes.length; factor *= 128) {
          const byte = bytes[at++];
          value += (byte % 128) * factor;
          if (byte < 128) return [value, at];
        }
        throw new Error('truncated answer');
      };
      const field = (bytes: Uint8Array, wanted: number): Uint8Array | null => {
        for (let at = 0; at < bytes.length; ) {
          const [key, next] = readVarint(bytes, at);
          at = next;
          const wire = key % 8;
          if (wire === 0) at = readVarint(bytes, at)[1];
          else if (wire === 1) at += 8;
          else if (wire === 5) at += 4;
          else if (wire === 2) {
            const [length, start] = readVarint(bytes, at);
            at = start + length;
            if (Math.floor(key / 8) === wanted) return bytes.subarray(start, at);
          } else {
            throw new Error('unexpected answer');
          }
        }
        return null;
      };
      const frameLength = (bytes: Uint8Array) =>
        bytes.length < 5 ? Infinity : new DataView(bytes.buffer, bytes.byteOffset).getUint32(1);

      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 20000);
      try {
        const response = await fetch('/claudeai-rpc/anthropic.bard.api.v1alpha.ConversationService/StreamTimeline', {
          method: 'POST',
          credentials: 'include',
          headers: {
            'content-type': 'application/connect+proto',
            'connect-protocol-version': '1',
            'x-organization-uuid': orgId,
            'anthropic-client-platform': 'web_claude_ai',
          },
          body,
          signal: controller.signal,
        });
        if (!response.ok || !response.body) return { leaf: null, reason: `HTTP ${response.status}` };

        const reader = response.body.getReader();
        let buffer = new Uint8Array(0);
        for (let frames = 0; frames < 10; frames++) {
          // A frame: flags (1 byte), length (4 bytes), message
          while (buffer.length < 5 + frameLength(buffer)) {
            const { value, done } = await reader.read();
            if (done) return { leaf: null, reason: 'the timeline ended without the chat' };
            const joined = new Uint8Array(buffer.length + value.length);
            joined.set(buffer);
            joined.set(value, buffer.length);
            buffer = joined;
          }
          const length = frameLength(buffer);
          const flags = buffer[0];
          let frame = buffer.slice(5, 5 + length);
          buffer = buffer.slice(5 + length);
          if (flags & 2) {
            return { leaf: null, reason: `the timeline ended: ${new TextDecoder().decode(frame).slice(0, 160)}` };
          }
          if (flags & 1) {
            const unzipped = new Blob([frame]).stream().pipeThrough(new DecompressionStream('gzip'));
            frame = new Uint8Array(await new Response(unzipped).arrayBuffer());
          }
          // StreamTimelineResponse.event (1) → StreamEvent.update (1)
          // → ConversationUpdate.conversation (2) → Conversation.current_leaf_message_id (7)
          let node: Uint8Array | null = frame;
          for (const wanted of [1, 1, 2]) node = node && field(node, wanted);
          if (!node) continue; // a heartbeat or another event
          const leaf = field(node, 7);
          const id = leaf ? new TextDecoder().decode(leaf) : '';
          return UUID.test(id) ? { leaf: id, reason: '' } : { leaf: null, reason: 'no current leaf in the timeline' };
        }
        return { leaf: null, reason: 'no chat update in the timeline' };
      } catch (error: any) {
        return { leaf: null, reason: error?.name === 'AbortError' ? 'the timeline did not answer' : error?.message || String(error) };
      } finally {
        clearTimeout(timer);
        controller.abort(); // the timeline stays open otherwise
      }
    },
    args: [tab.orgId, tab.conversationId],
  });
  const result = injection?.result;
  return { gone: false, leaf: result?.leaf ?? null, reason: result ? result.reason : 'no answer from the page' };
}

// Resolves when the tab has finished loading (or after 15 s)
function waitForTabComplete(tabId: number): Promise<void> {
  return new Promise((resolve) => {
    const listener = (id: number, info: { status?: string }) => {
      if (id === tabId && info.status === 'complete') done();
    };
    const timer = setTimeout(() => done(), 15000);
    function done() {
      clearTimeout(timer);
      chrome.tabs.onUpdated.removeListener(listener);
      resolve();
    }
    chrome.tabs.onUpdated.addListener(listener);
  });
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


    const results = await chrome.scripting.executeScript({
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

        // Resolves when the page changed after a click, or after 3 s at the latest
        const waitForDomChange = (): Promise<void> => {
          return new Promise((resolve) => {
            const timer = setTimeout(() => {
              observer.disconnect();
              resolve();
            }, 3000);
            const observer = new MutationObserver((mutations) => {
              if (mutations.some(m => 
                  m.type === 'childList' && (m.addedNodes.length > 0 || m.removedNodes.length > 0) ||
                  (m.type === 'attributes' && ['style', 'class'].includes(m.attributeName || '')))) {
                clearTimeout(timer);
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

              if (!element) {
                throw new Error('this message was not found on the claude.ai page');
              }
              const message = element;

              // claude.ai's ‹ › arrows sit next to a "1 / 2" counter. Look for it close
              // to the button (not in the message itself), so a changed claude.ai page
              // fails here instead of clicking some other button.
              const nextToCounter = (button: Element) => {
                let current = button.parentElement;
                for (let depth = 0; depth < 3 && current; depth++, current = current.parentElement) {
                  if (current.contains(message)) return false;
                  if (/\b\d+\s*\/\s*\d+\b/.test(current.textContent || '')) return true;
                }
                return false;
              };

              const buttons = findButtons(element);
              const button = buttons?.[buttonIndex];
              if (!button || !nextToCounter(button)) {
                throw new Error("claude.ai's ‹ › arrows were not found next to this message");
              }

              // Watch the page before clicking, so an immediate change is not missed
              const changed = waitForDomChange();
              button.click();
              await changed;
            }
            return { ok: true, error: '' };
          } catch (error: any) {
            console.error('Error processing steps:', error);
            return { ok: false, error: error?.message || String(error) };
          }
        };

        return processSteps();
      },
      args: [stepsToTake]
    });
    const outcome = results[0]?.result;
    if (!outcome?.ok) throw new Error(outcome?.error || 'switching the branch on claude.ai failed');
  } catch (error) {
    console.error('selectBranchClaude failed:', error);
    throw error;
  }
}

// Which branch the claude.ai page shows right now, judged by the messages it has
// rendered (only those near the viewport): 'target' if one of them is on
// `pathIds` but not on `previousIds`, 'other' if one is not on `pathIds`,
// 'unknown' if all are on both, 'gone' if the tab left the chat. The open page
// follows claude.ai's timeline by itself, without a reload.
async function pageBranchClaude(pathIds: string[] = [], previousIds: string[] = [], tabId?: number, conversationId?: string) {
  const tab = await claudeTab(tabId, conversationId);
  if (!tab) return 'gone';
  const [injection] = await chrome.scripting.executeScript({
    target: { tabId: tab.tabId },
    func: (path: string[], previous: string[]) => {
      const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;
      const onPath = new Set(path);
      const before = new Set(previous);
      const ids = [...document.querySelectorAll('[data-testid="user-message"], [data-testid="assistant-message"]')]
        .map((el) => (el.id.match(UUID) || [])[0])
        .filter((id): id is string => Boolean(id));
      if (ids.some((id) => !onPath.has(id))) return 'other';
      if (ids.some((id) => !before.has(id))) return 'target';
      return 'unknown';
    },
    args: [pathIds, previousIds],
  });
  return injection?.result ?? 'unknown';
}

// Scrolls claude.ai to a message. claude.ai renders only the messages near the
// visible part of the chat, each with its message id as element id. If the
// message is not rendered, the chat is scrolled towards it (its position in
// `pathIds`, the open branch in order) until claude.ai renders it.
// `graceMs`: how long the page may show another branch before giving up (after
// a reload claude.ai first paints its stored copy of the chat, then the server's).
// `role`: 'human' or 'assistant'. claude.ai's hub client gives a reply element
// the id of the message it answers, not its own.
async function goToTargetClaude(
  messageId: string,
  pathIds: string[] = [],
  tabId?: number,
  conversationId?: string,
  graceMs = 1500,
  role = '',
) {
  if (typeof messageId !== 'string' || !messageId) throw new Error('No message to scroll to');
  const tab = await claudeTab(tabId, conversationId);
  if (!tab) throw new Error('the claude.ai tab no longer shows this chat');

  const [injection] = await chrome.scripting.executeScript({
    target: { tabId: tab.tabId },
    func: async (id: string, path: string[], grace: number, targetRole: string) => {
      const MESSAGE = '[data-testid="user-message"], [data-testid="assistant-message"]';
      const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;
      const position = new Map(path.map((messageId, index) => [messageId, index]));
      const wanted = position.get(id);
      const answered = wanted ? path[wanted - 1] : ''; // the message a reply answers
      const idOf = (el: Element) => (el.id.match(UUID) || [])[0] || '';
      const kindOf = (el: Element) => el.getAttribute('data-testid') || '';
      const rendered = () => [...document.querySelectorAll(MESSAGE)];
      const findTarget = () => {
        const all = rendered();
        if (targetRole === 'assistant') {
          return all.find((el) => kindOf(el) === 'assistant-message' && (idOf(el) === id || (answered !== '' && idOf(el) === answered)));
        }
        if (targetRole === 'human') return all.find((el) => kindOf(el) === 'user-message' && idOf(el) === id);
        return all.find((el) => idOf(el) === id);
      };
      const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

      // The scrolling container of the chat
      const scroller = (): HTMLElement | null => {
        for (let el = document.querySelector(MESSAGE)?.parentElement; el; el = el.parentElement) {
          const { overflowY } = getComputedStyle(el);
          if ((overflowY === 'auto' || overflowY === 'scroll') && el.scrollHeight > el.clientHeight) return el;
        }
        return document.querySelector<HTMLElement>('[data-testid="pane-scroller"]');
      };

      // Never fight the reader: stop as soon as they scroll, click or type
      let readerActed = false;
      const onReader = (event: Event) => {
        if (event.isTrusted) readerActed = true;
      };
      const readerEvents = ['wheel', 'touchstart', 'keydown', 'mousedown'];
      readerEvents.forEach((type) => window.addEventListener(type, onReader, { capture: true, passive: true }));
      // The result, with what the page showed at the end
      const finish = (result: 'found' | 'stopped' | 'missing' | 'other-branch') => {
        readerEvents.forEach((type) => window.removeEventListener(type, onReader, { capture: true }));
        const ids = rendered().map(idOf).filter(Boolean);
        return {
          result,
          rendered: ids.length,
          foreign: path.length ? ids.filter((x) => !position.has(x)).length : 0,
          scrollable: Boolean(scroller()),
        };
      };

      // claude.ai keeps the chat pinned to the bottom while it loads. A wheel
      // event first tells it that someone wants to scroll away from the bottom.
      const scrollBoxTo = (box: HTMLElement, top: number) => {
        box.dispatchEvent(new WheelEvent('wheel', { deltaY: top < box.scrollTop ? -120 : 120, bubbles: true, cancelable: true }));
        box.scrollTop = top;
      };
      const inView = (el: Element) => {
        const box = scroller();
        if (!el.isConnected || !box) return false;
        const r = el.getBoundingClientRect();
        const b = box.getBoundingClientRect();
        return r.bottom > b.top + 20 && r.top < b.bottom - 20;
      };

      // After a reload: wait until the chat is rendered and stopped growing (max 8 s)
      if (!findTarget()) {
        let lastHeight = -1;
        let stableSince = Date.now();
        for (const started = Date.now(); Date.now() - started < 8000; ) {
          if (readerActed) return finish('stopped');
          const height = scroller()?.scrollHeight ?? -1;
          if (height !== lastHeight || !rendered().length) {
            lastHeight = height;
            stableSince = Date.now();
          } else if (Date.now() - stableSince > 800) {
            break;
          }
          await wait(200);
        }
      }

      // Messages of another branch on the page: claude.ai does not show the branch
      // in `path` (yet). The page may still switch: wait without scrolling, and
      // give up only if it stays so for `grace` ms.
      const showsOtherBranch = () =>
        path.length > 0 && rendered().some((el) => idOf(el) && !position.has(idOf(el)));
      let otherSince: number | null = null;

      let swept = false;
      for (let attempt = 0; attempt < 60; attempt++) {
        if (readerActed) return finish('stopped');
        const target = findTarget();
        if (!target && showsOtherBranch()) {
          otherSince ??= Date.now();
          if (Date.now() - otherSince >= grace) return finish('other-branch');
          attempt--; // waiting for the page is no attempt
          await wait(250);
          continue;
        }
        otherSince = null;
        if (target) {
          const box = scroller();
          if (box) {
            const r = target.getBoundingClientRect();
            const b = box.getBoundingClientRect();
            scrollBoxTo(box, box.scrollTop + (r.top + r.height / 2) - (b.top + b.height / 2));
          } else {
            target.scrollIntoView({ block: 'center' });
          }
          // Done only if it stays in view (claude.ai may still pull the chat down)
          await wait(500);
          if (readerActed) return finish('stopped');
          if (inView(target)) return finish('found');
          continue;
        }
        const box = scroller();
        if (box) {
          const shown = rendered().map((el) => position.get(idOf(el))).filter((i): i is number => i !== undefined);
          if (wanted !== undefined && shown.length) {
            // Scroll towards the message, further the further away it is
            const first = Math.min(...shown);
            const last = Math.max(...shown);
            const perMessage = box.clientHeight / shown.length;
            if (wanted < first) {
              scrollBoxTo(box, box.scrollTop - Math.max(box.clientHeight * 0.6, (first - wanted) * perMessage));
            } else if (wanted > last) {
              scrollBoxTo(box, box.scrollTop + Math.max(box.clientHeight * 0.6, (wanted - last) * perMessage));
            }
          } else if (wanted !== undefined) {
            scrollBoxTo(box, (wanted / Math.max(1, path.length - 1)) * (box.scrollHeight - box.clientHeight));
          } else if (!swept) {
            scrollBoxTo(box, 0); // position unknown: go through the chat from the top
            swept = true;
          } else {
            scrollBoxTo(box, box.scrollTop + box.clientHeight * 0.8);
          }
        }
        await wait(250); // the page renders the messages that came into view
      }
      return finish('missing');
    },
    args: [messageId, pathIds, Math.min(Math.max(Number(graceMs) || 0, 500), 20000), String(role || '')],
  });
  // 'stopped': the reader took over scrolling, which is fine
  const outcome = injection?.result;
  const shown = outcome
    ? `${outcome.foreign} of ${outcome.rendered} messages on the page are on another branch${outcome.scrollable ? '' : ', no scrollable chat found'}`
    : 'no answer from the page';
  if (outcome?.result === 'other-branch') {
    throw new Error(`claude.ai still shows another branch (${shown})`);
  }
  if (!outcome || outcome.result === 'missing') {
    throw new Error(`this message is not shown on the claude.ai page right now (${shown})`);
  }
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

// The side panel exists only per tab, and only on claude.ai (there is no global
// panel in the manifest). Chrome hides it when you switch to another tab and
// shows it again when you come back to a claude.ai tab where it was open.
// The toolbar icon follows: in colour on claude.ai, greyed out elsewhere
// (extensions cannot pin or hide their icon themselves).
async function updateSidePanel(tabId: number, tabUrl?: string) {
  if (!tabUrl) return;
  const isClaude = URL.canParse(tabUrl) && new URL(tabUrl).origin === CLAUDE_ORIGIN;
  const shortcut = isClaude ? await openShortcut() : '';
  await Promise.all([
    chrome.sidePanel.setOptions(
      isClaude ? { tabId, path: 'index.html', enabled: true } : { tabId, enabled: false }
    ),
    isClaude ? chrome.action.enable(tabId) : chrome.action.disable(tabId),
    chrome.action.setTitle({
      tabId,
      title: isClaude ? `Claude Branch Map${shortcut ? ` (${shortcut})` : ''}` : 'Claude Branch Map – only on claude.ai',
    }),
  ]);
}

// The keyboard shortcut that opens the panel ("commands" in the manifest; it
// can be changed at chrome://extensions/shortcuts), '' if none is set
async function openShortcut() {
  const commands = await chrome.commands.getAll().catch(() => []);
  return commands.find((command) => command.name === 'open-branch-map')?.shortcut || '';
}

// The shortcut opens the panel on a claude.ai tab. sidePanel.open must run
// straight in the listener, as the answer to the key press
chrome.commands.onCommand.addListener((command, tab) => {
  if (command !== 'open-branch-map' || tab?.id === undefined) return;
  // Not on claude.ai: the tab has no panel, so there is nothing to open
  chrome.sidePanel.open({ tabId: tab.id }).catch(() => undefined);
});

// Tabs that were already open when the extension started have had no update yet
async function updateAllSidePanels() {
  const tabs = await chrome.tabs.query({});
  await Promise.all(tabs.map((tab) => (tab.id === undefined ? undefined : updateSidePanel(tab.id, tab.url))));
}

updateAllSidePanels().catch((error) => console.error('Error setting up the side panels:', error));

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
