# Incident response

What to do when something goes wrong with the platform: an outage, a security incident or a personal data breach. Operations detail (alerts, logs, backups, restores) is in [OPERATIONS.md](OPERATIONS.md).

> **Legal specifics are marked "confirm with counsel".** The periods and duties below are the operator's best reading of the CERT-In Directions (2022), the Digital Personal Data Protection Act 2023 and the DPDP Rules 2025. Have a lawyer confirm them, and the contacts and forms, before the first school signs, and record the confirmation date here.

## Contents

- [Definitions](#definitions)
- [Roles and on-call](#roles-and-on-call)
- [Severity levels](#severity-levels)
- [Detection sources](#detection-sources)
- [The response, step by step](#the-response-step-by-step)
- [Containment for this platform](#containment-for-this-platform)
- [Evidence preservation](#evidence-preservation)
- [Notification duties and clocks](#notification-duties-and-clocks)
- [Communication templates](#communication-templates)
- [Breach register](#breach-register)
- [Post-incident review](#post-incident-review)
- [Exercises](#exercises)
- [Contacts](#contacts)

## Definitions

- **Incident:** anything that stops schools from working (outage, data unavailable, payments failing) or threatens the confidentiality, integrity or availability of their data.
- **Security incident:** an incident caused, or possibly caused, by someone acting without authority: a compromised account or credential, an exploited vulnerability, malware, a leaked secret, a denial of service, unauthorised access to a database, bucket, backup or log store.
- **Personal data breach** (DPDP Act s. 2(u)): any unauthorised processing of personal data, or accidental disclosure, acquisition, sharing, use, alteration, destruction or loss of access to it, that compromises its confidentiality, integrity or availability. A lost backup drive, an email sent to the wrong parents, a school seeing another school's records, and a ransomware outage all count.
- **Who is who under the DPDP Act:** each **school** is the Data Fiduciary for its students', parents' and staff's data; the **platform operator** is its Data Processor. The duty to notify the Data Protection Board and the affected people is the school's; the operator's duty (by contract) is to tell the school fast enough, with what it needs (confirm with counsel; put the clause in the data processing agreement).

## Roles and on-call

| Role | Does | Default holder |
|---|---|---|
| Incident lead | Declares the incident and its severity, decides, keeps the clock, hands over explicitly | Whoever is on call |
| Technical lead | Investigates, contains, fixes, restores | On-call engineer (the incident lead if alone) |
| Communications lead | Status page, schools, CERT-In report, drafts for the schools' own notices | Founder / account owner |
| Scribe | Timeline in the incident document: every finding and decision with its time (IST) | Anyone not fixing |
| Grievance / data protection contact | Questions from schools and families, the breach register | Named in the privacy policy |

**On-call:** a weekly rota of at least two people (primary and secondary) as soon as there are two; until then the founder is primary and a named second person (or a contracted engineer) is the escalation. `page` alerts (Prometheus severity `page`, uptime checks, backup dead man's switch) go to the primary's phone; unacknowledged after 15 minutes, to the secondary; after 30 minutes, to the founder. Acknowledge within 15 minutes, 24 × 7, for SEV1/SEV2. The on-call person has access to: the hosting console, the log store, the secret manager, the status page, this document and the school contact list. Hand-over is written.

## Severity levels

| Level | Meaning | Examples | Response |
|---|---|---|---|
| **SEV1** | Many or all schools cannot work, or a confirmed breach of personal data | API down; every sign-in fails; data of one school visible to another; database or backup exposed; ransomware | Page now, all hands, status page within 30 min, updates hourly; CERT-In clock starts (6 h); tell affected schools within the contractual window |
| **SEV2** | One school cannot work, a core function is down for many, or a suspected breach | One school's database unreachable or behind its migrations; fee payments failing; emails/SMS not sent; a leaked credential not yet shown to be used | Page, acknowledge in 15 min, status page within 30 min if schools notice; treat a suspected breach as SEV1 until ruled out |
| **SEV3** | Degraded, with a workaround | Slow pages; a report fails; one job keeps failing | Working hours, ticket, fix within 2 working days |
| **SEV4** | Cosmetic, or a risk with no current impact | A dependency advisory with no exploit path; a stale alert | Backlog |

Raise the level when in doubt; lower it later and say why in the timeline.

## Detection sources

- Prometheus alerts (`ops/prometheus/alerts.yml`): API down, 5xx rate, latency, failing jobs, pool saturation, event loop, `SchoolTenantSchemaBehind`, `SchoolBackupStale`.
- External uptime checks and the synthetic sign-in (OPERATIONS.md › Uptime checks).
- Logs: `Unhandled error`, `Report snapshot seal mismatch` (a published report card changed outside the application), `Login directory not updated`, `School database schema is behind the code`; access-log patterns: many 401/429 on `/auth/login` from one address or for many accounts, unusual export volumes by one user, an admin from a new country or network, list endpoints paged far beyond normal.
- Error tracking (`SENTRY_DSN`, when set).
- Reports from schools (helpdesk, support email, phone), parents, and security researchers (private vulnerability reports on GitHub, as [SECURITY.md](../SECURITY.md) asks; for the live service, also publish a `security.txt` with the contact).
- Provider notices (database, hosting, email/SMS gateway, Razorpay), CERT-In advisories, GitHub Dependabot and secret-scanning alerts.

## The response, step by step

1. **Triage (first 15 minutes).** Acknowledge. What is affected, since when, how many schools? Is personal data involved or possibly involved? Set the severity, open the incident document (start the timeline, note the time the incident was **noticed**: the CERT-In and contractual clocks run from it), and name the incident lead.
2. **Communicate early.** SEV1/SEV2: status page "Investigating" within 30 minutes. A possible breach: tell the communications lead now; the CERT-In report is due **within 6 hours of noticing** (confirm with counsel which incident types it covers; data breaches and leaks are among them).
3. **Contain** before fixing: stop the bleeding without destroying evidence ([below](#containment-for-this-platform)). Snapshot first when a step changes data or state.
4. **Preserve evidence** ([below](#evidence-preservation)) in parallel with containment.
5. **Eradicate and recover.** Fix the cause (patch, rotate, remove access), restore data if needed (OPERATIONS.md › Restore, one school or all), run `npm run db:migrate -- --status` and `scripts/smoke-test.js`, watch the metrics.
6. **Notify** as required ([below](#notification-duties-and-clocks)) and keep the schools updated until resolved.
7. **Close** when service is normal and notifications are done; status page "Resolved"; schedule the post-incident review within 5 working days.

## Containment for this platform

| Situation | Action |
|---|---|
| Take everything offline | Stop `api` and `worker` (or scale to 0); the proxy returns 502 and the status page explains. Keep databases running for evidence |
| One school | Set its registry row to `SUSPENDED` (`UPDATE platform_tenants SET status = 'SUSPENDED' WHERE code = '…'` on the platform database); its users get "suspended" within 60 s (registry cache) |
| A user account compromised | The school admin deactivates it, or set a new password (ends every session of that user); check the access log for what it read (`node scripts/access-report.js logs --tenant <tenantId>`, `jq 'select(.userId == "…")'`) |
| Sessions of a whole school | `UPDATE auth_sessions SET revoked_at = now() WHERE revoked_at IS NULL` in that school's database: refresh tokens stop working; access tokens expire within `ACCESS_TOKEN_TTL_SECONDS` (15 min) |
| Signing key (`JWT_SECRET`) leaked | Rotate it in the secret manager and restart API and worker: every access token is rejected at once (refresh tokens keep working; revoke sessions as above if they are also at risk) |
| Database credentials leaked | Rotate the runtime role's password (`DATABASE_APP_PASSWORD=… node scripts/db-roles.js --create`), update `DATABASE_URL`, restart; rotate the owner's password at the provider; check `pg_stat_activity` and the provider's connection logs |
| `DATA_ENCRYPTION_KEY` leaked | Treat as a breach of the encrypted fields (bank details, IDs, schools' gateway keys) and the login directory. Rotation without data loss is not built yet (see the key-rotation backlog item): until it is, have every school rotate its Razorpay keys, and plan re-encryption |
| Razorpay keys of a school leaked | The school rotates them in the Razorpay dashboard and enters the new ones in payment settings; check its settlements |
| Abuse from addresses | Block at the proxy or the cloud firewall; lower rate limits (`RATE_LIMIT_MAX`, `AUTH_RATE_LIMIT_MAX`) temporarily |
| Backup or bucket exposed | Make it private, rotate any credential in it, list who downloaded it (bucket access logs); treat as a breach |
| A bad release | Roll back to the previous image digest (RELEASE.md › Rollback) |

## Evidence preservation

- **Do not destroy what you will need:** do not delete accounts, rows, containers or hosts involved; stop them or isolate them. Disable automatic pruning that could delete evidence (`BACKUP_KEEP_DAYS`, log retention) for the duration.
- **Snapshot** the affected databases (`sh scripts/backup.sh` into a separate `BACKUP_DIR`, or a provider snapshot) and keep it apart from normal backups; copy uploaded files if they are involved.
- **Export logs** for the window (start well before the first sign): application log, access log, proxy error log, database and provider logs, Razorpay events. Keep them in a restricted location in India.
- **Record integrity:** a SHA-256 of every exported file (`shasum -a 256 *`) written into the incident document; note who exported what and when (chain of custody).
- **Clocks:** note the timezone of every source (the application logs UTC; the timeline in IST).
- **Keep** evidence for at least 180 days, or longer if counsel or an authority says so.

## Notification duties and clocks

| To | When | What | Who |
|---|---|---|---|
| **CERT-In** (incident@cert-in.org.in, form on cert-in.org.in) | **Within 6 hours of noticing** a reportable cyber incident (the Directions list types including data breaches, data leaks, unauthorised access, compromise of systems, attacks on servers and databases) | The incident form; details can follow later. Logs must be producible on request (180 days, in India) | Operator (its designated Point of Contact). Confirm with counsel |
| **Each affected school** (its admin and the contact in the contract) | As soon as a breach of its data is known or likely; contractually within 24 hours (put it in the DPA). Then updates until resolved | Template A below, with everything known about the Rule 7 items so the school can notify | Operator |
| **Data Protection Board of India** | "Without delay" on becoming aware, and a detailed report within **72 hours** (DPDP Rules 2025, Rule 7; most duties apply from about May 2027) | Nature, extent, timing and location; likely impact; measures taken; findings on the cause; who did it if known; steps to prevent recurrence; report on notifying people | The **school** (Data Fiduciary); the operator prepares the facts. Confirm with counsel |
| **Each affected person** (parents, students, staff) | "Without delay" | Template B: plain language, the Rule 7 items, what they should do, a contact | The **school**; the operator can send it through the platform's notifications if the school asks |
| Razorpay | When payment data or keys are involved | Their incident contact | Operator / school |
| Police / cyber crime portal (cybercrime.gov.in) | Crime (extortion, fraud, theft) | Complaint | Operator, on counsel's advice |

Scoping a breach (whose data): the access log records every request with `tenantId`, `userId`, route and time (180 days); the audit trail records changes. There is no per-record read audit yet, so state the scope as "records reachable through these routes in this window" where that is the best available.

## Communication templates

Fill the brackets; keep facts and guesses apart; never name individuals publicly.

**Status page (initial).** "We are investigating [problem: e.g. sign-in failures] affecting [all schools / some schools] since [time IST]. Next update by [time]."

**Template A: to a school (possible or confirmed breach).**
> Subject: [Confidential] Security incident affecting [School] data
>
> Dear [name], on [date, time IST] we became aware of [what happened, in one sentence]. Our investigation so far shows: **what data** [categories: e.g. names and class of students, parents' phone numbers, fee records]; **whose** [number / groups of people, or "being determined"]; **when** [window]; **where** [which system]; **likely consequences** [e.g. risk of phishing calls]; **what we have done** [containment]; **what we recommend** [e.g. tell parents to ignore calls asking for OTPs]. As the data fiduciary you may have to inform the Data Protection Board and the affected people; we attach a draft notice and will give you everything you need for the Board's report within 72 hours. Contact: [name, phone, email], available [hours]. Next update: [time].

**Template B: to affected people (for the school to send).**
> [School] informs you that on [date] [what happened, plainly]. The information involved was [categories]. This may lead to [likely consequences]. We have [measures taken]. You can protect yourself by [specific steps: e.g. changing your password, not sharing OTPs]. For questions contact [name, phone, email].

**Template C: resolved.** "The incident of [date] is resolved: [one sentence cause], [what was affected], [what changed so it does not happen again]. A summary is available on request."

**CERT-In report checklist:** organisation and Point of Contact; time of occurrence and of noticing; type; systems affected (hosting provider, region, components); symptoms and indicators (IPs, accounts, files); actions taken; whether data was affected; contact for follow-up.

## Breach register

Every personal data breach, including ones judged not reportable, is recorded (a restricted spreadsheet or a ticket project): id; date noticed; date occurred; schools; data categories; number of people (estimate); cause; severity; containment; notifications made (to whom, when); decision and reasons where something was not notified; lessons; link to the review. Kept at least as long as the logs (counsel may require longer).

## Post-incident review

Blameless, within 5 working days of closing a SEV1/SEV2 (SEV3 when useful), written in the incident document:
1. Summary (two sentences) and impact (schools, people, duration, data).
2. Timeline (IST): first signal, noticed, declared, contained, resolved, each notification.
3. Root cause and contributing factors ("why" until a systemic cause).
4. What went well; what was hard; where we were lucky.
5. Detection: how long until we noticed, and how to notice sooner (alert, check, log).
6. Actions: each with an owner and a due date, tracked in the backlog; this document, OPERATIONS.md and the alert rules updated.
7. Sent to the affected schools in short form (Template C).

## Exercises

- **Tabletop, twice a year:** walk a scenario through this document (a leaked `JWT_SECRET`; a school sees another school's data; ransomware on the database host); check contacts, access and the 6-hour clock.
- **Game day, quarterly, on staging:** stop the database, fill the disk, break a migration; measure time to alert, to acknowledge, to recover.
- **Restore drill, monthly:** OPERATIONS.md › The restore drill.
Record each exercise (date, scenario, findings) at the end of this file.

## Contacts

| What | Who / where |
|---|---|
| On-call (primary, secondary) | [names, phones] |
| CERT-In Point of Contact (operator) | [name, email, phone] (registered with CERT-In) |
| Legal counsel | [firm, name, phone] |
| Hosting / database providers' support | [links, plan, account ids] |
| Razorpay support | [link] |
| School contacts | The contract register (admin and data-protection contact per school) |
| Status page admin | [link] |

Exercises and confirmations:
- [date] Legal review of this document: pending.
