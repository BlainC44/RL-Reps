# Hosting RL Reps on AWS Amplify

How the pieces fit:

- **Amplify Hosting** serves the pages, styles and course pictures (`dist/site`, built by `scripts/build-amplify.js site`).
- **Amplify rewrite** forwards `/api/*` to the API function, so the site and API share one address and the sign-in cookie just works.
- **Lambda function `rl-reps-api`** runs the same app code as `server.js` (`lambda.js`), behind a Function URL.
- **DynamoDB table `rl-reps`** holds accounts, sign-ins, progress, streak days and reset links (`lib/dynamo-store.js`).
- **Amazon SES** sends password reset emails, as before.

`infra/rl-reps.json` (CloudFormation) creates the table, the function, its URL and its permissions.
Locally nothing changes: `npm start` still uses the JSON file in `data/`.

## One-time setup (us-east-2)

1. **CloudFormation**: create a stack named `rl-reps` from `infra/rl-reps.json`. Keep the default parameters.
   Note the outputs: `ApiUrl`, `ApiFunctionName`, `AmplifyDeployPolicyArn`.
2. **API code**: either let the first Amplify build upload it (step 4), or upload `dist/api.zip`
   (`npm run build:amplify`) in the Lambda console → `rl-reps-api` → Upload from .zip.
   Until then the function answers 503 "not deployed".
3. **Amplify app**: create an app from the GitHub repo (branch `main`). Amplify reads `amplify.yml` and `customHttp.yml`.
4. **Let builds deploy the API**: in the Amplify app,
   - set the service role to `rl-reps-amplify-build` (stack output `AmplifyBuildRoleArn`; App settings → General settings → Edit). It may only update the `rl-reps-api` code;
   - add environment variable `API_FUNCTION_NAME` = `rl-reps-api`.
5. **Rewrite** (Amplify → Hosting → Rewrites and redirects), first in the list:

   | Source | Target | Type |
   | --- | --- | --- |
   | `/api/<*>` | `<ApiUrl without the trailing slash>/api/<*>` | 200 (Rewrite) |

6. **Check on the Amplify address** (`https://main.<app-id>.amplifyapp.com`):
   sign up, log in, finish a lesson, search, Account settings, forgot password.
   Confirm the sign-in cookie survives the rewrite (log in, reload, still logged in).
7. **Copy the accounts** from the old server into DynamoDB (see below).
8. **Domain**: Amplify → Hosting → Custom domains → add `rlreps.net` (+ `www`).
   The domain is in Route 53 in this account, so Amplify creates the DNS records and the HTTPS certificate.
   This replaces the records that point at CloudFront.
9. **Retire the old setup** once the new site is confirmed: disable the CloudFront distribution,
   then terminate the Elastic Beanstalk environment. Keep the last `db.json` backup.

## Copying the accounts

Either:

- **On the old Elastic Beanstalk server**: set environment variable `MIGRATE_TO_TABLE=rl-reps` and restart it.
  At startup it copies its `db.json` into the table using its own AWS permissions and logs the counts
  (`Copied accounts into DynamoDB table rl-reps: {...}`). Remove the variable afterwards.
- **From a copy of `db.json`** (for example in AWS CloudShell):
  `TABLE_NAME=rl-reps AWS_REGION=us-east-2 node scripts/migrate-to-dynamo.js db.json`

Both are safe to run twice and never change the JSON file. Expired sign-ins and reset links are skipped.
Do the copy right before switching the domain, so nothing made in between is lost; any account created
on the old site after the copy would need the copy run again.

## Question bot (Amazon Nova Micro)

The "Ask a question" bot (bottom right of every page) calls **Amazon Nova Micro** on Bedrock from the Lambda
function (`lib/assistant.js`, `lib/bedrock.js`), through the US inference profile `us.amazon.nova-micro-v1:0`
(Bedrock may run it in us-east-1, us-east-2 or us-west-2). It uses the function's own IAM role (policy
`rl-reps-question-bot`, resource `QuestionBotPolicy` in `infra/rl-reps.json`), so there is no API key. Switched on 2026-12-11.

Each question sends the whole site's lesson text (~25k tokens) as a cached system prompt. Nova Micro costs
$0.035 / $0.14 per million input / output tokens in us-east-2 (cache reads $0.00875; cache writes free), so
about $0.0002 a question, at most ~$2 a month at the daily cap. Limits per UTC day: `BOT_VISITOR_DAILY_LIMIT`
(default 20 per account or IP address) and `BOT_DAILY_LIMIT` (default 300 for the whole site). Token use is
logged per question in CloudWatch (`Question bot (…): in … out …`).

Another model: set the function's `BOT_MODEL` variable. A Bedrock model also needs `bedrock:InvokeModel` on it
in the `rl-reps-question-bot` policy. A Claude API model id (`claude-haiku-5-5`, `claude-opus-5-5`, …) uses
`lib/claude.js` instead and needs an Anthropic API key: create one in the Anthropic Console
(console.anthropic.com) with a monthly spend limit, then paste it into the stack's **AnthropicApiKey**
parameter (CloudFormation → stack `rl-reps` → Update; on later updates choose "Use existing value").

## Advertise form

Messages from the "Advertise" page (`#/advertise`) are saved in the table (items with `pk` starting `ADINQ#`,
kept 2 years) and, once **AdsInbox** is set, emailed there through SES with Reply-To set to the sender.
To set it: the same stack update as above (it can be done together with the bot key), and type the
address into **AdsInbox**. Until then, messages are only saved; find them in DynamoDB → Explore items →
`rl-reps`, filter `pk` begins with `ADINQ#`, or in CloudWatch (`Ad inquiry … saved`).

## Deploying after the move

Push to `main`. Amplify runs `npm test`, builds the site, and (with `API_FUNCTION_NAME` set) uploads the API code.
No zip files to pick.
