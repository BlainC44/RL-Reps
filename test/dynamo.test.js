// Runs the whole app test suite again with accounts and progress stored in
// DynamoDB (an in-memory fake, see test/fake-dynamo.js) instead of the JSON file.
process.env.RLREPS_TEST_STORE = 'dynamo';
require('./app.test.js');
