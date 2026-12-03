// Copies accounts, sign-ins, progress, streak days and open reset links from a
// JSON data file (lib/store.js format) into the DynamoDB table.
//
//   TABLE_NAME=rl-reps AWS_REGION=us-east-2 node scripts/migrate-to-dynamo.js data/db.json
//
// Needs AWS credentials in the environment (for example in AWS CloudShell).
// Safe to run more than once: it overwrites the same items with the same values.
// Expired sign-ins and reset links are skipped. It never changes the JSON file.
//
// On the old Elastic Beanstalk server the same copy can run at startup instead:
// set MIGRATE_TO_TABLE=rl-reps there (see server.js).

const fs = require('node:fs');
const { DynamoStore } = require('../lib/dynamo-store');

async function main() {
  const file = process.argv[2];
  if (!file || !process.env.TABLE_NAME) {
    console.error('Usage: TABLE_NAME=rl-reps node scripts/migrate-to-dynamo.js path/to/db.json');
    process.exit(1);
  }
  const data = JSON.parse(fs.readFileSync(file, 'utf8'));
  const store = new DynamoStore({ table: process.env.TABLE_NAME });
  const counts = await store.importFrom(data);
  console.log(`Copied into ${process.env.TABLE_NAME}:`, counts);
}

main().catch((err) => {
  console.error(err.message);
  process.exit(1);
});
