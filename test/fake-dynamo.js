// An in-memory stand-in for DynamoDB, just big enough for lib/dynamo-store.js:
// GetItem, PutItem, DeleteItem, UpdateItem, Query and TransactWriteItems, with the
// few condition/key/update expressions the store uses. Tests only; never in production.

const http = require('node:http');

function startFakeDynamo() {
  const tables = new Map(); // table → Map("pk\0sk" → item in DynamoDB JSON)
  const tableOf = (name) => tables.get(name) || tables.set(name, new Map()).get(name);
  const id = (key) => `${key.pk.S}\0${key.sk.S}`;
  const val = (v) => (v === undefined ? undefined : 'S' in v ? v.S : 'N' in v ? Number(v.N) : 'BOOL' in v ? v.BOOL : null);

  // A few of DynamoDB's reserved words: the real service refuses them in expressions
  // unless written as #names (ExpressionAttributeNames).
  const RESERVED = new Set(['owner', 'name', 'status', 'data', 'ttl', 'user', 'date', 'count', 'key', 'value', 'size', 'type']);
  function conditionHolds(expr, existing, values = {}, names = {}) {
    if (!expr) return true;
    return expr.split(/\s+OR\s+/).some((part) => {
      part = part.trim();
      if (part === 'attribute_not_exists(pk)') return !existing;
      const m = part.match(/^(#?\w+) = (:\w+)$/);
      if (m && RESERVED.has(m[1].toLowerCase())) throw new Error(`ValidationException: Invalid ConditionExpression: Attribute name is a reserved keyword; reserved keyword: ${m[1]}`);
      const attr = m && m[1].startsWith('#') ? names[m[1]] : m && m[1];
      if (m) return Boolean(existing) && val(existing[attr]) === val(values[m[2]]);
      throw new Error(`fake-dynamo: unsupported condition "${part}"`);
    });
  }

  // Supports "SET a = :x, b = if_not_exists(b, :y)" and "ADD n :one" (in either order).
  function applyUpdate(item, expr, values) {
    const m = expr.match(/^(?:ADD (\w+) (:\w+) )?SET (.+)$/) || expr.match(/^ADD (\w+) (:\w+)$/);
    if (!m) throw new Error(`fake-dynamo: unsupported update "${expr}"`);
    if (m[1]) item[m[1]] = { N: String(Number(item[m[1]]?.N || 0) + Number(values[m[2]].N)) };
    for (const assign of (m[3] || '').split(/,(?![^()]*\))/).filter(Boolean)) { // commas outside ( )
      const [attr, rhs] = assign.split('=').map((x) => x.trim());
      const ine = rhs.match(/^if_not_exists\((\w+), (:\w+)\)$/);
      item[attr] = ine ? (item[ine[1]] || values[ine[2]]) : values[rhs];
    }
    return item;
  }

  const fail = (type, message, extra = {}) => ({ status: 400, body: { __type: `com.amazonaws.dynamodb.v20120810#${type}`, message, ...extra } });

  // Real DynamoDB refuses items over 400 KB (roughly: the JSON of the item).
  const tooBig = (item) => Buffer.byteLength(JSON.stringify(item)) > 400 * 1024;
  const sizeFail = () => fail('ValidationException', 'Item size has exceeded the maximum allowed size');

  const actions = {
    GetItem({ TableName, Key }) {
      const item = tableOf(TableName).get(id(Key));
      return { body: item ? { Item: item } : {} };
    },
    PutItem({ TableName, Item, ConditionExpression, ExpressionAttributeValues, ExpressionAttributeNames }) {
      const t = tableOf(TableName);
      if (tooBig(Item)) return sizeFail();
      if (!conditionHolds(ConditionExpression, t.get(id(Item)), ExpressionAttributeValues, ExpressionAttributeNames)) return fail('ConditionalCheckFailedException', 'The conditional request failed');
      t.set(id(Item), Item);
      return { body: {} };
    },
    DeleteItem({ TableName, Key, ReturnValues }) {
      const t = tableOf(TableName);
      const old = t.get(id(Key));
      t.delete(id(Key));
      return { body: ReturnValues === 'ALL_OLD' && old ? { Attributes: old } : {} };
    },
    UpdateItem({ TableName, Key, UpdateExpression, ExpressionAttributeNames = {}, ExpressionAttributeValues, ReturnValues }) {
      const t = tableOf(TableName);
      const expr = UpdateExpression.replace(/#\w+/g, (n) => ExpressionAttributeNames[n] || n);
      const item = applyUpdate({ ...(t.get(id(Key)) || Key) }, expr, ExpressionAttributeValues);
      t.set(id(Key), item);
      return { body: ReturnValues === 'UPDATED_NEW' ? { Attributes: item } : {} };
    },
    Query({ TableName, KeyConditionExpression, ExpressionAttributeValues }) {
      if (KeyConditionExpression !== 'pk = :pk AND begins_with(sk, :p)') throw new Error(`fake-dynamo: unsupported key condition "${KeyConditionExpression}"`);
      const pk = ExpressionAttributeValues[':pk'].S;
      const prefix = ExpressionAttributeValues[':p'].S;
      const Items = [...tableOf(TableName).values()]
        .filter((i) => i.pk.S === pk && i.sk.S.startsWith(prefix))
        .sort((a, b) => (a.sk.S < b.sk.S ? -1 : 1));
      return { body: { Items, Count: Items.length } };
    },
    TransactWriteItems({ TransactItems }) {
      if (TransactItems.length > 100) return fail('ValidationException', 'Too many items in the transaction');
      if (TransactItems.some((op) => op.Put && tooBig(op.Put.Item))) return sizeFail();
      // Check every condition first; write nothing unless all hold (all-or-nothing, like DynamoDB).
      const reasons = TransactItems.map((op) => {
        const [kind, p] = Object.entries(op)[0];
        const existing = tableOf(p.TableName).get(id(kind === 'Put' ? p.Item : p.Key));
        return conditionHolds(p.ConditionExpression, existing, p.ExpressionAttributeValues, p.ExpressionAttributeNames) ? { Code: 'None' } : { Code: 'ConditionalCheckFailed' };
      });
      if (reasons.some((r) => r.Code !== 'None')) {
        return fail('TransactionCanceledException', 'Transaction cancelled', { CancellationReasons: reasons });
      }
      for (const op of TransactItems) {
        const [kind, p] = Object.entries(op)[0];
        const t = tableOf(p.TableName);
        if (kind === 'Put') t.set(id(p.Item), p.Item);
        else if (kind === 'Delete') t.delete(id(p.Key));
        else if (kind === 'Update') t.set(id(p.Key), applyUpdate({ ...(t.get(id(p.Key)) || p.Key) }, p.UpdateExpression, p.ExpressionAttributeValues));
      }
      return { body: {} };
    },
  };

  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const action = String(req.headers['x-amz-target'] || '').split('.').pop();
      let out;
      try {
        if (!actions[action]) throw new Error(`fake-dynamo: unsupported action ${action}`);
        if (!/^AWS4-HMAC-SHA256 Credential=/.test(req.headers.authorization || '')) throw new Error('fake-dynamo: request is not signed');
        out = actions[action](JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch (err) {
        out = { status: 500, body: { __type: 'InternalServerError', message: err.message } };
      }
      res.writeHead(out.status || 200, { 'Content-Type': 'application/x-amz-json-1.0' });
      res.end(JSON.stringify(out.body));
    });
  });

  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({
    endpoint: `http://127.0.0.1:${server.address().port}/`,
    tables,
    close: () => server.close(),
  })));
}

module.exports = { startFakeDynamo };
