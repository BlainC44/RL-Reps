// A tiny DynamoDB client: just the calls RL Reps uses, signed with SigV4 (lib/aws.js).
// No SDK, so the app keeps zero dependencies.
// https://docs.aws.amazon.com/amazondynamodb/latest/APIReference/

const { signRequest, getCredentials } = require('./aws');

// Plain values ↔ DynamoDB's typed JSON. RL Reps only stores strings and numbers.
function marshal(obj) {
  const out = {};
  for (const [k, v] of Object.entries(obj)) {
    if (v === undefined) continue;
    if (v === null) out[k] = { NULL: true };
    else if (typeof v === 'number') out[k] = { N: String(v) };
    else if (typeof v === 'boolean') out[k] = { BOOL: v };
    else out[k] = { S: String(v) };
  }
  return out;
}

function unmarshal(item) {
  if (!item) return null;
  const out = {};
  for (const [k, v] of Object.entries(item)) {
    if ('S' in v) out[k] = v.S;
    else if ('N' in v) out[k] = Number(v.N);
    else if ('BOOL' in v) out[k] = v.BOOL;
    else if ('NULL' in v) out[k] = null;
  }
  return out;
}

class DynamoError extends Error {
  constructor(type, message, data) {
    super(`DynamoDB ${type}: ${message}`);
    this.type = type;
    this.data = data;
  }
}

// endpoint: override for tests (a local fake); credentials: skip the lookup (tests).
function createDynamo({ region = process.env.AWS_REGION || 'us-east-2', endpoint, credentials, fetchImpl = fetch } = {}) {
  const url = endpoint || `https://dynamodb.${region}.amazonaws.com/`;

  async function call(action, body) {
    const json = JSON.stringify(body);
    const creds = credentials || (await getCredentials({ fetchImpl }));
    const { _canonicalRequest, ...headers } = signRequest({
      method: 'POST',
      url,
      body: json,
      region,
      service: 'dynamodb',
      credentials: creds,
      headers: { 'content-type': 'application/x-amz-json-1.0', 'x-amz-target': `DynamoDB_20120810.${action}` },
    });
    const res = await fetchImpl(url, { method: 'POST', headers, body: json, signal: AbortSignal.timeout(10000) });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const type = String(data.__type || `HTTP${res.status}`).split('#').pop();
      throw new DynamoError(type, data.message || data.Message || 'request failed', data);
    }
    return data;
  }

  // Every item matching a key condition, following pages.
  async function queryAll(params) {
    const items = [];
    let start;
    do {
      const r = await call('Query', { ...params, ...(start ? { ExclusiveStartKey: start } : {}) });
      items.push(...(r.Items || []).map(unmarshal));
      start = r.LastEvaluatedKey;
    } while (start);
    return items;
  }

  return { call, queryAll };
}

module.exports = { createDynamo, marshal, unmarshal, DynamoError };
