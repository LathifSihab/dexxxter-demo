// The three quote webhooks. N8N_URL and DEMO_KEY come from config.js.
// Each call has a timeout. A failed call is retried once only where repeating it is harmless:
// the chat is stateless and "get" only reads. A draft or an owner action is never sent twice on its own.

class QuoteApiError extends Error {
  constructor(code) { super(code); this.code = code; }
}

async function postQuote(path, body, { timeoutMs, retries }) {
  for (let attempt = 0; ; attempt++) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      const res = await fetch(`${N8N_URL}/webhook/${path}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'ngrok-skip-browser-warning': 'true', 'X-Demo-Key': DEMO_KEY },
        body: JSON.stringify(body),
        signal: ctrl.signal
      });
      if (!res.ok) throw new QuoteApiError('http');
      return await res.json();
    } catch (err) {
      const code = err instanceof QuoteApiError ? err.code : err.name === 'AbortError' ? 'timeout' : 'connection';
      if (attempt >= retries) throw new QuoteApiError(code);
    } finally {
      clearTimeout(timer);
    }
  }
}

const postChat = (body) => postQuote('quote-chat', body, { timeoutMs: 20000, retries: 1 });
// Matching takes longer than a chat turn; a retry could create a second quote, so the page offers a button instead
const postDraft = (body) => postQuote('quote-draft', body, { timeoutMs: 45000, retries: 0 });
const postAction = (body) => postQuote('quote-action', body, { timeoutMs: 20000, retries: body.action === 'get' ? 1 : 0 });
