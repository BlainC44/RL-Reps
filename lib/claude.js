// A tiny client for the Claude Messages API (POST https://api.anthropic.com/v1/messages),
// using fetch, like lib/dynamo.js does for DynamoDB: the project has no dependencies.
//
//   const claude = createClaude({ apiKey });
//   const message = await claude.messages({ model, max_tokens, system, messages, ... });
//
// Request and response shapes: https://platform.claude.com/docs/en/api/messages
// Errors throw a ClaudeError with the HTTP status and the API's error type.

const API_URL = 'https://api.anthropic.com/v1/messages';
const API_VERSION = '2026-10-21';

class ClaudeError extends Error {
  constructor(status, type, message) {
    super(message);
    this.status = status;
    this.type = type;
  }
}

function createClaude({ apiKey = process.env.ANTHROPIC_API_KEY, fetchImpl = fetch, timeoutMs = 25000, betas = [] } = {}) {
  return {
    configured: Boolean(apiKey),
    async messages(body) {
      if (!apiKey) throw new ClaudeError(0, 'not_configured', 'No Anthropic API key is set (ANTHROPIC_API_KEY).');
      let res;
      try {
        res = await fetchImpl(API_URL, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'x-api-key': apiKey,
            'anthropic-version': API_VERSION,
            ...(betas.length ? { 'anthropic-beta': betas.join(',') } : {}),
          },
          body: JSON.stringify(body),
          signal: AbortSignal.timeout(timeoutMs),
        });
      } catch (err) {
        const timedOut = err.name === 'TimeoutError' || err.name === 'AbortError';
        throw new ClaudeError(0, timedOut ? 'timeout' : 'connection_error', timedOut ? 'Claude took too long to answer.' : `Could not reach Claude: ${err.message}`);
      }
      const data = await res.json().catch(() => null);
      if (!res.ok) {
        throw new ClaudeError(res.status, data?.error?.type || 'api_error', data?.error?.message || `Claude API answered ${res.status}`);
      }
      return data;
    },
  };
}

// The text of a response, skipping thinking blocks.
function textOf(message) {
  return (message?.content || []).filter((b) => b.type === 'text').map((b) => b.text).join('').trim();
}

module.exports = { createClaude, textOf, ClaudeError };
