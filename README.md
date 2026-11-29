# Claude Branch Map 🌳

A Chrome side panel that shows **every branch of a claude.ai conversation** as a map –
and labels each branch with a short note, written by you or by Claude via the API.

Every time you edit an earlier prompt or retry an answer on claude.ai, the chat forks.
claude.ai only shows a tiny `‹ 1/2 ›` pager for that. This extension draws the whole tree,
marks the branch that is currently open, and lets you jump to any branch.

| Path view | Map view |
|:-:|:-:|
| <img src="assets/preview-path.png" alt="Path view: the open conversation with a fork and its three branch notes" width="360"> | <img src="assets/preview-map.png" alt="Map view: the conversation tree with one collapsed node per branch" width="360"> |

Fork of [ChatTree](https://github.com/rikardradovac/chat-tree) by rikardradovac (MIT).
ChatGPT support was removed so the extension no longer reads any login headers.

## Features

- **Two views** (the panel remembers the last one):
  - **Path**: the conversation as it is open in claude.ai, top to bottom. At every fork the
    alternatives are listed as cards with their note; the open one is marked *open*.
    Click another card to switch claude.ai to that branch
  - **Map**: the whole tree, including branches that are not open right now (dashed). One node is one
    branch up to the next fork; nodes start collapsed (*N messages* opens one, *Expand all* / *Collapse all* every one).
    Click a node to jump to that branch in claude.ai (*Jump here*) or edit its note; click a message in an
    open node to jump to it, edit it or reply to it as a new branch
- **✨ AI notes**: Claude (Haiku by default) writes a ≤12-word note per branch – what happens there and
  how it differs from its siblings. **✨ Note** on a branch card writes one; the header button
  (*N notes missing*) writes all missing or outdated ones at once
- **Notes follow the chat language**: a branch in which you write English gets an English note,
  a German branch a German one (configurable, see below)
- **Own notes and colours** per branch: ✎ on a branch card (or *Note & colour* on a map node).
  Own notes win over AI notes
- **Outdated marker** (*outdated* on the branch) when a branch has grown since its AI note was written
- Search (Ctrl/⌘+K), copy and export (Markdown, Obsidian, XML – including branch notes)

## Setup

Requirements: Node.js 22+, git, Chrome (or another Chromium browser).

```bash
git clone https://github.com/<you>/claude-branch-map.git
cd claude-branch-map
npm install

cp .env.example .env        # then put your key into .env
npm run build
```

Then open `chrome://extensions`, enable **Developer mode**, click **Load unpacked** and choose the `dist` folder.
Open a conversation on claude.ai and click the extension icon, or press **Alt+Shift+B** (change it at `chrome://extensions/shortcuts`).
The icon is only active on claude.ai; elsewhere it is greyed out. Chrome does not let extensions pin or hide their icon, so pinning stays up to you.
The panel belongs to that claude.ai tab: it hides when you switch to another tab and is back when you return.

After every code or `.env` change: `npm run build`, then click the reload icon of the extension in `chrome://extensions`.

### API key

AI notes need an Anthropic API key from [console.anthropic.com](https://console.anthropic.com).
API usage is billed separately from a Claude.ai subscription; with Haiku a note costs a fraction of a cent.
Set a monthly spending limit in the Console.

| Variable | Default | |
|---|---|---|
| `ANTHROPIC_API_KEY` | – | required for AI notes |
| `ANTHROPIC_MODEL` | `claude-haiku-5-5` | any Messages API model that supports `effort` (not Haiku 4.5 or Sonnet 4.5) |
| `SUMMARY_LANGUAGE_FROM_CHAT` | `true` | `true`: each AI note is written in the language you use in that branch (for a regenerated response without your own follow-up: the message it answers); `false`: always `SUMMARY_LANGUAGE` |
| `SUMMARY_LANGUAGE` | `English` | fallback language (branch is only code or mixed), or the fixed language when `SUMMARY_LANGUAGE_FROM_CHAT=false` |

`.env` is git-ignored. The key is baked into `dist/background.js` at build time (only that file),
so **never commit, zip or share `dist/`**. Without a key everything except AI notes still works.

## How it works

- The tree comes from claude.ai's own (unofficial) conversation endpoint
  `…/chat_conversations/<id>?tree=True`. If claude.ai changes it, loading may break.
- The open branch is derived from `current_leaf_message_uuid`.
- *Jump here* on another branch sets that value through claude.ai's own (unofficial) endpoint
  `PUT …/chat_conversations/<id>/current_leaf_message_uuid` and reloads the claude.ai tab
  (claude.ai no longer has ‹ › arrows to click). Then the chat is scrolled to the message by its id.
- Notes, colours and AI notes are stored in `chrome.storage.local` – only in this browser.
- For an AI note, the text of that branch (up to the next fork, max. ~6,000 characters),
  the message before the fork and the first lines of sibling branches are sent to `api.anthropic.com`.
  Nothing is sent anywhere else.

## Permissions

| Permission | Why |
|---|---|
| `storage` | branch notes (local) and the claude.ai organization ID (session) |
| `tabs`, `scripting` | read the open conversation URL; switch branches and scroll to messages inside the claude.ai tab |
| `webRequest` | read the organization ID from the **URL** of claude.ai's own API calls (no headers) |
| `sidePanel` | show the map |
| `https://claude.ai/*` | load the conversation tree and run the branch switch inside claude.ai tabs (no access to other sites, so the icon stays grey there) |
| `https://api.anthropic.com/*` | AI notes |

## Development

```bash
npm run build      # type check + build into dist/
```

Main files:

| File | |
|---|---|
| `src/background.ts` | claude.ai and Anthropic API calls |
| `src/utils/branches.ts` | branch detection, map segments and their layout, prompt for the AI note (incl. language rule) |
| `src/utils/branchStore.ts` | storage of notes, colours and AI notes |
| `src/components/ConversationTree.tsx` | panel: header, view switch, AI note queue |
| `src/components/PathView.tsx` | path view with fork cards |
| `src/components/BranchSheet.tsx` | sheet for note, AI note, colour, open in claude.ai |
| `src/components/SegmentNode.tsx` | map node for one branch (collapsible) and its branch menu |

## License

MIT – see [LICENSE](LICENSE).
