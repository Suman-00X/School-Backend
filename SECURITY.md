# Security policy

## Reporting a vulnerability

Please report security problems privately to the repository owner through GitHub's private vulnerability reporting: on this repository's **Security** tab, choose **Report a vulnerability**. Do not open a public issue or pull request, and do not discuss the problem in public until a fix is released.

A useful report says:

- what is affected (endpoint, page, script or file) and the version or commit
- how to reproduce it, step by step, on the local demo (`npm run dev:demo`: throwaway databases, demo accounts only)
- what an attacker could do with it (for example read another school's data, act as another role, bypass a sign-in limit)

You will get an acknowledgement, then updates while it is being fixed. Fixes are released as a new tagged version (see [docs/RELEASE.md](docs/RELEASE.md)); reporters are credited in the advisory if they wish.

## What is in scope

- This API (`/api/v1`), its background worker and its scripts: authentication and sessions, role and permission checks, isolation between schools, file downloads and signed links, payment and messaging webhooks, data exports, the admin console's endpoints (`/api/v1/platform`)
- The deployment files in this repository (`Dockerfile`, `docker-compose.prod.yml`, `ops/`)
- The web app has its own repository (School-Frontend) and the same policy

Out of scope: findings that need an already compromised server or database, the development compose stack (`docker-compose.yml`, fixed passwords by design), missing hardening with no demonstrated impact, and denial of service by sheer volume.

## Testing rules

- Test only against your own local copy (`npm run dev:memory` or `npm run dev:demo`). Never test against a school's live service or data.
- Do not access, change or keep other people's data. If you reach real personal data by accident, stop, and say so in the report.
- No social engineering, and nothing that degrades a service for others.

## Supported versions

Only the latest release (the newest `vYYYY.MM.N` tag on the default branch) receives security fixes.

## For operators

What to do when an incident happens (severities, containment, CERT-In and DPDP notification) is in [docs/INCIDENT_RESPONSE.md](docs/INCIDENT_RESPONSE.md); the production checklist is in [docs/OPERATIONS.md › Security checklist](docs/OPERATIONS.md#security-checklist).
