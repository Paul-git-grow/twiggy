# Deploying Twiggy

Three pieces: MongoDB Atlas (data), Render (API + MCP at `/mcp`), Vercel (Genie web app).
The MCP server and `/api/eval/token` do **not** need an LLM key. Only the Genie chat does.

## 0. Before you start
- Atlas: Network Access allows `0.0.0.0/0` (Render IPs change). The database is seeded (`cd backend && npm run seed`, once).
- Push the repo to GitHub (public, after the brief unlocks). `.env` must not be in it (`.gitignore` already excludes it).

## 1. API + MCP on Render
1. Render > New > **Blueprint** > pick the repo (it reads `render.yaml`). Or New > Web Service with: Root Directory `backend`, Build `npm ci`, Start `npm start`, Health Check `/health`, Region Singapore.
2. Set environment variables:
   | Key | Value |
   |---|---|
   | `MONGODB_URI` | your Atlas connection string (database name `twiggy`) |
   | `JWT_SECRET` | any long random string (Blueprint generates one) |
   | `GROQ_API_KEY` | Groq key. Or use `LLM_BASE_URL` + `LLM_API_KEY` + `LLM_MODEL` for another provider |
3. Deploy. Your URL looks like `https://twiggy-api.onrender.com`.
4. Check:
   ```bash
   curl https://<url>/health
   curl -X POST https://<url>/api/eval/token -H 'content-type: application/json' \
     -d '{"diet":"veg","allergens":["peanut"],"city":"Bengaluru","budget":500}'
   ```
   MCP endpoint: `https://<url>/mcp` (Streamable HTTP, `Authorization: Bearer <token>`).
   Test it with `npx @modelcontextprotocol/inspector` (Streamable HTTP, custom header `Authorization: Bearer <token>`).

### Free-plan cold starts (important)
Render free services sleep after 15 minutes idle and take about 50 seconds to wake. A grader's first request could time out.
Fix: create a free monitor at uptimerobot.com that calls `https://<url>/health` every 5 minutes, or use a paid instance during grading.

## 2. Genie web app on Vercel
1. Vercel > Add New > Project > pick the repo. **Root Directory: `genie`**. Framework: Vite (auto).
2. Environment variable `VITE_API_URL` = `https://<render-url>` (no trailing slash).
3. Deploy. Open the URL, sign up, order something.
(Netlify works too: base directory `genie`, build `npm run build`, publish `dist`; `public/_redirects` handles routing.)

## 3. Run the evals against the deployment
```bash
cd evals
node run.mjs --base https://<render-url> --limit 25 --readme
```
`--readme` writes the results table into README.md. Free LLM tiers are rate limited: use `--resume` on the next day or switch provider.

## 4. Housekeeping
- Remove old eval users: `cd backend && npm run cleanup:eval -- 7` (add `--dry` to only count).
- Never commit `.env`. Rotate any key that was ever pasted into a chat or a screenshot.
