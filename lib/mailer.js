// Sends emails: password reset links, and advertiser messages to the site owner.
//
// MAIL_MODE picks how:
//   log  (default when not in production) — print the email to the server log.
//        Good for local development: copy the reset link from the terminal.
//   off  (default in production) — email is unavailable; the API says so
//        instead of pretending to send.
//   ses  — send with Amazon SES. Needs MAIL_FROM (a verified sender, e.g.
//        "RL Reps <no-reply@theblaincollege.com>") and AWS_REGION (default
//        us-east-2). Credentials come from the server's IAM role.

const { sesSendEmail } = require('./aws');

function createMailer({
  mode = process.env.MAIL_MODE || (process.env.NODE_ENV === 'production' ? 'off' : 'log'),
  log = console.log,
  from = process.env.MAIL_FROM,
  region = process.env.AWS_REGION || 'us-east-2',
  fetchImpl = fetch,
} = {}) {
  if (mode === 'ses') {
    if (!from) throw new Error('MAIL_MODE=ses needs MAIL_FROM, e.g. "RL Reps <no-reply@theblaincollege.com>".');
    return {
      configured: true,
      async send({ to, replyTo, subject, text }) {
        return sesSendEmail({ region, from, to, replyTo, subject, text, fetchImpl });
      },
    };
  }
  if (mode === 'log') {
    return {
      configured: true,
      async send({ to, replyTo, subject, text }) {
        log(['', '──── email (MAIL_MODE=log, not really sent) ────', `To: ${to}`, ...(replyTo ? [`Reply-To: ${replyTo}`] : []), `Subject: ${subject}`, '', text, '────────────────────────────────────────────────', ''].join('\n'));
      },
    };
  }
  if (mode === 'off') {
    return {
      configured: false,
      async send() {
        throw new Error('Email is not configured (MAIL_MODE=off).');
      },
    };
  }
  throw new Error(`Unknown MAIL_MODE "${mode}". Use "log", "ses" or "off".`);
}

module.exports = { createMailer };
