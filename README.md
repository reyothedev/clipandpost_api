
# ClipAndPost API

Backend Express API for **ClipAndPost**, designed for native serverless execution on **Vercel** with local standalone development support and **Supabase PostgreSQL** database foundation.

---

## Architecture Overview

- **Runtime**: Node.js (ES Modules, `"type": "module"`)
- **Framework**: Express.js
- **Database**: Supabase PostgreSQL with Row Level Security (RLS)
- **Database Client**: `@supabase/supabase-js` (Official JavaScript SDK)
- **Serverless Architecture**: Vercel Serverless Functions powered by Fluid Compute (zero-configuration Express)
- **Local Dev**: Hot-reloading via Nodemon with standalone HTTP server listener

---

## Local Development Setup

### 1. Prerequisites
- Node.js (v20+ recommended, tested on Node 22)
- npm (v10+)
- Supabase project (cloud or local)

### 2. Installation
Navigate into the API directory and install dependencies:
```bash
cd clipandpost_api
npm install
```

### 3. Environment Configuration
Create a local `.env` file from `.env.example`:
```bash
cp .env.example .env
```
Default local variables:
```ini
PORT=5000
NODE_ENV=development
FRONTEND_URL=http://localhost:3000

# Supabase Credentials (obtain from Supabase Dashboard > Project Settings > API)
SUPABASE_URL=https://your-project-id.supabase.co
SUPABASE_SERVICE_ROLE_KEY=your-supabase-service-role-key
SUPABASE_ANON_KEY=your-supabase-anon-key
```

### 4. Running the Development Server
Start the local API with hot reloading:
```bash
npm run dev
```
The server will start at `http://localhost:5000`.

To run without nodemon:
```bash
npm start
```

---

## Supabase Database Setup

The database schema is defined in SQL migrations under [`supabase/migrations/`](file:///e:/My%20Projects/clipandpost/clipandpost_api/supabase/migrations/20261127000000_initial_schema.sql) and as a consolidated script in [`database/schema.sql`](file:///e:/My%20Projects/clipandpost/clipandpost_api/database/schema.sql).

### Core Tables & Entity Relationships

```
auth.users (Supabase Auth)
    │
    └── public.profiles (1:1 with auth.users)
            │
            ├── public.instagram_accounts (connected Instagram accounts)
            │       │
            │       └── public.schedules (references instagram_accounts)
            │
            └── public.projects (clipping projects)
                    │
                    ├── public.source_videos (1:1 with project, uploaded source video)
                    │       │
                    │       └── public.clips (1:N clips generated from source video)
                    │
                    └── public.schedules (1:N publishing schedules for project clips)
```

1. **`profiles`**: Linked 1:1 with `auth.users(id) ON DELETE CASCADE`. Tracks user profile info (`email`, `full_name`, `avatar_url`). Includes a trigger (`on_auth_user_created`) to auto-provision profiles on user signup.
2. **`instagram_accounts`**: Tracks authenticated Instagram creator/business accounts (`instagram_user_id`, `username`, `access_token`, `status`). Unique per user + Instagram account.
3. **`projects`**: Top-level project container (`name`, `status`, `clip_duration_seconds`, `thumbnail_options`). Supported statuses: `draft`, `source_video_uploaded`, `clips_processing`, `clips_ready`, `scheduled`, `publishing`, `completed`, `failed`, `cancelled`.
4. **`source_videos`**: The uploaded source video for a project (`storage_path`, `filename`, `file_size_bytes`, `duration_seconds`, `status`, `error_message`). Unique constraint enforces 1 source video per project.
5. **`clips`**: Generated clips split from the source video (`sequence_index`, `storage_path`, `thumbnail_path`, `start_time_seconds`, `end_time_seconds`, `duration_seconds`, `status`, `instagram_media_id`). Sequence ordered per project.
6. **`schedules`**: Publishing configuration and execution tracking (`publish_mode`: `schedule` or `publish_now`, `start_time`, `interval_seconds`, `completed_clips_count`, `total_clips_count`, `status`).

### Row Level Security (RLS)

Row Level Security is enabled on **all 6 tables**:
- Authenticated users can only read and manage records that belong to their `auth.uid()`.
- The Express backend connects using the **Service Role Key** (`SUPABASE_SERVICE_ROLE_KEY`), which securely bypasses RLS for background workers, webhook operations, and automated processing.
- The **Service Role Key must never be exposed to the client/browser**.

### How to Apply the Database Schema

#### Option A: Supabase Dashboard (Recommended for quick setup)
1. Log in to your [Supabase Dashboard](https://supabase.com/dashboard).
2. Open your project and select **SQL Editor** from the left navigation.
3. Click **New Query**.
4. Copy the entire contents of [`database/schema.sql`](file:///e:/My%20Projects/clipandpost/clipandpost_api/database/schema.sql) (or [`supabase/migrations/20261127000000_initial_schema.sql`](file:///e:/My%20Projects/clipandpost/clipandpost_api/supabase/migrations/20261127000000_initial_schema.sql)).
5. Paste into the SQL editor and click **Run**.
6. Verify in the **Table Editor** that all 6 tables (`profiles`, `instagram_accounts`, `projects`, `source_videos`, `clips`, `schedules`) are created with RLS enabled.

#### Option B: Supabase CLI
If using the Supabase CLI:
```bash
supabase db push
```

---

## Health Check Endpoint

### `GET /api/health`

Verify that the API is running.

**Example Request**:
```bash
curl http://localhost:5000/api/health
```

**Response (`200 OK`)**:
```json
{
  "success": true,
  "message": "ClipAndPost API is running",
  "timestamp": "2026-11-27T10:11:59.052Z"
}
```

---

## Error Handling

- **404 Not Found**: Any route not defined in the API returns JSON:
  ```json
  {
    "success": false,
    "message": "Route not found: GET /api/unknown"
  }
  ```
- **Centralized Error Handling**: Unhandled exceptions return structured JSON. In development (`NODE_ENV=development`), stack traces are returned for debugging. In production (`NODE_ENV=production`), internal 500 error messages and stack traces are hidden to protect server internals.

---

## Vercel Deployment Guide

The API uses Vercel's zero-configuration Express integration. It runs as a single Vercel Function on Fluid Compute without requiring complex custom build scripts.

### Serverless Compatibility Design
- **Entrypoint (`index.js`)**: Exports the configured Express `app` directly without calling `app.listen()`. Vercel intercepts incoming HTTP requests and routes them to this handler.
- **Local Runner (`src/server.js`)**: Wraps `app.listen()` inside `if (!process.env.VERCEL)` so the port listener only runs locally and does not conflict with Vercel's invocation lifecycle.
- **`vercel.json`**: Minimal configuration utilizing the official schema without conflicting legacy build steps.

### Step-by-Step Vercel Deployment

#### Step 1: Push Code to Git
Push the repository to GitHub, GitLab, or Bitbucket.

#### Step 2: Import Project in Vercel
1. Log in to [Vercel](https://vercel.com).
2. Click **Add New...** > **Project**.
3. Select your repository.
4. In the **Project Settings**:
   - **Framework Preset**: Vercel automatically detects `Express.js` (or leave as `Other`).
   - **Root Directory**: Click **Edit** and select `clipandpost_api`.
   - **Build & Development Settings**: Leave blank/defaults (no build command needed).

#### Step 3: Configure Environment Variables in Vercel
Under **Environment Variables**, add the following:

| Name | Recommended Value | Environment | Description |
|---|---|---|---|
| `NODE_ENV` | `production` | Production, Preview | Enables production error sanitization |
| `FRONTEND_URL` | `https://clipandpost.online` | Production | Allowed CORS origin for frontend |
| `SUPABASE_URL` | `https://your-project.supabase.co` | Production, Preview | Supabase project URL |
| `SUPABASE_SERVICE_ROLE_KEY` | *(Secret Service Key)* | Production, Preview | Server-side privileged key (bypasses RLS) |
| `SUPABASE_ANON_KEY` | *(Public Anon Key)* | Production, Preview | Supabase public anonymous key |

#### Step 4: Deploy
Click **Deploy**. Vercel will bundle the backend into a Serverless Function on Fluid Compute.

---

## Custom Domain Setup (`api.clipandpost.online`)

To bind your custom subdomain `api.clipandpost.online` to this Vercel deployment:

1. In your Vercel Project Dashboard, go to **Settings** > **Domains**.
2. Enter `api.clipandpost.online` and click **Add**.
3. Vercel will display the DNS configuration required:
   - **Record Type**: `CNAME`
   - **Name / Host**: `api`
   - **Value / Destination**: `cname.vercel-dns.com`
4. Log into your DNS provider (e.g., Cloudflare, Namecheap, GoDaddy, Route 53):
   - Add a new **CNAME** record:
     - Name: `api`
     - Target: `cname.vercel-dns.com`
     - TTL: Auto / Default
     - Proxy status: If using Cloudflare, you can set "DNS only" during verification.
5. Return to Vercel and wait for DNS verification. Vercel will automatically issue and renew a free SSL/TLS certificate.

---

## Instagram API & OAuth Integration (Test Step 2)

ClipAndPost integrates with Meta's official **Business Login for Instagram** (Instagram API for Professional Accounts). This enables creators and businesses to connect their Instagram accounts directly without requiring a connected Facebook Page.

### 1. Meta Developer App Setup Guide

To configure your Meta Developer application for Instagram authentication:

1. **Log in to Meta for Developers**:
   - Go to [developers.facebook.com](https://developers.facebook.com/) and log in with your Facebook account.
2. **Create / Open Your App**:
   - Click **My Apps** > **Create App**.
   - Select **Other** as the use case, then choose **Business** (or relevant app type that supports the Instagram Graph API / Instagram Login).
   - Enter your App Name (e.g. `ClipAndPost`) and Contact Email.
3. **Add the Instagram Product**:
   - In the App Dashboard, locate **Instagram** (or **Instagram Graph API**) and click **Set Up**.
4. **Configure OAuth Redirect URIs**:
   - Under Instagram settings, locate **Valid OAuth Redirect URIs**.
   - Add your redirect callback URLs:
     - **Local Development**: `http://localhost:5000/api/instagram/callback`
     - **Production**: `https://api.clipandpost.online/api/instagram/callback`
   - Save changes.
5. **App Roles & Instagram Testers (For Development Mode)**:
   - While your app is in **Development Mode**, only accounts added as testers can authenticate.
   - Go to **App Roles** > **Roles** (or **Instagram Basic Display / Testers**).
   - Click **Add Instagram Testers** and enter your Instagram handle.
   - On Instagram (mobile app or web): Go to **Settings & Privacy** > **Website Permissions** > **Apps and Websites** > **Tester Invites**, and accept the invite.
   - *Requirement*: Ensure your Instagram account is an **Instagram Professional Account** (Creator or Business). Personal accounts cannot publish via the API.
6. **Obtain API Credentials**:
   - Go to **App Settings** > **Basic** (or the Instagram product settings).
   - Copy your **Instagram App ID** (or Client ID) and **Instagram App Secret**.

### 2. Environment Variables

Add the following keys to your `clipandpost_api/.env`:

```ini
# Meta / Instagram OAuth Credentials
INSTAGRAM_APP_ID=your_instagram_app_id
INSTAGRAM_APP_SECRET=your_instagram_app_secret
INSTAGRAM_REDIRECT_URI=http://localhost:5000/api/instagram/callback
INSTAGRAM_SCOPES=instagram_business_basic,instagram_business_content_publish
```

For production deployment on Vercel:
- Set `INSTAGRAM_REDIRECT_URI=https://api.clipandpost.online/api/instagram/callback`
- Set `BACKEND_URL=https://api.clipandpost.online`
- Set `FRONTEND_URL=https://clipandpost.online`

### 3. API Endpoints Reference

#### `GET /api/instagram/connect`
Initiates the OAuth connection flow.
- **Query params**:
  - `json=true` (optional): Returns `{ success: true, authorizationUrl: "..." }` as JSON instead of triggering an immediate 302 redirect. Useful for frontend apps requesting the link programmatically.
- **Behavior**: Generates a cryptographically secure 32-byte CSRF `state` token (valid for 15 minutes) and redirects the user to `https://www.instagram.com/oauth/authorize`.

#### `GET /api/instagram/callback`
OAuth redirect handler called by Instagram after user approves permissions.
- **Query params**: `code`, `state` (or `error`, `error_reason`, `error_description` on denial).
- **Behavior**:
  - Validates CSRF `state`.
  - Exchanges authorization code for short-lived access token via `https://api.instagram.com/oauth/access_token`.
  - Exchanges short-lived token for 60-day long-lived access token via `https://graph.instagram.com/access_token?grant_type=ig_exchange_token`.
  - Queries user profile via `https://graph.instagram.com/v21.0/me?fields=id,user_id,username,name,account_type,profile_picture_url`.
  - Stores credentials in backend session.
  - Redirects user back to frontend: `${FRONTEND_URL}/?instagram_connected=true&session_id=...`.

#### `GET /api/instagram/account`
Checks current authentication status and returns sanitized profile details.
- **Security**: Never exposes access tokens or app secrets.
- **Response (when connected)**:
  ```json
  {
    "success": true,
    "connected": true,
    "account": {
      "user_id": "178414...",
      "username": "example_creator",
      "account_name": "Example Creator",
      "account_type": "BUSINESS",
      "profile_picture_url": "https://..."
    }
  }
  ```
- **Response (when disconnected)**:
  ```json
  {
    "success": true,
    "connected": false
  }
  ```

#### `POST /api/instagram/disconnect`
Disconnects the connected Instagram account and clears session credentials.
- **Response**:
  ```json
  {
    "success": true,
    "message": "Instagram account disconnected successfully"
  }
  ```

---

## Testing the Deployed API

Once deployed and the domain has propagated, test the endpoints:

### 1. Test Health Endpoint
```bash
curl -i https://api.clipandpost.online/api/health
```

### 2. Test 404 Route
```bash
curl -i https://api.clipandpost.online/api/nonexistent
```

### 3. Test CORS Preflight
```bash
curl -i -X OPTIONS https://api.clipandpost.online/api/health \
  -H "Origin: https://clipandpost.online" \
  -H "Access-Control-Request-Method: GET"
```

