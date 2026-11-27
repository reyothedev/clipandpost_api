# ClipAndPost API

Backend Express API for **ClipAndPost**, designed for native serverless execution on **Vercel** with local standalone development support.

---

## Architecture Overview

- **Runtime**: Node.js (ES Modules, `"type": "module"`)
- **Framework**: Express.js
- **Serverless Architecture**: Vercel Serverless Functions powered by Fluid Compute (zero-configuration Express)
- **Local Dev**: Hot-reloading via Nodemon with standalone HTTP server listener

---

## Local Development Setup

### 1. Prerequisites
- Node.js (v20+ recommended, tested on Node 22)
- npm (v10+)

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

*(Note: `PORT` is not needed on Vercel as Vercel manages request routing).*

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
   - **Value / Destination**: `cname.vercel-dns.com` (or the specific record provided by Vercel)
4. Log into your DNS provider (e.g., Cloudflare, Namecheap, GoDaddy, Route 53):
   - Add a new **CNAME** record:
     - Name: `api`
     - Target: `cname.vercel-dns.com`
     - TTL: Auto / Default
     - Proxy status: If using Cloudflare, you can set "DNS only" during verification.
5. Return to Vercel and wait for DNS verification. Vercel will automatically issue and renew a free SSL/TLS certificate.

---

## Testing the Deployed API

Once deployed and the domain has propagated, test the endpoints:

### 1. Test Health Endpoint
```bash
curl -i https://api.clipandpost.online/api/health
```
**Expected Response**:
```http
HTTP/2 200
content-type: application/json; charset=utf-8

{
  "success": true,
  "message": "ClipAndPost API is running",
  "timestamp": "2026-11-27T10:15:30.123Z"
}
```

### 2. Test 404 Route
```bash
curl -i https://api.clipandpost.online/api/nonexistent
```
**Expected Response**:
```http
HTTP/2 404
content-type: application/json; charset=utf-8

{
  "success": false,
  "message": "Route not found: GET /api/nonexistent"
}
```

### 3. Test CORS Preflight
```bash
curl -i -X OPTIONS https://api.clipandpost.online/api/health \
  -H "Origin: https://clipandpost.online" \
  -H "Access-Control-Request-Method: GET"
```
**Expected Response**:
Includes `access-control-allow-origin: https://clipandpost.online` and `access-control-allow-credentials: true`.
