# System Architecture

This document details the Knowledge-Graph RAG ingestion schema, multi-hop Cypher traversal with 3-way Reciprocal Rank Fusion (RRF), and security boundaries for `Neo4j-RAG-PDF-QnA`.

## 1. Ingestion Pipeline & Neo4j Knowledge Graph Schema

Every uploaded PDF passes MIME, `.pdf` extension, and `%PDF-` magic-byte header validation in memory (`backend/src/pdfParser.js`) before sentence-aware overlapping chunking, embedding generation, and entity-relation extraction (`backend/src/entityExtractor.js`).

```mermaid
flowchart LR
    PDF["PDF Buffer (Max 10 MB)"] --> Validate["Validate MIME, .pdf & %PDF- Magic"]
    Validate --> Extract["pdfjs-dist Text Extraction"]
    Extract --> Chunk["Sentence-Aware Chunker (650 chars, 120 overlap)"]
    Chunk --> Embed["Embedding Engine (Gemini text-embedding-004 or 128d Hash)"]
    Chunk --> NER["Entity & Syntactic Relation Extractor"]
    Embed --> Store["Parameterized Neo4j / InMemory GraphStore"]
    NER --> Store
    Store --> DocNode["(Document {id, title, pageCount})"]
    DocNode -->|HAS_CHUNK| ChunkNode["(Chunk {id, content, embedding})"]
    ChunkNode -->|MENTIONS| EntA["(Entity {normalizedName, type})"]
    EntA -->|"RELATED_TO {predicate, weight}"| EntB["(Entity {normalizedName, type})"]
```

### Schema Constraints & Indexing (`backend/src/cypherQueries.js`)

- Unique constraints on `Document(id)`, `Chunk(id)`, and `Entity(normalizedName)`.
- Lookup index on `Entity(type)` (`SYSTEM`, `INFRASTRUCTURE`, `MODEL`, `INCIDENT`, `METRIC`, `ALGORITHM`, `CONCEPT`).
- Span deduplication prevents shorter single-token whitelist terms (for example `Triton`, `Redis`, `Cypher`) from spawning duplicate nodes when already enclosed inside a multi-word entity (`Triton Runtime`, `Redis Cluster`, `Cypher Traversal Engine`).

## 2. Multi-Hop Cypher Traversal & 3-Way RRF Retrieval

At query time (`backend/src/retrieval.js`), the backend runs three independent retrieval channels and fuses their rankings with `k = 60` Reciprocal Rank Fusion:

```mermaid
flowchart TD
    Query["User Query"] --> Seeds["Seed Entity Matcher (extractQueryEntities)"]
    Query --> Expand["Query Expansion (Gemini or Entity-Aware Demo)"]
    Seeds --> Cypher["Parameterized Cypher Traversal (RELATED_TO*1..2)"]
    Cypher --> Bridge["Shortest-Path Bridge Scorer (hopA + hopB <= 2)"]
    Expand --> Vector["Dense Cosine Similarity Ranking"]
    Expand --> BM25["Okapi BM25 Lexical Ranking (k1=1.2, b=0.75)"]
    Bridge --> RRF["3-Way Weighted RRF (graph=1.5, vec=0.65, bm25=0.65)"]
    Vector --> RRF
    BM25 --> RRF
    RRF --> TopK["Top-K Evidence Chunks + Citation Subgraph"]
    TopK --> Synth["Grounded Answer Synthesis with Inline Citations"]
    TopK --> Eval["RAGEvaluator (Precision, Recall, Faithfulness, Relevance)"]
```

### Why Shortest-Path Bridge Scoring Matters

On multi-entity questions (for example connecting `Meridian Fabric` to `Incident INC-412` or `Redis Cluster` to `Shard-7 Memory Pressure`), an unweighted hop sum favors verbose chunks mentioning many entities from only one side of the question. By tracking per-seed hop distances (`seedHops`) and awarding a tight-bridge bonus whenever an entity satisfies `hop(seedA, ent) + hop(seedB, ent) <= 2` alongside log-damped neighbor accumulation, `graph_hybrid` lifts Recall@3 from `70.0%` to `90.0%` and Multi-Hop Recall@3 from `50.0%` to `83.3%` on the committed benchmark.

## 3. Dual-Mode Runtime & Security Boundaries

The server boots cleanly into **Deterministic Demo Mode** when `NEO4J_URI` and `GEMINI_API_KEY` are unset, and switches seamlessly to **Live Neo4j + Gemini Mode** when credentials are configured.

```mermaid
flowchart LR
    Browser["React 18 + Vite Studio"] -->|HTTPS / Fetch /api/*| Express["Express API + Helmet CSP"]
    Express --> Limiter["express-rate-limit (/api/*)"]
    Limiter --> Routes["API Routes (/health, /upload, /query, /graph, /analytics, /ablation)"]
    Limiter --> Admin["POST /api/admin/clear-cache (timingSafeEqual ADMIN_API_KEY)"]
    Routes --> Cache["In-Memory TTL Cache (30 min, 200 entries)"]
    Routes --> GraphSwitch{"NEO4J_URI configured?"}
    GraphSwitch -->|Yes| Neo4j["Neo4j 5.x Bolt Driver (Parameterized Cypher)"]
    GraphSwitch -->|No| MemGraph["InMemoryGraphStore (Seeded 4-PDF Multi-Hop Corpus)"]
    Routes --> LLMSwitch{"GEMINI_API_KEY configured?"}
    LLMSwitch -->|Yes| Gemini["Google Gemini (GEMINI_GENERATION_MODEL / text-embedding-004)"]
    LLMSwitch -->|No| DetLLM["Deterministic Feature-Hash + Grounded Extractive Synthesis"]
```

### Security Controls Summary

- **No Cypher Injection:** Every Neo4j query uses bound `$parameters`; unit tests assert zero `${...}` string interpolation inside `backend/src/cypherQueries.js`.
- **Fail-Closed Admin Route:** `POST /api/admin/clear-cache` returns `503` when `ADMIN_API_KEY` is unset and `401` on invalid headers, using `crypto.timingSafeEqual`.
- **Memory-Only Uploads:** `multer.memoryStorage()` avoids writing untrusted filenames to disk, caps payload size at `10 MB`, and validates `%PDF-` magic headers before invoking `pdfjs-dist` with `isEvalSupported: false`.
- **Strict Headers:** `helmet` enforces `default-src 'self'`, `object-src 'none'`, `frame-ancestors 'none'`, `X-Content-Type-Options: nosniff`, and removes `X-Powered-By`.
