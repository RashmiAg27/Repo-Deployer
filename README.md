# Repo Deployer

![Workflow: deploy, live logs and recovery](static/workflow.svg)


### Setup Guide

This Project contains following services and folders:

- `api-server`: HTTP API Server for REST API's
- `build-server`: Docker Image code which clones, builds and pushes the build to S3
- `s3-reverse-proxy`: Reverse Proxy the subdomains and domains to s3 bucket static assets

### Local Setup

1. Run `npm install` in all the 3 services i.e. `api-server`, `build-server` and `s3-reverse-proxy`
2. Docker build the `build-server` and push the image to AWS ECR.
3. Setup the `api-server` by providing all the required config such as TASK ARN and CLUSTER arn.
4. Run `node index.js` in `api-server` and `s3-reverse-proxy`

At this point following services would be up and running:

| S.No | Service            | PORT    |
| ---- | ------------------ | ------- |
| 1    | `api-server`       | `:9000` |
| 2    | `socket.io-server` | `:9002` |
| 3    | `s3-reverse-proxy` | `:8000` |

### Build logs: deployment IDs and recovery

Every `POST /project` creates a unique `deploymentId` (returned in the response), so redeploying the same slug never mixes logs.

- The build container writes each event (`log`, `done` or `failed`) to a Redis Stream `stream:logs:<deploymentId>`, then pushes it live on pub/sub with the same event id. Writes are queued so stream order and live order match.
- The client subscribes over Socket.IO with `{ deploymentId, lastEventId }`. The server joins the live room, then replays everything after `lastEventId` from the stream.
- The frontend resubscribes with its last seen id on every socket `connect` (so reconnects resume), and keeps the active deployment in `localStorage` (so a page refresh replays the full log). Events are deduplicated and ordered by id.
- Build failures are detected from the exit code and stderr and sent as a `failed` event. Streams expire 24 hours after the build ends.

### Tests

`tests/replay.test.js` is an integration test. It runs the real `api-server` and `build-server/script.js` against a real Redis (only the AWS SDK clients are stubbed), drops the client mid-build, reconnects, and asserts the client recovers every stored event in order with no duplicates. It also checks full replay for a fresh client (page refresh) and that the stream expires.

```
docker run -d --rm -p 6379:6379 redis:7
npm install        # in api-server, build-server and frontend-nextjs
node tests/replay.test.js
```
