# Sales app (/app)

Consultants see their own Vorwerk sales; the team leader and the branch manager see all of them.
Data comes from the emails Vorwerk sends to the shared Gmail inbox.

```text
Gmail inbox ──(Apps Script, every 5 min)──> Supabase Edge Function "ingest-email" ──> Postgres
                     │                                  (parses the email)              │
                     └─ moves the conversation to the "scanned" label                   │
                                                                                         ▼
                          gatesteusorcuthermomix.ro/app  <── supabase-js + row-level security
```

| Part                                                    | Where                                                                 |
| ------------------------------------------------------- | --------------------------------------------------------------------- |
| Email parser (all the rules for reading Vorwerk emails) | `supabase/functions/_shared/parse-vorwerk-email.ts`                   |
| Parser tests (`npm test`)                               | `tests/parse-vorwerk-email.test.ts`                                   |
| Ingest function                                         | `supabase/functions/ingest-email/index.ts`                            |
| Database schema and access rules                        | `supabase/migrations/`                                                |
| Gmail script                                            | `apps-script/`                                                        |
| Pages                                                   | `src/pages/app/` (login with emailed code, sales list, order details) |

## What is processed

| Email                                                                           | Result                                                        | Moved to "scanned"     |
| ------------------------------------------------------------------------------- | ------------------------------------------------------------- | ---------------------- |
| "Clientul tău a plasat comanda …" / "Your client placed order …"                | order, items with prices, status _Comandată_                  | yes                    |
| "Comanda … a fost expediată"                                                    | status _Expediată_, delivery address                          | yes                    |
| "… a fost livrată" / "delivered" (not sent by Vorwerk yet)                      | status _Livrată_                                              | yes                    |
| "Un invitat are deja un consultant asociat …"                                   | notice for that consultant                                    | yes                    |
| Customer care (`@customercare.vorwerk.com`, `customercare.romania@vorwerk.com`) | ticket, linked to any order number it mentions; managers only | yes                    |
| Staging / test emails, anything else                                            | nothing stored                                                | no, stays in the inbox |

Every processed email is kept in `raw_emails`, so the parser can be improved and the data rebuilt later.

## Who sees what

- **Team leader / branch manager**: a row in `staff_roles` with their login email. They see every order, notice and ticket.
- **Consultant**: Vorwerk writes the consultant's name after "Bună ziua". The `consultants` table maps that name to a login email.
  The ingest function fills in a guess when exactly one recipient remains after removing `EXCLUDED_RECIPIENTS`,
  but a consultant only sees data once a manager sets `email_confirmed = true` on their row.
  This avoids showing a customer's details to the wrong person if a guess is wrong.

## Consultant logins from Google contacts

`apps-script/team-sync/` is a second, small Apps Script project in Alina's personal Google account, where the **Echipa** contact label lives.
Its `syncTeamContacts` reads the contacts with that label
and sends their names and emails to the function. Each contact is matched to a consultant by name
(ignoring word order, case and diacritics, so "Ioniță Florentina" matches "FLORENTINA IONITA"), or by an email that was guessed earlier.
The matched consultant gets that email as their login, confirmed. A contact that matches no consultant yet is added, so their future sales map automatically.
The run log lists who matched, who was added and which consultants still have no access.
After its own `installTrigger` it runs every morning at 7. It needs the same `INGEST_URL` and `INGEST_SECRET` script properties as the Gmail script.

## After a parser fix

Redeploy the function, then run `reprocessStoredEmails` in the Gmail script. It re-reads every email stored in `raw_emails`, oldest first, and updates orders, items, tickets and notices.

The dashboard editor needs one file: `node scripts/buildSingleFileFunction.js > ingest-email-single-file.ts`, then paste it into Edge Functions > ingest-email > Code and deploy.

## One-time setup

1. **Supabase project** (free plan is enough to start), region EU (Frankfurt).
   - Run the migration: Supabase dashboard > SQL editor > paste `supabase/migrations/20261207000000_sales.sql`, or `supabase db push` with the CLI.
   - Add the managers:
     ```sql
     insert into staff_roles (email, role, full_name) values
       ('<alina login email>', 'team_leader', 'Alina Preda'),
       ('<cristina login email>', 'branch_manager', 'Cristina Constantinescu');
     ```
2. **Login by code** (Authentication settings):
   - Email templates > _Magic Link_: replace the link with the code, e.g. `Codul tău de autentificare este {{ .Token }}`.
   - SMTP: set up a custom SMTP sender (for example Resend). Supabase's built-in sender only delivers to the project's own team members and is heavily rate limited.
   - Sessions: by default people stay signed in on a device until they sign out. A maximum session length can be set under Authentication > Sessions (paid plans).
   - URL configuration: site URL `https://gatesteusorcuthermomix.ro`.
3. **Ingest function**
   ```sh
   supabase secrets set INGEST_SECRET=<long random string> EXCLUDED_RECIPIENTS=gatesteusorcuthermomix@gmail.com,<cristina email>
   supabase functions deploy ingest-email --no-verify-jwt
   ```
   (`--no-verify-jwt` because the Apps Script authenticates with `INGEST_SECRET` instead of a Supabase login.)
4. **Website** (Vercel project for this repo): add the environment variables `PUBLIC_SUPABASE_URL` and `PUBLIC_SUPABASE_ANON_KEY` (Supabase > Project Settings > API) and redeploy. See `.env.example`.
5. **Gmail script**, signed in as gatesteusorcuthermomix@gmail.com:
   - script.google.com > New project, paste `apps-script/Code.gs`, and in Project Settings enable _Show appsscript.json_ and paste `apps-script/appsscript.json`.
   - Project Settings > Script properties: `INGEST_URL` = `https://<project-ref>.supabase.co/functions/v1/ingest-email`, `INGEST_SECRET` = same value as above.
   - Run `processInbox` once by hand (approve the permissions) and check the result in the app.
   - Run `installTrigger` once to start the 5-minute schedule.

## Changing how emails are read

Add a test with the new email layout to `tests/parse-vorwerk-email.test.ts` (made-up names only, never real customer data), change the parser until `npm test` passes, then redeploy the function.
