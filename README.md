# generatorsPosAPI

Express + MySQL backend scaffold (JavaScript) ready for consumption by a React TypeScript frontend.

Getting started

1. Install dependencies

```bash
npm install
```

2. Create `.env` from the example and update values

```bash
cp .env.example .env
# then edit .env to set DB credentials
```

3. Create the `users` table in MySQL (example)

```sql
CREATE DATABASE IF NOT EXISTS generators_pos;
USE generators_pos;

CREATE TABLE IF NOT EXISTS users (
  id INT AUTO_INCREMENT PRIMARY KEY,
  name VARCHAR(255) NOT NULL,
  email VARCHAR(255) NOT NULL UNIQUE,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);
```

4. Run the server

```bash
npm run dev
# or
npm start
```

API

- GET `/api/users` - list users
- GET `/api/users/:id` - single user
- POST `/api/users` - create user { name, email }

Files

- [src/index.js](src/index.js) - entry
- [src/config/db.js](src/config/db.js) - mysql pool
- [src/routes](src/routes) - routers
- [src/controllers](src/controllers) - controllers
- [src/services](src/services) - database services

## SMS setup

Deploy the frontend and API together: employee receipt and removal now use
payment IDs and payment versions rather than client IDs and a count.

Apply `scripts/sms-tables.sql` to each target database before enabling SMS.
Use the deployment secret manager for all SMS configuration; do not commit provider
details, message templates, or credentials. Set `SMS_TEMPLATE_NORMAL` and
`SMS_TEMPLATE_REMINDER` from the legacy messages. Supported placeholders are
`{name}`, `{schedule}`, and `{amount}`. The normal template requires all three;
the reminder requires `{name}`.

`APP_ENV=production` selects the real provider; every other value uses the mock.
Production also requires `SMS_REAL_ENABLED=true` and the secret variables
`SMS_PROVIDER_URL`, `SMS_PROVIDER_USER`, `SMS_PROVIDER_PASSWORD`, and
`SMS_PROVIDER_SENDER`. The endpoint must use HTTPS. Verify the provider's secure
endpoint and response format with the provider before enabling real sends.
The deployment workflows set the environment explicitly.

Select clients from the preview before sending; custom messages target active
clients with supported mobile numbers independently of a schedule. Payment
messages require one eligible payment per client and schedule; duplicates must
be resolved before sending. The server processes the selected clients in one
HTTP request while the screen polls for progress. Cloud Run request timeouts or
instance shutdowns can interrupt sending; this is not a durable background job.
Do not automatically retry an interrupted request. A `processing` batch after an
interruption, a `dispatching` item, or an `unknown` result requires investigation
before any resend; provider acceptance is not proof of delivery. Custom text is
held in memory during the request, not stored in the SMS tables. The tables store
masked destinations, not provider credentials or message contents. Never copy
legacy URL-based SMS logs containing credentials into the new history.

A response without the legacy case-sensitive `Response` substring is counted as
failed and the batch continues. A successful HTTP response containing it marks
the application's success criterion, not confirmed delivery; a non-success HTTP response containing it, an unreadable
response, or a network error remains unknown and stops the batch. Simulated
messages are counted separately from real sends.
