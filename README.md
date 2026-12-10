# AI SATHI Ultimate

A responsive all-in-one AI workspace starter with authentication, chat history, admin dashboard, PDF utilities, and browser-based image resizing.

## Included and working (after setup)
- Responsive white + blue interface.
- Email/password registration and login; password hashes stored with bcrypt.
- HttpOnly session cookie.
- AI chat through an OpenAI-compatible Chat Completions endpoint (Groq is the suggested starting provider).
- Optional image generation through an OpenAI-compatible image endpoint.
- Saved chat history per account.
- PDF merge (2–8 files) and single-page extraction using pdf-lib.
- Image resize/compression in the browser.
- Admin dashboard, usage totals, role changes, and user deletion.
- Basic rate limits, upload limits, Helmet security headers, server-side secrets.

## Requirements
- Node.js 20 or newer.
- A computer/server to run the project.
- AI provider API key for live AI responses. The website's UI and non-AI tools can run without one.
- Image provider credentials for AI image generation.

## Run locally
1. Extract the ZIP.
2. Copy `.env.example` to `.env`.
3. Set `JWT_SECRET` to a long random secret (32+ characters).
4. Set `ADMIN_EMAIL` and `ADMIN_PASSWORD` (at least 12 characters) before first run.
5. For AI chat, set `AI_API_KEY`. The default endpoint/model are Groq-compatible:
   - `AI_API_URL=https://api.groq.com/openai/v1/chat/completions`
   - `AI_MODEL=openai/gpt-oss-120b`
6. Optional: set `IMAGE_API_URL`, `IMAGE_API_KEY`, and `IMAGE_MODEL` for a provider that supports the OpenAI Images API response format.
7. Install and start:
   ```bash
   npm install
   npm start
   ```
8. Open `http://localhost:3000`.

## Important provider setup
- Groq's free tier and model availability/rate limits can change. Check the provider's current dashboard and terms before relying on it.
- Never put API keys in `public/app.js`, HTML, or a frontend environment variable. Keep them only in the server `.env`.
- AI SATHI does not include an API key. The site owner must create and manage their own provider account in accordance with the provider's age and account rules. If adult authorization is required, a parent/guardian should handle it.
- Public usage can consume the owner's quota or incur charges. Add billing alerts, rate limits, abuse monitoring, and a privacy policy before inviting public users.

## Admin account
The first admin is created at startup only if the email does not already exist and both `ADMIN_EMAIL` and `ADMIN_PASSWORD` are set. If you change the admin password later, update it through a dedicated password-change workflow or reset it securely in the database. Do not publish admin credentials.

## Deployment checklist
- Use HTTPS.
- Set `NODE_ENV=production`.
- Set a strong unique `JWT_SECRET`.
- Use persistent disk storage for `data/ai-sathi.sqlite`; ephemeral hosting may erase user accounts and chats.
- Configure backups, privacy policy, terms, contact/support information, and account deletion process.
- Configure provider spending limits and abuse prevention.
- Use a managed database and stronger operational monitoring for a large public launch.
- Review file-upload and security behavior before production use.

## Honest feature status
This is a runnable full-stack project, not a deployed public website. No provider API keys, hosting account, domain, database service, or live deployment are included. Image generation works only when a compatible image API is configured. It does not promise unlimited free AI usage.
