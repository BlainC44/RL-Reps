// AWS Lambda entry point (handler: lambda.handler). Runs the same app as server.js,
// with accounts and progress in DynamoDB (TABLE_NAME) instead of a file.
// On AWS Amplify, the site's pages come from Amplify Hosting and /api/* is
// forwarded here (see amplify.yml and infra/rl-reps.yaml).

const { createApp } = require('./server');
const { DynamoStore } = require('./lib/dynamo-store');
const { invoke } = require('./lib/lambda-adapter');

let app; // built once per Lambda instance, reused across requests

exports.handler = async (event) => {
  app ||= createApp({ store: new DynamoStore({ table: process.env.TABLE_NAME }) });
  return invoke(app.handleRequest, event);
};
