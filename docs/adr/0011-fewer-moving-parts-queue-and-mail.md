# ADR-0011: Job queue in PostgreSQL and own account mails

- Status: accepted
- Date: 2026-12-22

## Context

Two Vendure add-ons brought dependencies with known vulnerabilities that this tree could not
fix:

- The Redis job queue (`@vendure/job-queue-plugin`, BullMQ 5) pins `cron-parser` 4.9; the fix
  (cron-parser 5) drops the API BullMQ 5 calls, and BullMQ 6 is outside Vendure 3.9's range.
  Only Docker Compose used Redis; Kubernetes and the cloud setups already ran the queue in
  PostgreSQL.
- The e-mail plugin (`@vendure/email-plugin`) renders MJML. MJML 5 parses through
  htmlparser2/cheerio and pulls `domutils` 2/3; the fix (domutils 4.1) breaks MJML, and MJML 6
  is an alpha. The plugin sent only the five account mails (verification, password reset,
  address change, back office reset and invite), from Vendure's English sample templates.

Accepted exceptions with an expiry date would only have postponed both.

## Decision

- **Job queue in PostgreSQL everywhere** (`DefaultJobQueuePlugin`): jobs and their buffer live
  in the commerce database, survive restarts and can be shared by several workers. An idle
  queue waits for a Postgres `NOTIFY` (`useNotify`) instead of polling; failed jobs retry with
  growing pauses (2 s doubling up to 10 min). Redis is gone from every setup.
- **Own account mail plugin** (`zero7-account-mail`): listens to the five Vendure account
  events with blocking handlers, so the job is stored in the same transaction as the token.
  The job holds only kind, address, language and the token, in the field Vendure redacts in
  the Admin API job list; the worker renders plain HTML and text in the request's language
  (de, fr, it, en; shop links with the language prefix) and sends it with nodemailer, 8
  retries. The tokens stay in the commerce service (ADR-0008); a recipient the mail server
  refuses for good (5xx at RCPT TO) is not retried, and logs carry no address.

## Consequences

- No vulnerability exceptions left (`ci/trivyignore-images.yml` is empty, no `audit.ignore`).
- One component less to run and secure (no Redis container, password or volume).
- Throughput: the database queue suits this shop's volume (search index, imports, a few mails
  per hour). Should it ever not, Vendure's queue strategy is replaceable without touching the
  jobs.
- `useNotify` needs a direct PostgreSQL connection; behind a pooler in transaction mode
  (PgBouncer) a `listenerConnection` would have to be configured.
- Upgrade: jobs still waiting in Redis (Compose) or in the old `send-email` queue are not
  taken over. Stop the shop and back office, let the worker finish its queue, then deploy.
- A worker that is killed in the middle of a job leaves it `RUNNING`; the worker gets 60 s to
  stop (Compose `stop_grace_period`, Kubernetes `terminationGracePeriodSeconds`).
- Account mails in development go to Mailpit (`SMTP_HOST=localhost`, port 1025) instead of
  Vendure's mailbox page.
