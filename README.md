# Thinkova website

Next.js (App Router) · TypeScript (strict) · Tailwind CSS 3 · React Hook Form + Zod · Lucide.
An eight-week AI course platform for Grades 5–8.

## Prerequisites

Node.js 22 and npm.

## Run

```bash
npm ci
cd backend
npm run dev
```

In a second terminal, from the repository root, run `cd frontend` and `npm run dev`.
Open `http://localhost:3107`. The backend listens on `http://127.0.0.1:4000`.
See the [backend integration playbook](docs/LOCAL_BACKEND_INTEGRATION.md) for configuration, existing data, and the tutor-to-student pilot.

### Local admin and tutor test accounts

Configure both MongoDB connection strings in `backend/.env` and start the backend with
`npm run dev`. The development server automatically provisions `gunvanth-admin@gmail.com`
and `gunvanth-tutor@gmail.com` using the team's shared test credentials, and links the tutor
to an approved profile. Developers can log in at `/login-admin` and `/login-tutor` as soon as
the server is ready. This works with separate local MongoDB databases and shared development databases.

Set `THINKOVA_ENABLE_TEST_ADMIN=false` or `THINKOVA_ENABLE_TEST_TUTOR=false` to disable a test
login in development. Both identities and sessions are disabled in production. Normal tutor
registration uses an administrator invitation through `/signup-tutor`.

## Build

```bash
npm run build
```
