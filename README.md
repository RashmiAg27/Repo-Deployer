# 🚀 RepoDeployer

**Deploy your GitHub repositories to the cloud in under 2 minutes.**

RepoDeployer is a deployment platform that takes a GitHub repository, builds its Docker image, and deploys the application on AWS ECS Fargate. It provides real-time build logs through Socket.IO, deployment-specific log tracking, and automatic log recovery when a client disconnects or refreshes the page.

![RepoDeployer Workflow](static/workflow.svg)

## ✨ Features

- **Automated Deployments:** Clone, build, and deploy GitHub repositories with minimal configuration.
- **Containerized Builds:** Uses Docker containers to clone repositories, build applications, and push build artifacts to S3.
- **AWS ECS Fargate:** Runs deployment tasks using AWS ECS.
- **Real-Time Build Logs:** Streams build logs to the frontend using Socket.IO.
- **Deployment Isolation:** Assigns a unique ID to every deployment to keep logs separate, even when multiple deployments run simultaneously.
- **Log Recovery:** Uses Redis Streams to recover missed log events after disconnections or page refreshes.
- **Duplicate Prevention:** Tracks event IDs to ensure logs are displayed in the correct order without duplicates.
- **Subdomain Routing:** Uses an S3 reverse proxy to route custom subdomains and domains to their corresponding static assets.

## 🏗️ Architecture

![Workflow: deploy, live logs and recovery](static/workflow.svg)

RepoDeployer consists of three main services:

| Service | Responsibility |
|---|---|
| `api-server` | Handles REST APIs, creates deployment tasks, and manages real-time log delivery. |
| `build-server` | Clones repositories, builds Docker images, and handles build execution. |
| `s3-reverse-proxy` | Routes incoming subdomain and domain requests to the corresponding S3 static assets. |

### Deployment Flow

1. The user submits a GitHub repository through the frontend.
2. The API server creates a deployment with a unique `deploymentId`.
3. An AWS ECS Fargate task starts the build container.
4. The build container clones the repository, builds the application, and pushes the generated artifacts to S3.
5. Build events are stored in Redis Streams and forwarded to connected clients.
6. Once the deployment completes, the application can be accessed through its assigned domain or subdomain.

## 📡 Real-Time Build Logs & Recovery

One of the key challenges in RepoDeployer was ensuring that build logs remained reliable when multiple deployments were running or when a client lost its connection.

### 1. Deployment-Specific Log Tracking

Every `POST /project` request creates a unique `deploymentId`, which is returned in the API response.

Each deployment maintains its own Redis Stream:

```text
stream:logs:<deploymentId>
```

The build container writes events such as:

- `log` – New build log output.
- `done` – Build completed successfully.
- `failed` – Build failed.

This keeps logs isolated across deployments, even when multiple builds run simultaneously.

### 2. Redis Streams for Reliable Log Delivery

Initially, Redis Pub/Sub was used for live log delivery. However, Pub/Sub does not retain messages for disconnected clients.

If a user refreshed the page or lost their connection during a build, the logs generated during that period were lost from the client's perspective.

To solve this, Redis Streams was introduced as the persistent event store.

The implementation works as follows:

1. The build container writes every event to the deployment-specific Redis Stream.
2. Each event receives a unique Redis Stream ID.
3. The same event is published for live delivery.
4. The client subscribes through Socket.IO using its `deploymentId` and last received event ID.
5. The server replays all events after that ID and continues forwarding live events.

Writes are queued to maintain event ordering between stream storage and live delivery.

### 3. Reconnection and Log Recovery

The frontend maintains the last received event ID and the active deployment ID.

Whenever the Socket.IO connection is restored:

- The client reconnects with its `deploymentId` and `lastEventId`.
- The server joins the corresponding live room.
- It retrieves all missed events from Redis Streams.
- The client processes events in order and skips duplicates.

The active deployment is also stored in `localStorage`, allowing the frontend to recover the complete log history after a page refresh.

### 4. Build Failure Handling

The build process monitors the container's exit code and stderr output.

Based on the result, it emits either a `done` or `failed` event, allowing the frontend to display the final deployment status.

Redis Streams are configured to expire 24 hours after the build ends.

## 🧪 Integration Testing

RepoDeployer includes an integration test at:

```text
tests/replay.test.js
```

The test runs the actual API server and build server script against a real Redis instance, with only the AWS SDK clients stubbed.

It verifies:

- Multiple events are stored and delivered in the correct order.
- A disconnected client can reconnect and recover missed logs.
- No duplicate events are delivered after reconnection.
- A fresh client can replay the complete log history.
- Redis Streams expire after the configured retention period.

### Running the Tests

**1. Start Redis**

```bash
docker run -d --rm -p 6379:6379 redis:7
```

**2. Install Dependencies**

Run the following in the required service directories:

```bash
npm install
```

**3. Run the Integration Test**

```bash
node tests/replay.test.js
```

## ⚙️ Local Setup

### Prerequisites

- Node.js and npm
- Docker
- Redis 7
- AWS account with appropriate permissions
- AWS ECS Cluster and Task Definition
- AWS ECR repository
- AWS S3 bucket

### 1. Install Dependencies

Run `npm install` inside the following directories:

```text
api-server/
build-server/
s3-reverse-proxy/
```

### 2. Build and Push the Build Server Image

Build the Docker image for the build server and push it to AWS ECR.

```bash
docker build -t build-server .
```

Tag and push the image to your ECR repository using your AWS account configuration.

### 3. Configure the API Server

Provide the required environment variables and AWS configuration, including:

- ECS Cluster ARN
- ECS Task Definition ARN
- AWS credentials and region
- Redis connection details
- Other service-specific configuration

### 4. Start the Services

Run the API server:

```bash
cd api-server
node index.js
```

Run the S3 reverse proxy:

```bash
cd s3-reverse-proxy
node index.js
```

Ensure Redis is running and the Socket.IO server is available.

### 5. Service Ports

| Service | Port |
|---|---:|
| API Server | `9000` |
| Socket.IO Server | `9002` |
| S3 Reverse Proxy | `8000` |

## 🛠️ Tech Stack

| Category | Technologies |
|---|---|
| Backend | Node.js, Express.js |
| Real-Time Communication | Socket.IO |
| Event Streaming | Redis Streams, Redis Pub/Sub |
| Containerization | Docker |
| Container Orchestration | AWS ECS Fargate |
| Container Registry | AWS ECR |
| Storage | AWS S3 |
| Testing | Node.js Integration Tests |

## 👩‍💻 Author

**Rashmi Agrawal**

- GitHub: [@RashmiAg27](https://github.com/RashmiAg27)

---

*Built with Node.js, Docker, Redis, Socket.IO, and AWS.*
