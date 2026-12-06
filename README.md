# Neo4j Graph-RAG Studio

[![CI](https://github.com/Khanna-Aman/Neo4j-RAG-PDF-QnA/actions/workflows/ci.yml/badge.svg)](https://github.com/Khanna-Aman/Neo4j-RAG-PDF-QnA/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-a84b0f.svg)](./LICENSE)
[![Node.js](https://img.shields.io/badge/Node.js-22%20%7C%2024-1c6b5b.svg)](./backend/package.json)

Multi-hop PDF question answering over a typed Neo4j knowledge graph (`Document -> Chunk -> Entity -> Entity`), combining parameterized Cypher traversal with dense vector similarity and Okapi BM25 via Reciprocal Rank Fusion (RRF).

![Neo4j Graph-RAG Studio Dark Mode](docs/assets/studio_dark_hero.png)

| Light Mode: Empirical Ablation & Telemetry | Mobile Responsive (`375x812`) |
|---|---|
| ![Empirical Retrieval Ablation Light Mode](docs/assets/ablation_light_desktop.png) | ![Mobile Studio Dark Mode](docs/assets/studio_mobile_dark.png) |

## Why Graph-RAG Over Isolated Chunks

Standard chunk-only RAG ranks paragraphs independently and misses cross-document dependencies when intermediate bridge entities do not appear verbatim in the question. On every uploaded PDF, this pipeline extracts overlapping chunks, typed `Entity` nodes, and directed `RELATED_TO` edges, then fuses three retrieval signals in `k = 60` Reciprocal Rank Fusion:

1. **Multi-Hop Cypher Traversal (`1..2` hops):** Parameterized `MATCH (seed:Entity)-[:RELATED_TO*1..2]-(neighbor:Entity)` traversal with shortest-path bridge scoring (`hop(seedA, ent) + hop(seedB, ent) <= 2`) to surface cross-document evidence.
2. **Dense Vector Similarity:** Configurable Gemini embeddings (`text-embedding-004`) in live mode or deterministic 128-d signed feature hashing in zero-credential demo mode.
3. **Okapi BM25:** Token-normalized lexical scoring (`k1 = 1.2`, `b = 0.75`) with non-negative Robertson-Sparck Jones IDF.

## Measured Retrieval Ablation

Reproducible on the committed 4-document, 12-chunk, 22-entity, 39-relation technical corpus (`10` labeled queries: `4` single-hop, `6` multi-hop cross-document bridges) via `cd backend && npm run ablation`:

| Retrieval Pipeline | Recall@3 | Precision@3 | MRR | NDCG@3 | Multi-Hop Recall@3 | Full Multi-Hop Bridges |
|---|---:|---:|---:|---:|---:|---:|
| Vector Only (Chunk) | 70.0% | 33.3% | 0.783 | 0.692 | 50.0% | 1/6 |
| Vector + BM25 RRF (Chunk) | 70.0% | 33.3% | 0.783 | 0.692 | 50.0% | 1/6 |
| **Graph-RAG (Vector + BM25 + 2-Hop Cypher RRF)** | **90.0%** | **46.7%** | **0.833** | **0.810** | **83.3%** | **4/6** |

*Honest limitation:* Single-seed implicit upstream questions (where only the downstream service is named in the prompt, such as `q6`) remain partially solved (`4/6` full bridges rather than `6/6`) without live LLM query decomposition.

## Capabilities & Architecture

| Layer | Implementation | Reference |
|---|---|---|
| Knowledge Graph Schema | `(Document)-[:HAS_CHUNK]->(Chunk)-[:MENTIONS]->(Entity)-[:RELATED_TO]->(Entity)` with strict `$param` Cypher | [cypherQueries.js](./backend/src/cypherQueries.js) |
| Dual-Mode Graph Store | Live `Neo4jGraphStore` (`neo4j-driver`) + isomorphic `InMemoryGraphStore` for zero-credential demo & CI | [graphStore.js](./backend/src/graphStore.js) |
| Evaluation Metrics | Measured Context Precision, Context Recall, MRR, NDCG@K, sentence-level Faithfulness, and Answer Relevance | [evaluator.js](./backend/src/evaluator.js) |
| Security Hardening | `helmet` CSP (`default-src 'self'`), `/api/*` rate limiting, `%PDF-` magic-byte upload check, timing-safe `ADMIN_API_KEY` | [SECURITY.md](./SECURITY.md) |
| Studio Interface | Vite + React 18 dual-theme (Obsidian / Limestone) UI, interactive SVG citation graph, Cypher inspector, ablation chart | [docs/architecture.md](./docs/architecture.md) |

## Quick Start (Zero-Credential Demo Mode)

Run locally out of the box with no Neo4j server or API key required:

```bash
git clone https://github.com/Khanna-Aman/Neo4j-RAG-PDF-QnA.git
cd Neo4j-RAG-PDF-QnA

cd backend && npm ci
cd ../frontend && npm ci && npm run build

cd ../backend && npm start
# Open http://127.0.0.1:5000
```

For hot-reload frontend development against the backend API (`http://127.0.0.1:5000`):

```bash
cd backend && npm run dev
# In a second terminal:
cd frontend && npm run dev
# Open http://127.0.0.1:5173
```

## Live Neo4j + Google Gemini Mode

Copy `backend/.env.example` to `backend/.env` and set your live credentials (`GEMINI_GENERATION_MODEL` defaults to `gemini-2.5-flash` and is configurable via env):

```bash
cp backend/.env.example backend/.env
# Set NEO4J_URI, NEO4J_USER, NEO4J_PASSWORD, GEMINI_API_KEY, and optional ADMIN_API_KEY
docker compose up --build
```

## Verification Suite

```bash
# Backend unit, API, Cypher safety, ablation, and repository hygiene tests (0 skipped)
cd backend && npm test && npm run lint && npm run ablation && npm audit --omit=dev

# Frontend zero-warning lint, production build, and dependency audit
cd frontend && npm run lint && npm run build && npm audit --omit=dev
```

## Documentation & Governance

- [docs/architecture.md](./docs/architecture.md): Graph schema, multi-hop Cypher + RRF pipeline, and deployment boundaries.
- [SECURITY.md](./SECURITY.md): Parameterized Cypher guarantees, upload validation, CSP, and vulnerability reporting.
- [CONTRIBUTING.md](./CONTRIBUTING.md): Local verification workflow and contribution bar.
- [LICENSE](./LICENSE): MIT License.
