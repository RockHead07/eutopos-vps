# Security Policy

## Supported versions

Only the `main` branch is supported. This project has no releases or tags.

## Reporting a vulnerability

Use GitHub's private vulnerability reporting: open the repository's **Security** tab and choose
**Report a vulnerability**. Do not open a public issue for a security problem.

Do not include service tokens, the contents of `deploy/.env`, building coordinates, field photos,
or field logs in a report or an issue. See `.gitignore` and `CLAUDE.md` for the data rules.

## Scope

In scope:

- The FastAPI service in `server/`.
- The dashboard in `web/`.
- The deployment files in `deploy/`.

Not in scope:

- The maintainer's lab network.
- The Cloudflare configuration.
- Third-party software such as COLMAP or hloc. Report those upstream.

## Response time

This is a thesis project maintained by one person. Reports are handled on a best-effort basis.
