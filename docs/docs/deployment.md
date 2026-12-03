---
title: Deployment
sidebar_position: 4 # Adjust position as needed
---

# Deploying TestPlanIt with Docker

This guide outlines the steps to deploy TestPlanIt to production using the comprehensive Docker Compose setup that includes all required services.

:::tip Deploying on Kubernetes?
If you already run your internal tools on Kubernetes, see the **[Kubernetes (Helm)](./kubernetes-deployment.md)** guide to deploy with the official Helm chart instead.
:::

## Prerequisites

- A server with Docker and Docker Compose installed
- For all services, at least 8GB RAM (14GB recommended for production worker headroom) and 4 CPU cores; building peaks around 7GB RAM
- Storage for persistent data volumes
- A domain name and SSL certificate (for HTTPS)

## Architecture Overview

TestPlanIt supports flexible deployment configurations. You can deploy all services in Docker containers or connect to external managed services.

**Core Services** (Always Deployed):

1. **Web Application** (`prod`) - Next.js application serving the UI and API
2. **Background Workers** (`workers`) - Process asynchronous jobs for:
   - Email sending and notifications
   - Scheduled tasks (daily digest emails at 8 AM, forecast updates at 3 AM)
   - Search indexing and file processing

**Optional Services** (Can Use Docker or External):
3. **PostgreSQL** (`postgres`) - Primary database storage
4. **Valkey** (`valkey`) - Redis-compatible cache and job queue
5. **Elasticsearch** (`elasticsearch`) - Full-text search engine (optional feature)
6. **RustFS** (`minio`) + **Nginx** (`nginx`) - S3-compatible file storage with reverse proxy

You can mix and match these services using Docker Compose profiles.

## Deployment Steps

### 1. Clone and Setup

```bash
# Clone the repository
git clone https://github.com/testplanit/testplanit.git
cd testplanit/testplanit
```

### 2. Choose Deployment Configuration

TestPlanIt uses Docker Compose profiles to make services optional. Choose your deployment strategy:

**Option A: All-in-One (Recommended for Getting Started)**

```bash
# Deploy all services in Docker containers
PROFILES="--profile with-postgres --profile with-valkey --profile with-elasticsearch --profile with-minio"
```

**Option B: Hybrid Deployment**

```bash
# Example: External database, Docker for everything else
PROFILES="--profile with-valkey --profile with-elasticsearch --profile with-minio"
```

**Option C: Fully Managed Services**

```bash
# Only run application, use external services for everything
PROFILES=""
```

Available profiles:

- `with-postgres` - Include PostgreSQL container
- `with-valkey` - Include Valkey/Redis container
- `with-elasticsearch` - Include Elasticsearch container (optional, for search)
- `with-minio` - Include RustFS + Nginx containers (S3-compatible storage)

### 3. Configure Environment

Every variable the application reads, with its default, is listed on the [Environment Variables](environment-variables.md) reference page.

Create and customize `.env.production` based on your deployment choice:

**For All-in-One Deployment:**

```bash
# Database (Docker PostgreSQL)
DATABASE_URL="postgresql://user:password@postgres:5432/testplanit_prod?schema=public"

# Cache/Queue (Docker Valkey)
VALKEY_URL="valkey://valkey:6379"

# Search (Docker Elasticsearch)
ELASTICSEARCH_NODE="http://elasticsearch:9200"

# File Storage (bundled RustFS)
AWS_ACCESS_KEY_ID="minioadmin"
AWS_SECRET_ACCESS_KEY="minioadmin123"
AWS_BUCKET_NAME="testplanit"
AWS_ENDPOINT_URL="http://minio:9000"
AWS_PUBLIC_ENDPOINT_URL="https://your-domain.com"

# Application
NEXTAUTH_URL="https://your-domain.com"
NEXTAUTH_SECRET="generate-with-openssl-rand-base64-32"
ADMIN_EMAIL="admin@example.com"
ADMIN_PASSWORD="change-me"
```

**For External Services:**

```bash
# External PostgreSQL (e.g., AWS RDS)
DATABASE_URL="postgresql://user:pass@your-rds.amazonaws.com:5432/testplanit?schema=public"

# External Redis (e.g., AWS ElastiCache)
VALKEY_URL="valkey://your-redis.cache.amazonaws.com:6379"

# External Elasticsearch (e.g., AWS OpenSearch)
ELASTICSEARCH_NODE="https://your-es.es.amazonaws.com:9200"

# AWS S3
# On AWS, omit BOTH key lines to use an instance role / IRSA instead:
# https://docs.testplanit.com/docs/file-storage#running-without-static-keys
AWS_ACCESS_KEY_ID="your-aws-key"
AWS_SECRET_ACCESS_KEY="your-aws-secret"
AWS_BUCKET_NAME="your-bucket"
AWS_ENDPOINT_URL=""  # Empty for AWS S3
AWS_PUBLIC_ENDPOINT_URL=""  # Empty for AWS S3

# Application
NEXTAUTH_URL="https://your-domain.com"
NEXTAUTH_SECRET="generate-with-openssl-rand-base64-32"
```

See [.env.example](https://github.com/testplanit/testplanit/blob/main/testplanit/.env.example) for all options.

### 4. Pull and Deploy

```bash
# Set your chosen profiles (example uses all services)
PROFILES="--profile with-postgres --profile with-valkey --profile with-elasticsearch --profile with-minio"

# Pull the images
docker compose -f docker-compose.prod.yml $PROFILES pull

# Start services
docker compose -f docker-compose.prod.yml $PROFILES up -d
```

The application and workers run the prebuilt `ghcr.io/testplanit/testplanit-selfhost` images. To pin a release, set `TESTPLANIT_VERSION` (for example `1.1.12`) in your shell, the default `.env`, or `--env-file`; the default, `latest`, follows the newest release. To build the images from source instead, add `--build` to `up` (see [Build from Source](./building-from-source.md)).

What happens during startup:

- Selected services start (based on profiles)
- **Database migrations run automatically** - the application container runs `zenstack migrate deploy` to apply pending migrations before the app starts
- Database is seeded with initial data (if using `with-postgres` profile for first-time setup)
- The storage bucket is created (if using `with-minio`)
- Application and workers become available

:::info Automatic Database Migrations
Every time the application container starts, it applies any pending migrations before the app starts, so you don't need to run migrations manually after an update.
:::

### 5. Access Your Application

- **Application**: `http://localhost:30000` (or your configured domain)
- **RustFS Console** (if using `with-minio`): `http://localhost:9001`
- **Elasticsearch** (if using `with-elasticsearch`): `http://localhost:9200`
- **Default Login**: `admin@example.com` / `admin` (change in production!)

### 6. Set Up External Access (HTTPS)

:::warning Serve TestPlanIt over HTTPS
Do not leave users on plain `http://`. Each open TestPlanIt tab holds long-lived connections for live updates, and over plain HTTP a browser allows only six connections to a host at a time. With a few tabs open the limit is reached, further requests wait, and the application appears to hang until the extra tabs are closed. Serving over HTTPS with HTTP/2 removes the limit. See [HTTPS and HTTP/2](./sse-notifications.md#https-and-http2).
:::

For production, configure a reverse proxy (nginx/Caddy/CloudFlare) to:

- Handle SSL termination
- Forward requests to port 30000 (TestPlanIt)
- Forward `/testplanit/` requests to port 80 (internal nginx for file storage)

Example nginx configuration:

```nginx
server {
    listen 443 ssl;
    http2 on; # nginx 1.25.1+; on older versions use `listen 443 ssl http2;`
    server_name testplanit.yourdomain.com;

    # SSL configuration
    ssl_certificate /path/to/cert.pem;
    ssl_certificate_key /path/to/key.pem;

    # Proxy main application
    location / {
        proxy_pass http://localhost:30000;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $remote_addr;
        proxy_set_header X-Forwarded-Proto $scheme;
    }

    # Proxy file storage access
    location /testplanit/ {
        proxy_pass http://localhost:80/testplanit/;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-Proto $scheme;
        client_max_body_size 100M;
    }
}
```

#### Client addresses

TestPlanIt takes a request's client address from the first entry of the `X-Forwarded-For` header, or from `X-Real-IP` when there is no `X-Forwarded-For`. It records that address in the [audit log](./user-guide/audit-logs.md) and uses it for the per-address limits on sign-in links and share link passwords.

A client can send its own `X-Forwarded-For`, so the proxy that receives requests from users must replace the header with the address it sees, as `proxy_set_header X-Forwarded-For $remote_addr;` does above. Proxies behind it may append to the header. When the first proxy only appends (nginx's `$proxy_add_x_forwarded_for`), the recorded address is whatever the client sent and the per-address limits do not hold.

## Management Commands

**Note**: Include the same `$PROFILES` flags you used for deployment in all commands.

```bash
# Set your profiles (adjust based on your deployment)
PROFILES="--profile with-postgres --profile with-valkey --profile with-elasticsearch --profile with-minio"

# View service status
docker compose -f docker-compose.prod.yml ps

# View logs for all services
docker compose -f docker-compose.prod.yml logs -f

# View logs for specific service
docker compose -f docker-compose.prod.yml logs -f prod
docker compose -f docker-compose.prod.yml logs -f workers

# Stop all services
docker compose -f docker-compose.prod.yml $PROFILES down

# Update to the latest release (or the one TESTPLANIT_VERSION pins)
git pull
docker compose -f docker-compose.prod.yml $PROFILES pull
docker compose -f docker-compose.prod.yml $PROFILES up -d
# Note: the application container applies pending migrations on startup

# Backup data (if using Docker services)
docker compose -f docker-compose.prod.yml $PROFILES down
tar -czf testplanit-backup-$(date +%Y%m%d).tar.gz docker-data/
docker run --rm -v testplanit-postgres-data:/data -v "$(pwd):/backup" \
  alpine tar -czf /backup/testplanit-postgres-backup-$(date +%Y%m%d).tar.gz -C /data .

# Restore from backup
docker compose -f docker-compose.prod.yml $PROFILES down
sudo rm -rf docker-data/
docker volume rm testplanit-postgres-data
tar -xzf testplanit-backup-YYYYMMDD.tar.gz
docker volume create testplanit-postgres-data
docker run --rm -v testplanit-postgres-data:/data -v "$(pwd):/backup" \
  alpine tar -xzf /backup/testplanit-postgres-backup-YYYYMMDD.tar.gz -C /data
docker compose -f docker-compose.prod.yml $PROFILES up -d
```

If you are updating from a release that bundled MinIO, migrate your files before starting the new version. See [Migrating from MinIO to RustFS](/docs/migrating-from-minio).

## Service Details

### Background Workers & Scheduled Jobs

The workers container (`testplanit-workers`) handles:

**Scheduled Jobs** (BullMQ job schedulers, registered by the scheduler when the workers start):

- Daily digest emails (8 AM)
- Forecast updates (3 AM)

**Queue Processing**:

- Email sending
- Notification delivery
- Search indexing
- File processing

#### Monitoring Workers

```bash
# View all worker processes
docker exec testplanit-workers pm2 list

# View worker logs
docker compose logs -f workers

# View specific worker logs
docker exec testplanit-workers pm2 logs notification-worker
```

### Data Persistence

Most service data is stored in `./docker-data/`:

- `valkey/` - Valkey persistence
- `elasticsearch/` - Search indexes
- `rustfs/` - File attachments

Postgres data lives in the named Docker volume `testplanit-postgres-data` instead
of a bind mount, so it can never end up inside the build context.

### File Storage Configuration

**Option 1: Docker RustFS** (`with-minio` profile)

- Internal endpoint: `http://minio:9000` (app → storage)
- External access: `https://yourdomain.com/testplanit/…` (browser → files)
- Admin console: `http://localhost:9001`

**Option 2: AWS S3** (no `with-minio` profile)
Update `.env.production`:

```bash
AWS_ENDPOINT_URL=""  # Empty for AWS S3
AWS_PUBLIC_ENDPOINT_URL=""  # Empty for AWS S3
AWS_BUCKET_NAME=your-s3-bucket
AWS_ACCESS_KEY_ID=your-aws-key
AWS_SECRET_ACCESS_KEY=your-aws-secret
```

**Option 3: External S3-compatible storage** (for example, your own MinIO or RustFS server)
Update `.env.production`:

```bash
AWS_ENDPOINT_URL="http://your-minio-host:9000"
AWS_PUBLIC_ENDPOINT_URL="https://your-public-minio-url"
AWS_ACCESS_KEY_ID=your-access-key
AWS_SECRET_ACCESS_KEY=your-secret-key
AWS_BUCKET_NAME=your-bucket
```

## Maintenance Mode

When performing upgrades, data migrations, or other maintenance tasks that require taking the application offline, you can enable maintenance mode to display a friendly message to users instead of error pages.

Maintenance mode is handled by nginx and works even when the application is stopped.

### Enable Maintenance Mode

Create the maintenance config file inside the nginx container:

```bash
docker exec testplanit-nginx sh -c 'cat > /etc/nginx/maintenance.json << EOF
{
  "startTime": "2025-01-15T10:00:00Z",
  "expectedDuration": 30
}
EOF'
```

Replace `startTime` with the current UTC time (ISO format) and `expectedDuration` with expected minutes.

### Disable Maintenance Mode

```bash
docker exec testplanit-nginx rm /etc/nginx/maintenance.json
```

No nginx reload is required - the check happens on each request.

### How It Works

- When `/etc/nginx/maintenance.json` exists, nginx returns a 503 status with a static maintenance page
- The `/health` endpoint remains available for monitoring systems
- File storage access continues to work during maintenance
- The maintenance page is served from `/etc/nginx/maintenance.html`
- The page loads `/maintenance.json` to display start time and countdown

### Customizing the Maintenance Page

To customize the maintenance message, edit `maintenance.html` in the repository and redeploy.

### Typical Maintenance Workflow

```bash
# 1. Enable maintenance mode
docker exec testplanit-nginx sh -c 'cat > /etc/nginx/maintenance.json << EOF
{
  "startTime": "'$(date -u +%Y-%m-%dT%H:%M:%SZ)'",
  "expectedDuration": 30
}
EOF'

# 2. Stop application services
docker compose -f docker-compose.prod.yml stop prod workers

# 3. Perform maintenance (backups, migrations, updates, etc.)
# ...

# 4. Start application services
docker compose -f docker-compose.prod.yml start prod workers

# 5. Verify application is healthy
curl http://localhost:30000/api/health

# 6. Disable maintenance mode
docker exec testplanit-nginx rm /etc/nginx/maintenance.json
```

## Production Considerations

### Security

- **Encryption Key**: Set `ENCRYPTION_KEY` for encrypting sensitive data stored in the database (e.g., integration credentials, API tokens). Generate a secure 256-bit key:

  ```bash
  openssl rand -hex 32
  ```

  Add it to your `.env.production`:

  ```bash
  ENCRYPTION_KEY=your-generated-64-character-hex-string
  ```

  :::warning
  The encryption key must remain consistent across deployments. If you change or lose this key, encrypted data will become unreadable. Store it securely and include it in your backup procedures.

  An integration whose credentials can no longer be decrypted refuses to make outbound requests rather than sending a value it could not read, and reports that its stored credentials could not be read. Recover by editing the integration, re-entering its credentials, and saving — that rewrites them with the current key.
  :::

- **Secrets Management**: Never commit production secrets to git. Use secure methods:
  - Host environment variables
  - Docker secrets
  - Secrets management tools (Vault, AWS Secrets Manager)
- **HTTPS**: Configure external reverse proxy for SSL/TLS termination
- **Firewall**: Restrict access to internal service ports (5432, 6379, 9200, 9000)
- **Content Security Policy**: Pages carry a `Content-Security-Policy` header that only lets the scripts the server emitted run. It is sent in report-only mode by default, so the browser logs what it would block without blocking it. Watch the application log for `[csp] violation` lines, add any host they name that you expect to `CSP_ALLOWED_ORIGINS`, then set `CSP_MODE=enforce`. See [Content Security Policy](environment-variables.md#content-security-policy).
- **Link previews**: When a TestPlanIt link is pasted into a chat client, the client fetches it without a session to build its preview card. By default (`LINK_PREVIEW_MODE=safe`) the card names only the kind of record — "Test Run", "Test Case" — so no project or record name can reach a channel whose members lack access. Set `LINK_PREVIEW_MODE=names` to put record and project names on the card instead; anyone who can reach the link then sees them without signing in, so enable it only where that is acceptable.

### Monitoring & Maintenance

- Set up log aggregation for all services
- Monitor disk usage in `docker-data/` volumes
- Monitor memory usage (especially Elasticsearch)
- Set up health check alerts for critical services
- Schedule regular backups of `docker-data/`

### Scaling Considerations

- Workers can be scaled horizontally (multiple worker containers)
- Valkey acts as job queue ensuring jobs are processed only once
- For large deployments, use external managed services:
  - Amazon RDS for PostgreSQL
  - Amazon ElastiCache for Redis/Valkey
  - Amazon OpenSearch for Elasticsearch
  - Amazon S3 for file storage

### High Availability with Valkey Sentinel

For production environments where Valkey uptime is critical, TestPlanIt supports [Redis/Valkey Sentinel](https://redis.io/docs/latest/operate/oss_and_stack/management/sentinel/) for automatic failover. When the master goes down, Sentinel promotes a replica and the app reconnects automatically.

Set these environment variables to enable Sentinel mode:

```bash
# Comma-separated list of sentinel host:port addresses
VALKEY_SENTINELS="sentinel1:26379,sentinel2:26379,sentinel3:26379"

# Master group name (default: mymaster)
VALKEY_SENTINEL_MASTER="mymaster"

# Password for sentinel instances, if required (separate from master password)
# VALKEY_SENTINEL_PASSWORD=""

# The password from VALKEY_URL is used to authenticate with the Valkey master
VALKEY_URL="valkey://:your-master-password@unused-host:6379"
```

When `VALKEY_SENTINELS` is set, the app connects through Sentinel instead of directly. The host in `VALKEY_URL` is ignored (Sentinel discovers the master), but the password is still used to authenticate with the master instance.

Managed services like **AWS ElastiCache with Multi-AZ** and **Azure Cache for Redis** handle Sentinel internally. For these, use the standard `VALKEY_URL` with the primary endpoint provided by the service -- no Sentinel configuration needed.

### Production Checklist

- [ ] Custom domain configured with SSL certificate
- [ ] NEXTAUTH_SECRET set to secure random value
- [ ] ADMIN_PASSWORD changed from default
- [ ] Email server configured (if using notifications)
- [ ] External reverse proxy configured
- [ ] Backup strategy implemented
- [ ] Monitoring and alerting configured
- [ ] Log retention policies set
- [ ] Security firewall rules applied
