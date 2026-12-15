// The localstack mock's preload for apps on the AWS SDK for JavaScript v2 (`aws-sdk`), which does not read
// AWS_ENDPOINT_URL: with NODE_OPTIONS="--require /flow-mocks/<mock>/aws-sdk-v2.js", every client the app makes
// without an endpoint of its own goes to the mock, with path-style S3 URLs. It does nothing in a process that
// has no aws-sdk or no AWS_ENDPOINT_URL. Mounted read-only by lib/flowmocks.py; see skills/stack-init/recipes.md.
try {
  const endpoint = process.env.AWS_ENDPOINT_URL
  if (endpoint) {
    const AWS = require(require.resolve('aws-sdk', { paths: [process.cwd()] }))
    AWS.config.update({ endpoint, s3ForcePathStyle: true })
  }
} catch (e) {
  // No aws-sdk here (a v3 app, a tool run in the container): nothing to point.
}
