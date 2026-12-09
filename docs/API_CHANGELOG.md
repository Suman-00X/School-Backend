# API changelog

Changes to the HTTP API (`/api/v1`) that a client can notice: new endpoints and fields, changed behaviour, deprecations and removals. Newest first. Internal changes that leave requests and answers as they were are not listed. The full contract is [openapi.json](openapi.json) (`npm run docs:openapi`); conventions are in [API.md](API.md).

Each entry: the date it was released, what changed, and whether a client must do anything (**Action**).

## Deprecation policy

- **Additive changes stay in v1**: new endpoints, new optional request fields, new fields in answers, new values of an open list (an error code, a notification kind). Clients must ignore fields they do not know.
- **Breaking changes go to `/api/v2`**, and v1 keeps working: a field removed or renamed, a field made required, a type or meaning changed, an endpoint removed, a status code changed for the same outcome, stricter validation of what used to be accepted.
- **A route that is going away is deprecated first**, with `deprecated()` (`src/common/http/deprecation.js`). From then on every answer carries:
  - `Deprecation: @<unix time>` (RFC 9745), the day it was deprecated;
  - `Sunset: <HTTP date>` (RFC 8594), the earliest day it may stop working;
  - `Link: <replacement>; rel="successor-version"` when there is one.

  The OpenAPI document marks the operation `deprecated: true` and says what to use instead, and this file gets an entry.
- **Notice:** at least **6 months** between the deprecation and the sunset for anything a separate client uses (a mobile app, an integration, an agent tool), at least **one release** for routes only the web app calls (the web app and the API are released together).
- **Removal** happens at or after the sunset date, in a release whose entry here says so. Until then the route keeps its behaviour.
- **Security fixes are the exception**: a change needed to close a hole can ship without notice, and is listed here with what clients must do.

## 2026-12-09

- **Optional text fields accept `null`, and a blank one is stored as `null`** (AUD-133). Every optional free-text field (notes, remarks, descriptions, addresses…) can be cleared with `null` in a `PATCH`; `""` or only spaces is stored and returned as `null` instead of `""`. **Action:** a client that compared such a field with `""` should treat `null` the same way.
- **API answers carry `Cache-Control: no-store`** and no `ETag` (AUD-082). Answers were never meant to be cached; now browsers and proxies are told so. **Action:** none.
- **The OpenAPI document and the docs page are off in production** (AUD-129): `GET /api/v1/openapi.json` and `GET /api/docs` are served only with `API_DOCS=on` (the default in development and tests). The same document is [openapi.json](openapi.json). **Action:** clients that generate code from the live document use the file instead.
- **Signed download links** (`/files/signed/…`, local storage; S3 links the same way) (AUD-130, AUD-168):
  - a file is always an attachment (`Content-Disposition: attachment`), except a PDF or a PNG/JPEG/GIF/WebP image whose link has no file name (the school logo), which is `inline`;
  - `Content-Type` is the stored media type without parameters (anything malformed is `application/octet-stream`), with `X-Content-Type-Options: nosniff`;
  - a link to a school's file answers `403 SCHOOL_SUSPENDED` once the school is suspended (and `404` once it is deleted), instead of working until it expires.

  **Action:** none for the web app; an integration that showed a downloaded file inline should use its own viewer.
- **Deprecation headers** (`Deprecation`, `Sunset`, `Link`) are defined (see the policy above). No route is deprecated yet.
