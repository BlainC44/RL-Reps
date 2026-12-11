// A tiny client for Amazon Bedrock's Converse API, with no SDK (the app has no
// dependencies): signs requests with lib/aws.js, using the Lambda function's own IAM role.
//
//   const bedrock = createBedrock({ region });
//   const reply = await bedrock.converse({ modelId, system, messages, inferenceConfig });
//
// Request and response shapes: https://docs.aws.amazon.com/bedrock/latest/APIReference/API_runtime_Converse.html
// Errors throw a BedrockError with the HTTP status and the error type AWS sent.

const { signRequest, getCredentials } = require('./aws');

class BedrockError extends Error {
  constructor(status, type, message) {
    super(message);
    this.status = status;
    this.type = type;
  }
}

function createBedrock({ region = process.env.AWS_REGION || 'us-east-2', fetchImpl = fetch, credentials, timeoutMs = 25000 } = {}) {
  return {
    // Lambda always sets AWS_ACCESS_KEY_ID; locally, without AWS credentials, the bot stays off.
    configured: Boolean(credentials || process.env.AWS_ACCESS_KEY_ID),
    async converse({ modelId, ...body }) {
      // The model id goes into the path as is (its ":" unencoded), so the signed path matches the sent one.
      const url = `https://bedrock-runtime.${region}.amazonaws.com/model/${modelId}/converse`;
      const json = JSON.stringify(body);
      const creds = credentials || await getCredentials({ fetchImpl });
      const { _canonicalRequest, ...headers } = signRequest({
        method: 'POST', url, body: json, region, service: 'bedrock', credentials: creds,
        headers: { 'content-type': 'application/json', accept: 'application/json' },
      });
      let res;
      try {
        res = await fetchImpl(url, { method: 'POST', headers, body: json, signal: AbortSignal.timeout(timeoutMs) });
      } catch (err) {
        const timedOut = err.name === 'TimeoutError' || err.name === 'AbortError';
        throw new BedrockError(0, timedOut ? 'timeout' : 'connection_error', timedOut ? 'Bedrock took too long to answer.' : `Could not reach Bedrock: ${err.message}`);
      }
      const data = await res.json().catch(() => null);
      if (!res.ok) {
        const type = (res.headers.get('x-amzn-errortype') || 'api_error').split(':')[0];
        throw new BedrockError(res.status, type, data?.message || data?.Message || `Bedrock answered ${res.status}`);
      }
      return data;
    },
  };
}

// The text of a Converse response.
function converseText(reply) {
  return (reply?.output?.message?.content || []).map((b) => b.text || '').join('').trim();
}

module.exports = { createBedrock, converseText, BedrockError };
