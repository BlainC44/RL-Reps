// Just enough AWS to send email from the server, with no SDK (the app has no dependencies):
//   - credentials from environment variables, or from the server's IAM role (EC2 instance metadata)
//   - Signature Version 4 request signing
// https://docs.aws.amazon.com/IAM/latest/UserGuide/reference_sigv-create-signed-request.html

const crypto = require('node:crypto');

const sha256hex = (data) => crypto.createHash('sha256').update(data).digest('hex');
const hmac = (key, data) => crypto.createHmac('sha256', key).update(data).digest();

// RFC 3986 encoding, as SigV4 wants it.
const enc = (s) => encodeURIComponent(s).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);

// Signs a request. Returns the headers to send (the given ones plus x-amz-date,
// x-amz-security-token when needed, and Authorization).
function signRequest({ method, url, headers = {}, body = '', region, service, credentials, date = new Date() }) {
  const u = new URL(url);
  const amzDate = date.toISOString().replace(/[:-]|\.\d{3}/g, ''); // 20150830T123600Z
  const day = amzDate.slice(0, 8);

  const all = { ...headers, host: u.host, 'x-amz-date': amzDate };
  if (credentials.sessionToken) all['x-amz-security-token'] = credentials.sessionToken;
  const lower = Object.fromEntries(Object.entries(all).map(([k, v]) => [k.toLowerCase(), String(v).trim().replace(/\s+/g, ' ')]));
  const names = Object.keys(lower).sort();
  const signedHeaders = names.join(';');

  const path = u.pathname.split('/').map((seg) => enc(decodeURIComponent(seg))).join('/') || '/';
  const query = [...u.searchParams.entries()]
    .map(([k, v]) => [enc(k), enc(v)])
    .sort(([a, x], [b, y]) => (a < b ? -1 : a > b ? 1 : x < y ? -1 : x > y ? 1 : 0))
    .map(([k, v]) => `${k}=${v}`)
    .join('&');

  const canonicalRequest = [
    method.toUpperCase(),
    path,
    query,
    names.map((n) => `${n}:${lower[n]}\n`).join(''),
    signedHeaders,
    sha256hex(body),
  ].join('\n');

  const scope = `${day}/${region}/${service}/aws4_request`;
  const stringToSign = ['AWS4-HMAC-SHA256', amzDate, scope, sha256hex(canonicalRequest)].join('\n');
  const key = hmac(hmac(hmac(hmac(`AWS4${credentials.secretAccessKey}`, day), region), service), 'aws4_request');
  const signature = crypto.createHmac('sha256', key).update(stringToSign).digest('hex');

  return {
    ...all,
    Authorization: `AWS4-HMAC-SHA256 Credential=${credentials.accessKeyId}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`,
    _canonicalRequest: canonicalRequest, // for tests; stripped before sending
  };
}

// Credentials: AWS_ACCESS_KEY_ID/AWS_SECRET_ACCESS_KEY env vars if set, otherwise the
// temporary credentials of the EC2 instance's IAM role (IMDSv2). Cached until near expiry.
let cached = null;
async function getCredentials({ fetchImpl = fetch } = {}) {
  if (process.env.AWS_ACCESS_KEY_ID && process.env.AWS_SECRET_ACCESS_KEY) {
    return {
      accessKeyId: process.env.AWS_ACCESS_KEY_ID,
      secretAccessKey: process.env.AWS_SECRET_ACCESS_KEY,
      sessionToken: process.env.AWS_SESSION_TOKEN || null,
    };
  }
  if (cached && cached.expires - Date.now() > 5 * 60000) return cached;
  const imds = 'http://169.254.169.254/latest';
  const timeout = () => AbortSignal.timeout(2000);
  const token = await (await fetchImpl(`${imds}/api/token`, {
    method: 'PUT', headers: { 'X-aws-ec2-metadata-token-ttl-seconds': '21600' }, signal: timeout(),
  })).text();
  const h = { 'X-aws-ec2-metadata-token': token };
  const role = (await (await fetchImpl(`${imds}/meta-data/iam/security-credentials/`, { headers: h, signal: timeout() })).text()).split('\n')[0].trim();
  if (!role) throw new Error('This server has no IAM role, so it has no AWS credentials.');
  const c = await (await fetchImpl(`${imds}/meta-data/iam/security-credentials/${role}`, { headers: h, signal: timeout() })).json();
  cached = { accessKeyId: c.AccessKeyId, secretAccessKey: c.SecretAccessKey, sessionToken: c.Token, expires: Date.parse(c.Expiration) };
  return cached;
}

// Sends a plain-text email with Amazon SES (API v2).
async function sesSendEmail({ region, from, to, replyTo, subject, text, fetchImpl = fetch }) {
  const url = `https://email.${region}.amazonaws.com/v2/email/outbound-emails`;
  const body = JSON.stringify({
    FromEmailAddress: from,
    Destination: { ToAddresses: [to] },
    ...(replyTo ? { ReplyToAddresses: [replyTo] } : {}),
    Content: { Simple: { Subject: { Data: subject, Charset: 'UTF-8' }, Body: { Text: { Data: text, Charset: 'UTF-8' } } } },
  });
  const credentials = await getCredentials({ fetchImpl });
  const { _canonicalRequest, ...headers } = signRequest({
    method: 'POST', url, body, region, service: 'ses', credentials, headers: { 'content-type': 'application/json' },
  });
  const res = await fetchImpl(url, { method: 'POST', headers, body, signal: AbortSignal.timeout(10000) });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`SES ${res.status}: ${data.message || data.Message || 'send failed'}`);
  return data.MessageId;
}

module.exports = { signRequest, getCredentials, sesSendEmail };
