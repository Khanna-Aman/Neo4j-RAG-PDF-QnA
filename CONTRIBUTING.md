# Contributing

Contributions that strengthen Graph-RAG retrieval quality, Cypher query safety, evaluation rigor, or UI accessibility are welcome.

## Development Workflow

1. Fork the repository and create a topic branch from `master`.
2. Install dependencies in both packages:
   ```bash
   cd backend && npm ci
   cd ../frontend && npm ci
   ```
3. Run the verification suite before opening a pull request:
   ```bash
   cd backend && npm test && npm run lint && npm audit --omit=dev
   cd ../frontend && npm run lint && npm run build && npm audit --omit=dev
   ```

## Standards

- Keep all Cypher queries strictly parameterized (`$param`) and tested in `backend/test/`.
- Preserve zero-credential demo parity so CI and local reviewers can verify changes without external keys.
- Avoid `window.alert()`, hardcoded theme colors, or unmeasured performance claims.
- Keep pull requests focused, deterministic (`0` skipped tests), and free of committed `node_modules`, logs, or secret files.
