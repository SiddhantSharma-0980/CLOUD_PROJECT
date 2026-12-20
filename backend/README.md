# CampusDrive backend

The backend is a Node.js, TypeScript, and Express REST API. It stores file metadata in MongoDB Atlas and file contents in a private Supabase Storage bucket. It checks both connections at startup and exposes `GET /health`.

## Run locally

From this folder:

```bash
npm install
```

Copy `.env.example` to `.env` in the backend folder, then open `backend/.env` and add your local settings. In PowerShell, create the file with `Copy-Item .env.example .env`:

```dotenv
PORT=3000
FRONTEND_ORIGIN=http://localhost:5173
MONGODB_URI=
SUPABASE_URL=
SUPABASE_SERVICE_ROLE_KEY=
SUPABASE_STORAGE_BUCKET=
```

In MongoDB Atlas, open your cluster and choose **Connect > Drivers** to copy the connection string. Paste the full URI after `MONGODB_URI=` and replace the password placeholder with your MongoDB database user's password. Allow your current IP in **Network Access**. URL-encode reserved characters in the password and remove any sample angle brackets.

In Supabase, find the project URL and the service role key in your project's API settings, then add them to `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY`. The existing private bucket is `campusdrive-files`; the backend uses that name by default. Keep the service role key on the backend only; never put it in frontend variables or source code. The backend uses Supabase Storage only, not Supabase PostgreSQL.

Put real connection values only in `backend/.env` on your computer. The root `.gitignore` excludes `.env` files; do not paste credentials into source code, `.env.example`, chat, or commits. If a credential is ever committed or shared, rotate it immediately.

Start the API in development mode:

```bash
npm run dev
```

The API pings MongoDB, verifies that the configured Storage bucket exists and is private, then creates the required MongoDB indexes before it starts listening.

During local development, the API accepts browser requests from `http://localhost` on any port, including Vite's `5177`. In production, set `FRONTEND_ORIGIN` to the frontend's exact deployed origin; the local-origin allowance is disabled. Authentication uses HTTP-only session cookies and browser requests include credentials. The frontend's Vercel rewrite sends `/api/*` requests to Render through the Vercel origin, avoiding cross-site cookie restrictions.

## Authentication and tenant membership

- `POST /auth/signup` — create an account with an email and a password of at least 12 characters.
- `POST /auth/signin` — sign in and receive a server-managed HTTP-only session cookie.
- `POST /auth/signout` and `GET /auth/me` — end the session or load the signed-in user's tenant memberships.
- `POST /tenants` — create a tenant; its creator becomes the owner.
- `POST /tenants/invites` — an owner creates a one-time invite code, valid for 7 days.
- `GET /tenants/members` — an owner lists tenant members and invite status/expiry; invite codes are never returned by this endpoint.
- `POST /auth/join` — a signed-in user joins the invite's tenant as a member.

Passwords are hashed with Node.js `scrypt`. MongoDB stores only hashes of random session tokens and invite codes. Sessions expire after 7 days. The browser's `X-Tenant-Id` header only selects a tenant; every tenant-scoped request also requires the signed-in session and a matching MongoDB membership. Owners and members can upload, list, download, view history, and share files; only owners can delete tenant files or create invites. The old `campus-demo` identity is removed.

This is the initial email/password flow and does not include email verification, password reset, or sign-in rate limiting.

## File API

- `POST /files` — upload a file using multipart field `file`; if this tenant already has the same filename, the upload is saved as its next version.
- `POST /files/:fileId/versions` — upload a new version of a file owned by that tenant.
- `GET /files` — list the latest version of each file owned by that tenant.
- `GET /files/:fileId` — list a tenant's retained versions.
- `GET /files/:fileId/download?version=2` — download a version; omit `version` for the latest.
- `POST /files/:fileId/share` — create a link to the latest version that expires after 10 minutes.
- `GET /shares/:token` — download the shared version using its expiring bearer link; expired links return `410 Gone`.
- `DELETE /files/:fileId` — delete all versions; owner role required.

Only PDF, PNG, JPG/JPEG, and DOCX content is accepted. A file can be at most 15 MB, and each tenant is limited to 15 MB across stored versions. Uploading the same filename again adds a version to that tenant's file; uploading a fourth version removes the oldest from Supabase Storage and MongoDB, retaining the latest three. Uploads are held in memory and sent directly to Supabase Storage; the backend does not write uploaded content to disk.

Share links use a random 256-bit token. MongoDB stores only its SHA-256 hash, the tenant/file/version reference, the creation and expiry timestamps, and download-count metadata. The token grants anyone who has it access to that specific version until expiry. File contents remain in the private Supabase bucket; the public route streams the file through the API and does not create a public Storage URL.

### Test locally with Postman

1. Sign up with `POST http://localhost:3000/auth/signup` using JSON `{"email":"owner@example.test","password":"a-long-test-password"}`. Postman should retain the returned session cookie.
2. Create a tenant with `POST http://localhost:3000/tenants` and JSON `{"name":"Campus test"}`. Copy its `tenant.id`.
3. Add `X-Tenant-Id` with that ID to tenant-scoped requests. Upload with `POST /files` using **Body > form-data**, field `file`, and a PDF, PNG, JPG, or DOCX.
4. Upload the same filename again to create another version. Use `GET /files/{fileId}` and `/files/{fileId}/download?version=1` to inspect and download versions.
5. To invite another user, send `POST /tenants/invites` with the owner's cookie and `X-Tenant-Id`. Sign up a second account using a separate cookie jar, then send `POST /auth/join` with JSON `{"code":"<invite-code>"}`.
6. To verify isolation, sign in as an account that is not a member of the first tenant and request `GET /files` with the first tenant's ID. The API returns `403`; the tenant ID by itself grants no access.
7. Create a share using `POST /files/{fileId}/share`, then open `GET /shares/{token}` without a session cookie. It downloads the selected version until its 10-minute expiry.

To add a version without matching a filename, send another multipart upload to `POST /files/{fileId}/versions`.

## Deploy to Render

Create a Render Web Service from this repository and set its root directory to `backend`. Use `npm ci --include=dev && npm run build` as the build command so TypeScript and its type declarations are installed even when `NODE_ENV=production`; use `npm start` as the start command. Render provides `PORT`; set `FRONTEND_ORIGIN` to the frontend's exact HTTPS origin (scheme and hostname, no path or trailing slash). Set `NODE_ENV=production` so session cookies use `SameSite=None; Secure` and local CORS allowances are disabled. Set `SUPABASE_STORAGE_BUCKET=campusdrive-files`. Add `MONGODB_URI`, `SUPABASE_URL`, and `SUPABASE_SERVICE_ROLE_KEY` in the Render service's Environment settings; never commit or expose them.

The Supabase service role key must remain server-side.
