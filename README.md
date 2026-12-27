# NIVARA

NIVARA is an AI receptionist platform for clinics, built with Next.js, TypeScript, and Supabase.

## 1. Prerequisites

- Node.js and npm
- A Supabase project
- Git

## 2. Clone and install

```bash
git clone https://github.com/super30cohort3/ai-receptionist-indian-businesses.git
cd ai-receptionist-indian-businesses
npm install
```

## 3. Environment variables

Copy `.env.example` to `.env.local`:

```bash
cp .env.example .env.local
```

On Windows PowerShell, you can use:

```powershell
Copy-Item .env.example .env.local
```

Configure the following variables in `.env.local`:

| Variable | Purpose |
|---|---|
| `SUPABASE_URL` | Supabase project URL |
| `SUPABASE_SERVICE_ROLE_KEY` | Server-side Supabase service role key |
| `SUPABASE_ANON_KEY` | Supabase anonymous/public key |
| `OTP_HMAC_SECRET` | Secret used for OTP-related HMAC operations |
| `NIXI_API_KEY` | API key for the Nixi integration, when configured |

Keep `.env.local` and all secret keys private. Never commit real credentials to GitHub.

## 4. Database setup

All database migrations are maintained in:

```text
supabase/migrations/
```

For a new Supabase project:

1. Create a Supabase project.
2. Install and authenticate the Supabase CLI.
3. Link the repository to the intended Supabase project:

```bash
supabase link --project-ref <PROJECT_REF>
```

4. Check the migration status:

```bash
supabase migration list --linked
```

5. Review the pending migrations, then apply them:

```bash
supabase db push --linked
```

Run migrations against the intended project only. Verify the project reference before applying changes, especially when working with production.

Do not use the old `supabase/schema.sql` setup instruction; the timestamped migration files are the source of truth for the database structure.

## 5. Run locally

Start the development server:

```bash
npm run dev
```

Open [http://localhost:3000](http://localhost:3000).

To create a production build:

```bash
npm run build
```

To start the production build:

```bash
npm start
```

## 6. Deployment on Vercel

1. Import the GitHub repository into Vercel.
2. Configure the required environment variables in Vercel Project Settings -> Environment Variables.
3. Add `OTP_HMAC_SECRET` to the Vercel environment variables. The registration and OTP-related APIs require this secret.
4. Add the other required Supabase and integration variables.
5. Before deploying against a live database, link the Supabase CLI to the correct production project, review migration status, and apply the pending migrations using the database setup instructions above.
6. Deploy the application through Vercel.

Never expose the Supabase service role key or OTP HMAC secret in client-side code or public repositories.

## 7. Nixi assets

Nixi's images are stored in `public/`. Replace them with high-resolution originals while keeping the same file names.
## Clinic Staff Invitations and Role Management

All endpoints require a signed-in NIVARA user and a Bearer access token.

### Create a staff invitation

`POST /api/clinic-invitations`

Request body:
```json
{
  "clinicId": "CLINIC_UUID",
  "email": "staff@example.com",
  "role": "doctor"
}
```

Returns a single-use invitation code that is valid for 24 hours. Share this code manually with the invited staff member. The invited person must already have a confirmed NIVARA account and sign in using the invited email address.

Supported roles: `admin`, `doctor`, `receptionist`.

Only clinic owners can invite admins. Owners and admins can invite doctors and receptionists.

### List clinic invitations

`GET /api/clinic-invitations?clinicId=CLINIC_UUID`

Lists invitation details for authorized clinic owners and admins. Invitation codes and token hashes are not returned.

### Revoke an invitation

`DELETE /api/clinic-invitations`

Request body:
```json
{
  "invitationId": "INVITATION_UUID"
}
```

Revokes a pending invitation.

### Accept an invitation

`POST /api/clinic-invitations/accept`

Request body:
```json
{
  "code": "INVITATION_CODE"
}
```

The signed-in account's email must match the invitation email. Successful acceptance creates the clinic membership. Codes cannot be reused.

### Change a clinic member's role

`PATCH /api/clinic-members/role`

Request body:
```json
{
  "clinicId": "CLINIC_UUID",
  "userId": "USER_UUID",
  "role": "receptionist"
}
```

Only clinic owners and authorized admins can change staff roles. Admins cannot appoint or manage other admins. Clinic owner membership cannot be changed through this endpoint.

### Security notes

- Invitation codes are generated securely; only their SHA-256 hashes are stored.
- Invitations are clinic-specific, single-use, and expire after 24 hours.
- Database functions enforce authorization and membership rules.
- Direct client writes to invitation records are not permitted.