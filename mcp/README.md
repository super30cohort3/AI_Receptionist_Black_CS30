# NIVARA MCP server
Lets an AI app that supports MCP, such as Claude Desktop, act as Nixi for every clinic on NIVARA.
New clinics appear by themselves. It uses the existing
`/api/nixi` routes, so the website must be running.

| Tool | What it does |
|---|---|
| `list_clinics` | Every clinic, with its city and doctors' names |
| `list_doctors_and_services` | One clinic's doctors, services and today's date |
| `check_free_slots` | A doctor's free one-hour slots on a date |
| `request_booking` | Sends a PENDING request. The clinic accepts or rejects it on `/virtual` |

Moving and cancelling are not included: they need a one-time code, and no code sender is connected yet
(`otpSender` in `lib.nixi-api.ts`).

## Set up
1. In `mcp/`, run `npm install`.
2. In the project's `.env.local`, set `NIXI_API_KEY`. It must match the key of the website being used.
   Once the website is online, also set `NIVARA_URL` to its address (default `http://localhost:3000`).
   `NIXI_CLINIC_ID` and `NIXI_TIMEZONE` are no longer used.
3. Start the website with `npm run dev`, unless `NIVARA_URL` points to the online one.
4. In Claude Desktop, open Settings > Developer > Edit Config, add this with your own full path, then quit and reopen it:
```json
{ "mcpServers": { "nivara": { "command": "node", "args": ["C:\\full\\path\\to\\project\\mcp\\server.mjs"] } } }
```

`npm test` in `mcp/` checks the tools against a stand-in website.

The Nixi key stays in `.env.local`. It opens every clinic's booking routes, so never put it in a browser page.

Anyone using these tools can see the name, city and doctors of every clinic. They cannot see any clinic's bookings
or patients: each request goes only to the clinic it was made for.
