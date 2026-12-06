# Security Policy

## Supported Versions

Security fixes are maintained on the `master` branch.

| Version | Supported |
|---|---|
| `master` (latest) | Yes |
| Older commits | No |

## Security Architecture

- **Parameterized Cypher:** Every Neo4j statement uses bound `$parameters` (never string-interpolated user input) to prevent Cypher injection.
- **HTTP Hardening:** Express applies `helmet` with an explicit Content Security Policy (`default-src 'self'`), strict CORS allowlisting, JSON body size caps, and rate limiting across all `/api/*` endpoints.
- **Upload Safety:** PDF ingestion validates MIME type, `.pdf` extension, magic header (`%PDF-`), and a 10 MB size cap, storing uploads in memory buffers rather than persisting untrusted filenames to disk.
- **Admin Route Protection:** Mutating admin endpoints (such as `/api/admin/clear-cache`) require a configured `ADMIN_API_KEY` header using constant-time comparison (`crypto.timingSafeEqual`) and fail closed (`503`) when no admin key is set.
- **Zero-Secret Demo Mode:** The default local demo mode runs deterministically in memory without external API keys or database credentials.

## Reporting a Vulnerability

Please do not open a public GitHub issue for security vulnerabilities. Instead, use GitHub Private Vulnerability Reporting under the repository's **Security** tab (`Report a vulnerability`). Include reproduction steps, affected files or endpoints, and potential impact. Reports are acknowledged within 72 hours.
