# CampusDrive frontend

The frontend is a React, TypeScript, and Vite app. It checks the backend at `/health`, supports email/password sign-up and sign-in, and provides tenant-scoped file management.

## Run locally

From this folder:

```bash
npm install
```

Copy `.env.example` to `.env` and set the backend URL:

```dotenv
VITE_API_BASE_URL=http://localhost:3000
```

Start the development server:

```bash
npm run dev
```

Vite prints the local URL (normally `http://localhost:5173`). To create and preview a production build, run `npm run build` and then `npm run preview`.

Create an account, then create a tenant or join one with an owner's invite code. Tenant creators are owners; invitees join as members. Owners and members can upload, list, download, view history, and share files. Owners can also delete files and create invite codes.

Upload a PDF, PNG, JPG, or DOCX file. Uploading the same filename again adds a version; **History** shows the latest three and lets you download older versions. **Share** creates a link for the latest version that anyone can open for 10 minutes.

The frontend sends the selected tenant ID in `X-Tenant-Id`, but the backend verifies the HTTP-only signed-in session and MongoDB membership for every tenant-scoped request. The tenant ID alone never grants access. For local testing, keep both frontend and backend on `localhost` so the session cookie is sent.

## Deploy to Vercel

Import the repository into Vercel and set the project root directory to `frontend`. Set `VITE_API_BASE_URL` to the deployed backend base URL, without a trailing slash. Vercel uses `npm run build` and the `dist` output directory.
