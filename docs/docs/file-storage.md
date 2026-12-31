---
sidebar_position: 9
title: File Storage & Attachments
---

# File Storage & Attachments

TestPlanIt supports file attachments across test cases, test runs, sessions, and other entities. The system supports AWS S3 and S3-compatible storage backends (such as the bundled RustFS) for secure, scalable file management.

## Overview

The file storage system provides:

- **Secure file uploads** with signed URL generation
- **Multiple storage backends** (AWS S3, RustFS, and other S3-compatible services)
- **File type validation** and size limits
- **Attachment management** across all entities
- **Access control** for attachment records, and signed-in file access in proxy mode

## Supported File Types

TestPlanIt accepts a wide variety of file types:

- **Images**: PNG, JPG, JPEG, GIF, WebP, SVG
- **Documents**: PDF, DOC, DOCX, TXT, RTF
- **Spreadsheets**: XLS, XLSX, CSV
- **Presentations**: PPT, PPTX
- **Archives**: ZIP, RAR, 7Z
- **Code**: JS, TS, JSON, XML, HTML, CSS
- **Other**: Log files, configuration files, and more

## Storage Configuration

### AWS S3 Setup

Configure AWS S3 in your `.env` file:

```env
# AWS S3 Configuration
AWS_ACCESS_KEY_ID=your_access_key
AWS_SECRET_ACCESS_KEY=your_secret_key
AWS_REGION=us-east-1
AWS_BUCKET_NAME=your-bucket-name

# Optional: Custom S3 endpoint (for S3-compatible services)
# AWS_ENDPOINT_URL=https://your-s3-endpoint.com
```

:::caution Avoid dots in the bucket name
A name like `com.example.testplanit` cannot be addressed as
`com.example.testplanit.s3.<region>.amazonaws.com`, because a TLS wildcard
matches only one label — the certificate check fails outright.

The AWS SDK detects this and falls back to path-style URLs
(`https://s3.<region>.amazonaws.com/<bucket>/<key>`), so TestPlanIt works with
such a bucket. But anything that builds an S3 URL by hand, or any tool assuming
virtual-hosted addressing, will break against it. Prefer a name with no dots.
:::

#### Running without static keys

When TestPlanIt runs on AWS, you can skip the two credential lines entirely:

```env
# No AWS_ACCESS_KEY_ID / AWS_SECRET_ACCESS_KEY at all
AWS_REGION=us-east-1
AWS_BUCKET_NAME=your-bucket-name
```

With both omitted, the AWS SDK uses its default provider chain and picks up
whichever role the workload already has — an EC2 instance role, EKS IRSA, an
ECS task role, SSO, or the shared config file. Nothing long-lived is stored in
`.env`, and credentials rotate on their own.

Grant the permissions below to that **role** instead of to an IAM user. Omit
both variables or set both: supplying only one is treated as supplying neither,
and the container will fail to reach storage.

This applies to AWS only. RustFS and other S3-compatible services authenticate
with static keys, so those deployments always set both.

#### Required AWS Permissions

Your AWS user — or the role, if you are using the provider chain above — needs the following S3 permissions:

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Effect": "Allow",
      "Action": [
        "s3:GetObject",
        "s3:PutObject",
        "s3:DeleteObject",
        "s3:GetObjectVersion",
        "s3:PutObjectAcl"
      ],
      "Resource": "arn:aws:s3:::your-bucket-name/*"
    },
    {
      "Effect": "Allow",
      "Action": [
        "s3:ListBucket",
        "s3:GetBucketLocation"
      ],
      "Resource": "arn:aws:s3:::your-bucket-name"
    }
  ]
}
```

### Bundled Storage (RustFS)

The Docker Compose files and the Helm chart include [RustFS](https://github.com/rustfs/rustfs), an open-source (Apache-2.0) S3-compatible server, as the bundled file storage. For compatibility with existing configurations, the service is still named `minio` and is enabled with the `with-minio` profile of `docker-compose.prod.yml` (or the `prod` profile of `docker-compose.yml`):

```env
# Bundled storage (RustFS)
AWS_ACCESS_KEY_ID=minioadmin
AWS_SECRET_ACCESS_KEY=minioadmin123
AWS_REGION=us-east-1
AWS_BUCKET_NAME=testplanit
AWS_ENDPOINT_URL=http://minio:9000
```

The `minio-init` service creates the bucket on startup, allows anonymous read-only access to its files, and sets the CORS rules browsers need for presigned uploads. Files are stored in `./docker-data/rustfs`.

The RustFS console is available at `http://localhost:9001` (set with `DOCKER_MINIO_CONSOLE_PORT`). Sign in with the access key and secret above.

:::warning Upgrading from MinIO
Earlier releases bundled MinIO, which no longer publishes Docker images. Existing Docker Compose installs must migrate their files to RustFS, and TestPlanIt will not start until they do. Helm installs need a volume snapshot before upgrading. See [Migrating from MinIO to RustFS](/docs/migrating-from-minio).
:::

### Other S3-Compatible Services

Any S3-compatible service works, including a MinIO server you run yourself. Set `AWS_ENDPOINT_URL` to the service's S3 API URL, provide its access key and secret, and create the bucket (`testplanit` or your configured `AWS_BUCKET_NAME`). See [Storage Modes](#storage-modes) to choose between direct and proxy access.

## File Upload Process

### User Interface

Users can attach files in several ways:

1. **Drag and Drop**: Drag files directly onto attachment areas
2. **File Browser**: Click "Choose Files" to open file picker
3. **Rich Text Editor**: Paste images directly into rich text fields
4. **Bulk Upload**: Select multiple files at once

### External Links as Attachments

Anywhere you can upload a file as an attachment — test cases, test runs, results, exploratory sessions — you can also attach an **external link** instead of a file. Click **Add Link** next to the file picker, paste the URL, optionally give it a display name and a short description, and click Add. The link appears in the attachment list alongside any uploaded files.

External-link attachments are stored as regular `Attachments` rows with `mimeType: "text/uri-list"` — no file is uploaded to storage, the URL itself is the payload. The attachment list renders them with a link icon (instead of a file thumbnail) and opens them in a new tab when clicked. Display, edit, and delete behave the same as for file attachments.

Use this when the evidence lives in another system — a Jira ticket, a CI build, a Looker dashboard, a Confluence runbook, a recorded session — rather than as a downloadable file.

### Storage Modes

TestPlanIt supports two upload modes depending on your deployment:

#### Direct Mode (Default)

Used when storage is publicly accessible from the browser:

1. Frontend requests a presigned URL from the API
2. Browser uploads directly to storage using the presigned URL
3. No file data passes through the Next.js server

This is the most efficient mode as files upload directly to storage.

:::danger Direct mode needs storage to be anonymously **readable**, not just reachable

After uploading, the app keeps the presigned URL **with its query signature
stripped** and stores that bare URL as the file's location. Every later read of
that file is therefore an unauthenticated request straight to your bucket.

So direct mode works only if objects can be fetched with no credentials. On AWS
S3 that means a bucket open to the world — the opposite of the Block Public
Access settings recommended above. **A private S3 bucket must use proxy mode.**

Get this wrong and uploads appear to succeed (the `PUT` really does store the
object) while the file is unreadable afterwards, returning:

```xml
<Error><Code>AccessDenied</Code><Message>Access Denied</Message></Error>
```

:::

#### Proxy Mode

Used when storage is not publicly accessible from the browser. That covers two
common setups:

- The bundled storage running inside a Docker network, reachable only as `http://minio:9000`
- **A private S3 bucket** — any bucket with Block Public Access enabled, which
  is the recommended configuration

1. Browser sends file to a Next.js server action
2. Server action uploads the file to storage internally
3. Server returns a proxy URL (`/api/storage/...`) for accessing the file

Enable proxy mode by setting `IS_HOSTED=true` in your environment:

```env
IS_HOSTED=true
```

:::tip When to use Proxy Mode
Enable proxy mode if **either** is true:

- Your storage is reachable only inside the Docker network
  (`http://minio:9000`). Without proxy mode the app hands the browser presigned
  URLs pointing at an internal hostname, causing **mixed content errors** and
  **upload failures**.
- Your bucket blocks public access. Uploads will succeed and then every read
  fails with `AccessDenied`, because the stored URL is unsigned — see the
  warning under Direct Mode.

The variable is named `IS_HOSTED` for historical reasons; it is read in exactly
two places, both about storage, and setting it does not turn on multi-tenancy
or anything else. Read it as "storage is not publicly readable".
:::

:::info Technical Note
Proxy mode uses Next.js Server Actions instead of Route Handlers. This is because Next.js App Router Route Handlers have a hardcoded 1MB body size limit that cannot be configured. Server Actions support configurable body size limits via `experimental.serverActions.bodySizeLimit` in `next.config.ts`.
:::

#### Alternative: Public Endpoint URL

If you prefer direct browser-to-storage uploads (better performance for large files), you can expose the storage publicly and set `AWS_PUBLIC_ENDPOINT_URL` instead:

```env
AWS_PUBLIC_ENDPOINT_URL=https://yourdomain.com
```

This tells the app to generate presigned URLs using your public domain instead of the internal storage hostname. The Nginx reverse proxy included in the Docker setup routes `/testplanit/` requests to the bundled storage automatically. This approach avoids the need for `IS_HOSTED=true` but requires the storage to be reachable through your reverse proxy.

#### Direct mode against AWS S3 requires a CORS policy

In direct mode the browser sends the file to `s3.amazonaws.com`, a different
origin from your instance, and the `Content-Type` header makes it a
[preflighted request](https://developer.mozilla.org/docs/Web/HTTP/CORS). S3
rejects the preflight unless the bucket allows your origin:

```bash
aws s3api put-bucket-cors --bucket your-bucket-name --cors-configuration '{
  "CORSRules": [{
    "AllowedOrigins": ["https://testplanit.example.com"],
    "AllowedMethods": ["PUT", "POST", "GET", "HEAD"],
    "AllowedHeaders": ["*"],
    "ExposeHeaders": ["ETag"],
    "MaxAgeSeconds": 3000
  }]
}'
```

If you list `AllowedHeaders` by name instead of `"*"`, include both
`Content-Type` and `Content-Disposition`: an upload that is saved as a
download, such as an HTML, SVG or Office file, sends both.

This failure leaves **nothing in the application logs** — the browser blocks the
request before it reaches your server — so check the browser console rather than
the server when an upload fails silently.

Proxy mode needs no CORS rule at all: the browser only ever talks to your own
origin.

### Upload Flow

1. **File Selection**: User selects or drops files
2. **Validation**: System checks file type and size limits
3. **Mode Detection**: System determines direct vs proxy mode
4. **Upload**:
   - *Direct mode*: Frontend requests presigned URL, uploads directly to storage
   - *Proxy mode*: Frontend calls server action, which uploads to storage
5. **Metadata Storage**: File information stored in database
6. **Attachment Link**: File linked to parent entity

### File Size Limits

Each upload type has its own ceiling:

| Upload type            | Maximum size         |
| ---------------------- | -------------------- |
| Attachments            | 10 MB (configurable) |
| Inline document images | 10 MB (configurable) |
| Project icons          | 4 MB                 |
| Avatars                | 2 MB                 |

A file over the limit is rejected before it is stored, with a message naming the
maximum for that type.

Attachments and inline document images share one knob, `UPLOAD_MAX_MB` (default
`10`). Set it in the `.env` that Docker Compose reads, then restart:

```bash
# testplanit/.env
UPLOAD_MAX_MB=100
```

```bash
docker compose -f docker-compose.prod.yml up -d prod
```

No rebuild is needed, on an image you built or one you pulled. Next.js freezes
the matching server-action body limit into the standalone build, so the
container entrypoint rewrites that frozen value from `UPLOAD_MAX_MB` on every
start — one variable drives both the transport limit and the per-file check. On
Kubernetes, set `config.uploadMaxMb` in your Helm values instead. Project icons
and avatars are deliberately fixed — they are UI thumbnails, not operator-sized
user payloads.

The bundled nginx separately caps any request body sent to the app at 10 MB. In
proxy mode the file travels through the app server, so that ceiling applies to
the upload as well — raising `UPLOAD_MAX_MB` alone is not enough. See
`nginx-local/README.md` for how to raise it per deployment.

- **Total attachments**: No limit per entity

## Attachment Management

### Viewing Attachments

Attachments appear in several locations:

- **Test Case Details**: View all case attachments
- **Test Run Results**: See evidence and screenshots
- **Session Results**: View session documentation
- **Rich Text Content**: Inline images and documents

### Download and Access

- **Direct Download**: Click attachment name to download
- **Preview**: Supported file types show inline preview (see [Inline Previews](#inline-previews))
- **Secure Access**: In proxy mode, downloads require a signed-in session or an API token
- **Permission Checks**: The attachments listed on an entity follow that entity's permissions. A file's address is not checked against the entity (see [Access Control](#access-control))

### Inline Previews

Many attachment types render inline rather than only downloading:

- **Images and PDFs** render inline on an entity's details view and open in a large-preview carousel. The carousel is keyboard-navigable — the left/right arrow keys move between attachments and Escape closes it.
- **Word (`.docx`), Excel (`.xlsx`, `.xls`), and PowerPoint (`.pptx`) documents** render in the browser: Word and Excel as formatted HTML, and PowerPoint slide-by-slide with previous/next controls.
- **Text and Markdown files** show their contents inline, with Markdown formatted and fenced code blocks syntax-highlighted.

Full Office documents render only in the large preview (details view and carousel); in the compact attachment-count list they stay icon-only, so listing many attachments stays fast.

An Office document falls back to a generic file icon with a download link when it can't be previewed — files larger than 25 MB, empty spreadsheets, and legacy binary `.doc` and `.ppt` files, which have no client-side renderer.

A PDF, text file or Office document stored on a host other than the configured storage shows the same icon and download link, with a note that it can't be previewed because it is stored on another host. See [Files on a previous storage host](#files-on-a-previous-storage-host).

### Deleting Attachments

Users with appropriate permissions can:

1. Click the delete (×) button next to attachment
2. Confirm deletion in dialog
3. The attachment moves to the Trash; its file stays in storage

An administrator can restore a deleted attachment from **Admin > Trash**, or purge it. Purging removes the database record and deletes the file from storage. The file is kept when another attachment still uses it, which happens when a test case with attachments has been copied, or when its address is not a file in the attachments folder (see [Acting on attachments](#acting-on-attachments)). External-link attachments have no file to delete.

:::warning
Purged attachments cannot be recovered. Ensure you have backups if needed.
:::

### Managing All Attachments

**Admin > Attachments** lists every file and external link attached anywhere on the instance: test cases, test runs, results, sessions, issues and requirements. It is available to administrators only.

Each row shows the attachment's name, size, status, what it is attached to, the project, type, who created it and when, and its note. The **Shared file** column shows how many other attachments are stored as the same file, which happens when the item it was attached to has been copied; select the count to list them.

#### Finding attachments

- The search box matches the name and the note.
- **Status**: Active, Deleted, Parent deleted (the item it is attached to is in the Trash) or Unattached (attached to nothing).
- **Attached to**: the kind of item, such as test case, test run or session result.
- **Project**, **Type** and **Created by**.

Every filter accepts more than one value. External links appear in the Type filter as **Links**.

The info button on a row opens its details, including the storage key of the file.

#### Acting on attachments

Tick one or more rows to act on them together, or use the buttons in a row's details. The header checkbox selects the rows loaded so far; once they are all selected, **Select all matches** selects every attachment that matches the current filters, up to 50,000 at a time.

| Action | What it does |
| --- | --- |
| **Detach** | Removes the attachment from the item it is attached to. It stays in the list as Unattached. |
| **Delete** | Moves the attachment to the Trash. It is hidden from the item it is attached to, and its file stays in storage. |
| **Restore** | Brings a deleted attachment back. |
| **Purge** | Permanently removes a deleted attachment and deletes its file from storage. |

Only deleted attachments can be purged, so removing an attachment for good is two steps: Delete, then Purge.

Before anything changes, a confirmation shows how many of the selected attachments the action applies to. For a purge it also shows:

- how many stored files will be deleted, and their total size
- how many files stay in storage because another attachment still uses them
- how many files are still shown in a saved test case or session version; those versions will no longer be able to open the file

A purge, here or in **Admin > Trash**, deletes a file only when the attachment's address names a file in the attachments folder (`uploads/attachments`), with no empty, `.` or `..` path segment, no backslash and no ASCII control character in its key, and at least one letter or digit (A–Z, 0–9) in its name. For any other address the attachment is removed and the stored file stays. A file also stays while any other attachment's address could name it, on any host and in the spellings this instance or a URL parser reads.

Each action is recorded in the audit log. An action on several attachments is recorded as a single entry that lists them.

#### Finding what storage holds

The **Storage** tab compares the files in the storage bucket with the database. Select **Scan** to start a scan; it runs in the background and the tab updates when it finishes. Scans are only started by hand.

The **Storage** tab is not shown on an instance that sets `INSTANCE_TENANT_ID` or `MULTI_TENANT_MODE=true`. Storage scans and deleting orphaned files are not available there, and their API routes answer `403`.

A scan looks at everything under `uploads/` and gives each file a status:

| Status | Meaning |
| --- | --- |
| **In use** | Something refers to the file: an attachment, an image embedded in rich text, a saved version, a user avatar, a project icon or an import. |
| **Orphaned** | Nothing refers to the file. |

The tab shows how many files storage holds, how much of that is orphaned, and when the last scan ran. The list can be searched by key and filtered by status and folder, and opens on every file, largest first.

Orphaned files can be deleted: tick them and select **Delete**. The delete goes by the last scan and does not search the database again, so a file that came into use after the scan would be deleted with the rest. When the last scan is more than a day old, the dialog says so; run a new scan first if that matters. Nothing can be deleted while a scan is running or after one that did not finish. A file uploaded to a form that has not been saved yet is an orphan until it is, so deleting very recent orphans can remove an upload someone is still working with.

A scan also finds attachments whose file is not in the configured storage. The tab shows how many there are, and **Show** lists them on the Attachments tab, where they carry a **File missing** status that can also be chosen in the Status filter.

A file whose address points at a host other than the configured storage, such as the storage an instance used before it was moved, carries an **On another host** status. Hover over it to see the host. These files are outside the bucket a scan reads, so a scan neither lists them nor reports them missing, and purging the attachment does not remove them from that host.

## Security Features

### Access Control

- **Attachment records**: Which attachments a user sees on an entity follows that entity's permissions
- **Attachment addresses**: After an attachment is created, only an administrator can change its address (`url`)
- **File addresses**: A file is served to anyone who is allowed to request its address, without a check against the entity it is attached to. The address of a new file contains a random part
- **Uploads**: Presigned upload URLs are valid for 60 seconds. An account with access level `NONE` cannot upload files
- **Proxy mode**: Every file request goes through `/api/storage` and requires a signed-in session or an API token. An account with access level `NONE` gets only its own avatar
- **Direct mode**: Files are read straight from the bucket, which must be publicly readable (see [Storage Modes](#storage-modes)). Anyone who has a file's address can read it without signing in

### File Validation

- **Type Checking**: Project icons, avatars, and inline document images accept image files only; attachments accept any file type
- **Size Limits**: Each upload type has a maximum size (see [File Size Limits](#file-size-limits))
- **Safe Serving**: In proxy mode, only images, PDFs, plain text, audio, and video open in the browser; every other file type is sent as a download

## API Reference

### Get Upload URL

Used by the browser in direct mode. Requires a signed-in session.

```http
GET /api/get-attachment-url?prependString=<prefix>
```

Response:

```json
{
  "success": {
    "url": "https://s3.amazonaws.com/bucket/uploads/attachments/...?X-Amz-Signature=..."
  }
}
```

The URL accepts one `PUT` of the file and is valid for 60 seconds. `prependString` is optional and becomes the start of the object's file name.

### Upload a File

Uploads a file through the application. Accepts a signed-in session or an [API token](./api-tokens.md).

```http
POST /api/upload-attachment
Content-Type: multipart/form-data

file: <the file>
prependString: <prefix> (optional)
```

Response:

```json
{
  "success": {
    "url": "/api/storage/uploads/attachments/1700000000000_9f2c4e7a1b3d4f6a8c0e2b4d6f8a1c3e_screenshot.png",
    "key": "uploads/attachments/1700000000000_9f2c4e7a1b3d4f6a8c0e2b4d6f8a1c3e_screenshot.png"
  }
}
```

### File Downloads

- **Proxy mode**: `GET /api/storage/<key>` returns the file. It requires a signed-in session or an API token. An account with access level `NONE` gets only its own avatar.
- **Direct mode**: Files are downloaded from the storage URL saved with the attachment.

## Troubleshooting

### Upload Failures

**Issue**: Files fail to upload
**Solutions**:

- Check file size against limits
- Verify file type is supported
- Ensure storage backend is accessible
- Check network connectivity

### Access Denied Errors

**Issue**: Cannot download attachments
**Solutions**:

- Verify user has access to parent entity
- Check if attachment still exists in storage
- Ensure storage credentials are valid
- Review bucket permissions

### Files on a previous storage host

**Issue**: PDF, text and Office attachments show "This file can't be previewed because it is stored on another host" instead of a preview. Images and videos on the same host still display.

**Cause**: The attachment's address points at a storage host the instance no longer uses, for example a bucket it was moved away from. The [Content Security Policy](environment-variables.md#content-security-policy) allows pages to read files only from the configured storage, and the browser blocks the rest.

**Solutions**:

- In **Admin > Attachments**, choose **On another host** in the Status filter to list the affected files, and hover over the status to see the host.
- If the old host still serves the files, add its origin to `CSP_ALLOWED_ORIGINS`, for example `CSP_ALLOWED_ORIGINS=https://old-bucket.s3.us-east-1.amazonaws.com`, and restart TestPlanIt.
- The application log names each blocked host in a `[csp] violation` line.

### Broken Images (400 from `/_next/image`)

**Issue**: Project icons or avatars are broken in some places (e.g. the header
Projects dropdown) but fine in others (e.g. Admin → Projects). The browser
console shows repeated `Failed to load resource: 400` for `image`.

**Cause**: Next.js's image optimizer is on and rejecting your storage host. It
only serves URLs whose host+path are in `next.config`'s `remotePatterns`
allowlist, which is baked at **build time** from `BASE_DOMAIN`. If `BASE_DOMAIN`
didn't reach the build (or doesn't match your real domain), `/_next/image`
returns `400`. Components that render through `<ProjectIcon>` (Admin) set
`unoptimized` and bypass the optimizer, which is why they still work — that's the
"some places" symptom.

**Solutions**:

- **Recommended:** rebuild with `SELF_HOSTED=true` (the compose default) so the
  optimizer is off and images load straight from storage on any domain. It must
  be a **build arg** — a runtime `.env.production` value is read too late and has
  no effect. See [Images and custom domains](./building-from-source.md#images-and-custom-domains).
- Confirm what the running image actually baked (this is authoritative — not a
  browser cache issue if it says `false`):
  ```bash
  docker exec testplanit-prod \
    grep -o '"unoptimized":[a-z]*' /app/testplanit/.next/required-server-files.json
  # → "unoptimized":true on a correct self-hosted build
  ```
- If you want the optimizer on instead, rebuild with `SELF_HOSTED=false` **and**
  `BASE_DOMAIN=<your real domain>`.
- After a correct rebuild, hard-refresh (Cmd/Ctrl+Shift+R) to drop cached `400`s.

### Storage Configuration

**Issue**: Storage backend not working
**Solutions**:

- Verify environment variables are set
- Test storage connectivity
- Check bucket exists and is accessible
- Review storage credentials

### Performance Issues

**Issue**: Slow upload/download speeds
**Solutions**:

- Check network bandwidth
- Consider using CDN for downloads
- Optimize file sizes before upload
- Monitor storage backend performance

## Best Practices

### For Users

1. **File Organization**: Use descriptive file names
2. **Size Optimization**: Compress large images before upload
3. **File Types**: Use appropriate formats for content
4. **Security**: Don't upload sensitive information

### For Administrators

1. **Storage Monitoring**: Monitor storage usage and costs
2. **Backup Strategy**: Implement regular backups
3. **Access Policies**: Review and update bucket policies
4. **Performance**: Monitor upload/download metrics
5. **Security**: Regular security audits of storage access

## Advanced Configuration

### Custom Storage Backends

TestPlanIt can be extended to support additional storage backends by implementing the storage interface.

### CDN Integration

For better performance, put CloudFront or a similar CDN in front of the bucket and point `AWS_PUBLIC_ENDPOINT_URL` at it. Add the CDN's origin to `CSP_ALLOWED_ORIGINS`:

```env
# CDN Configuration
AWS_PUBLIC_ENDPOINT_URL=https://d123456789.cloudfront.net
CSP_ALLOWED_ORIGINS=https://d123456789.cloudfront.net
```

### Backup and Archival

Consider implementing:

- **Automated backups** of attachment storage
- **Lifecycle policies** for old attachments
- **Cross-region replication** for disaster recovery
- **Archive storage** for infrequently accessed files