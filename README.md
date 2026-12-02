# khidma-api

Backend for the khidma home-services directory. Node (LTS), Express, TypeScript, PostgreSQL, Drizzle, Zod. Arabic only (currently).

## Setup

1. Copy `.env.example` to `.env` and fill in values.
2. `npm install`
3. `npm run db:generate` (only after schema changes), then `npm run db:migrate`
4. `npm run seed` (placeholder categories, governorates and cities, default settings, admin from `ADMIN_EMAIL` and `ADMIN_PASSWORD`)
5. `npm run dev`

## Scripts

`build`, `start`, `dev`, `typecheck`, `lint`, `db:generate`, `db:migrate`, `seed`.

## Notes

- Registration is single-step without OTP (email and birth date are optional; Egyptian phone numbers are normalized to `+201XXXXXXXXX`). With the four `GMAIL_*` variables set, password reset and email change OTPs are sent through the Gmail API; otherwise they are printed to the server console.
- Deleting an account hides it. A background job removes accounts hidden for 30 days (see `src/jobs`).
- Images (category, provider, logo) are stored as URLs. Upload goes straight to Cloudinary with a signature from `POST /api/uploads/sign` (needs the three `CLOUDINARY_*` variables).
- API reference: `docs/API.md`.
- Responses, validation messages, and OTP emails are currently in Arabic only.
