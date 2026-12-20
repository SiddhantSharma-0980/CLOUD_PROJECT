# CampusDrive

CampusDrive is a student-focused campus file vault with a React frontend and an Express API. MongoDB Atlas stores users, tenants, memberships, sessions, and file metadata; private Supabase Storage holds file contents.

## Project structure

```text
CampusDrive/
├── frontend/   React + TypeScript + Vite app for Vercel
└── backend/    Node.js + TypeScript + Express API for Render
```

The apps have separate `package.json` files and can be installed, run, and deployed independently.

## Run both apps locally

Use two terminals. In the first terminal:

```bash
cd backend
cp .env.example .env
# Add MongoDB Atlas and Supabase Storage settings to backend/.env before starting the API.
npm install
npm run dev
```

In the second terminal:

```bash
cd frontend
npm install
npm run dev
```

The frontend normally runs at `http://localhost:5173` and checks `http://localhost:3000/health`. Create an account in the app, then create a tenant or join one using an invite code. See [frontend/README.md](frontend/README.md) and [backend/README.md](backend/README.md) for local testing and deployment instructions.

## Environment variables

Copy each app's `.env.example` to `.env` when you need to customize local settings. The frontend uses `VITE_API_BASE_URL`; the backend uses `PORT`, `FRONTEND_ORIGIN`, `MONGODB_URI`, `SUPABASE_URL`, and `SUPABASE_SERVICE_ROLE_KEY` (with optional `SUPABASE_STORAGE_BUCKET`). Authentication uses random server-side sessions and requires no additional secret variable. Put backend secrets only in `backend/.env`, which is ignored by Git. Never commit `.env` files or real credentials.

## Deployment

- **Vercel:** deploy the `frontend` folder and set `VITE_API_BASE_URL=/api`. The included `frontend/vercel.json` proxies `/api/*` requests to Render so session cookies remain first-party.
- **Render:** deploy the `backend` folder and set `FRONTEND_ORIGIN` to the frontend's exact origin plus `MONGODB_URI`, `SUPABASE_URL`, and `SUPABASE_SERVICE_ROLE_KEY` in the service's Environment settings. Set `SUPABASE_STORAGE_BUCKET=campusdrive-files`; Render supplies `PORT`.

The `X-Tenant-Id` request header only selects the active tenant. The API requires a signed-in session and verifies the user's membership and role before every tenant-scoped file action.
