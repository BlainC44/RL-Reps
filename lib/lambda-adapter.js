// Runs a Node (req, res) request handler as an AWS Lambda function behind a
// Function URL (payload format 2.0), with no frameworks.
//
// It builds a small stand-in for http.IncomingMessage (a readable stream with
// method, url, headers) and http.ServerResponse (writeHead/setHeader/end), runs
// the handler, and turns what it wrote into the Lambda response.

const { Readable } = require('node:stream');

const TEXT = /^(text\/|application\/(json|javascript|xml|x-amz-json)|image\/svg\+xml)/i;

function toRequest(event) {
  const http = (event.requestContext && event.requestContext.http) || {};
  const body = event.body ? Buffer.from(event.body, event.isBase64Encoded ? 'base64' : 'utf8') : Buffer.alloc(0);
  const req = Readable.from(body.length ? [body] : []);
  req.method = http.method || 'GET';
  req.url = (event.rawPath || '/') + (event.rawQueryString ? `?${event.rawQueryString}` : '');
  req.headers = {};
  for (const [k, v] of Object.entries(event.headers || {})) req.headers[k.toLowerCase()] = v;
  // Function URLs pass cookies separately from the other headers.
  if (event.cookies && event.cookies.length) req.headers.cookie = event.cookies.join('; ');
  if (body.length && !req.headers['content-length']) req.headers['content-length'] = String(body.length);
  req.socket = { remoteAddress: http.sourceIp || '' };
  return req;
}

function createResponse() {
  const headers = {};
  let resolveDone;
  const done = new Promise((r) => { resolveDone = r; });
  const res = {
    statusCode: 200,
    headersSent: false,
    setHeader(name, value) { headers[name.toLowerCase()] = value; },
    getHeader(name) { return headers[name.toLowerCase()]; },
    removeHeader(name) { delete headers[name.toLowerCase()]; },
    writeHead(status, h = {}) {
      res.statusCode = status;
      for (const [k, v] of Object.entries(h)) res.setHeader(k, v);
      res.headersSent = true;
      return res;
    },
    end(chunk) {
      res.headersSent = true;
      resolveDone({ status: res.statusCode, headers, body: chunk == null ? Buffer.alloc(0) : Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)) });
    },
  };
  return { res, done };
}

function toLambdaResult({ status, headers, body }) {
  const out = { statusCode: status, headers: {}, cookies: [] };
  for (const [k, v] of Object.entries(headers)) {
    if (k === 'set-cookie') out.cookies.push(...[].concat(v));
    else out.headers[k] = Array.isArray(v) ? v.join(', ') : String(v);
  }
  const text = TEXT.test(out.headers['content-type'] || '') || !body.length;
  out.body = text ? body.toString('utf8') : body.toString('base64');
  out.isBase64Encoded = !text;
  return out;
}

// handler: async (req, res) => void, e.g. createApp().handleRequest
async function invoke(handler, event) {
  const req = toRequest(event);
  const { res, done } = createResponse();
  await handler(req, res);
  return toLambdaResult(await done);
}

module.exports = { invoke, toRequest, toLambdaResult };
