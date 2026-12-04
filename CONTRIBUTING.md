# Contributing

Thanks for taking the time to improve eutopos-vps. This is a small thesis project, so please keep
changes focused.

## Before you start

- Look at the open issues and pull requests to avoid duplicate work.
- For anything larger than a small fix, open an issue first and describe what you plan to change.

## Workflow

1. Fork the repository or create a branch from `main`.
2. Make one small, focused change and open a pull request against `main`.
3. Use Conventional Commits with a scope, for example:
   - `feat(web): validate Area ID and Area name next to the field`
   - `fix(web): use the standard search icon in the Overview search bar and drop the glyph animation`
   - `docs(spec): record the luminance measurement results (2026-10-11)`
4. Keep the history linear. The maintainer merges pull requests with rebase.

`main` is protected. A pull request can merge only after these CI checks pass:

- `Python lint and format`
- `Workflow security audit`
- `Tests (Docker)`

## Local checks

Run these before opening a pull request:

```bash
uv sync --locked
uv run ruff check .
uv run ruff format --check .      # to fix formatting: uv run ruff format .
uv run zizmor .github/
docker build -f deploy/Dockerfile --target test .   # the "Tests (Docker)" job
```

For the dashboard, run the `build` script in `web/` (`web/package.json`):

```bash
npm ci
npm run build
```

`Python lint and format` runs the two ruff commands. `Workflow security audit` runs zizmor.
`Tests (Docker)` builds the `test` stage of `deploy/Dockerfile`, which also builds the dashboard,
and runs the unit tests inside that image (the Docker build above does the same locally). See
[`docs/ci-cd.md`](docs/ci-cd.md) section 3 for details.

## Data rules

Never commit building data: coordinates, field photos or videos, field logs, personal data (such as
student ID numbers), internal server names, IP addresses, endpoints, service tokens, or anything
from `deploy/.env`. `data/` and `outputs/` are git-ignored. See [`.gitignore`](.gitignore)
and the public repository rules in [`CLAUDE.md`](CLAUDE.md). For how field data is recorded and
handled, read [`docs/field-test-runbook.md`](docs/field-test-runbook.md).

## Licensing

Contributions are licensed under the GNU Affero General Public License v3.0, the same license as
this repository. See [`LICENSE`](LICENSE).

## For AI coding assistants

AI coding tools should read [`CLAUDE.md`](CLAUDE.md) before changing the repository.

## Support

Bugs that can be reproduced go to GitHub Issues. This is a thesis project with no support guarantee.
