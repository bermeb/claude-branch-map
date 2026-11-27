# Privacy – Claude Branch Map

- The extension reads the conversation that is open on claude.ai, using your existing claude.ai session.
- Branch notes, colours and AI notes are stored locally in your browser (`chrome.storage.local`).
- Only when you request an AI note, the text of that branch plus a little context is sent to the
  Anthropic API (`api.anthropic.com`) with your own API key.
- No other servers, no analytics, no tracking. No login headers or tokens are read.
