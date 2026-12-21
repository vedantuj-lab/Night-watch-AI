# Contributing to NightWatch AI

Thank you for contributing to NightWatch AI. Please follow these engineering and safety standards when opening pull requests.

## Development Setup

```bash
npm install
cp .env.example .env
npm run dev     # Start web server & API on port 3000
npm run worker  # Optional: start background worker loop
```

## Engineering & Security Standards

1. **TypeScript & Validation**: Keep strict TypeScript compilation clean (`npm run lint`) and validate API payloads with `zod`.
2. **Database Safety**: Maintain compatibility with both PostgreSQL (`pg`) and SQLite (`better-sqlite3`) using `$1, $2, ...` parameterized queries and additive idempotent migrations in `server/db/migrations/`.
3. **Branch & Workspace Safety**:
   - Never execute child processes with `shell: true`.
   - Never expose secrets to child agent environments or client bundles.
   - Never bypass protected branch guards or implement auto-merging.
4. **Honest Integrations**: Integrations (`GitHub`, `Tirion`, `Omega`, `SonarQube`) must report real errors or unconfigured states rather than fabricating passing results.

## Submitting Pull Requests

1. Create a focused feature or fix branch off `main`.
2. Add or update automated tests in `tests/` covering new behavior and edge cases.
3. Verify locally before pushing:
   ```bash
   npm test
   npm run lint
   npm run build
   ```
4. Submit a clear pull request describing the motivation, changes, and test verification results.
