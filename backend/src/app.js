import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import multer from 'multer';
import rateLimit from 'express-rate-limit';

import { chunkText } from './textUtils.js';
import { createGraphStore } from './graphStore.js';
import { createLLMClient } from './llmClient.js';
import { retrieveChunks, RETRIEVAL_MODES } from './retrieval.js';
import { evaluateQueryResponse, runAblationBenchmark } from './evaluator.js';
import { extractTextFromPdfBuffer } from './pdfParser.js';
import { BENCHMARK_QUERIES } from './demoCorpus.js';

class TTLCache {
  constructor(ttlMs = 30 * 60 * 1000, maxEntries = 200) {
    this.ttlMs = ttlMs;
    this.maxEntries = maxEntries;
    this.store = new Map();
    this.hits = 0;
    this.misses = 0;
  }

  get(key) {
    const entry = this.store.get(key);
    if (!entry) {
      this.misses += 1;
      return undefined;
    }
    if (Date.now() > entry.expiresAt) {
      this.store.delete(key);
      this.misses += 1;
      return undefined;
    }
    this.hits += 1;
    return entry.value;
  }

  set(key, value) {
    if (this.store.size >= this.maxEntries) {
      const oldestKey = this.store.keys().next().value;
      if (oldestKey !== undefined) this.store.delete(oldestKey);
    }
    this.store.set(key, {
      value,
      expiresAt: Date.now() + this.ttlMs,
    });
  }

  clear() {
    this.store.clear();
  }

  stats() {
    const now = Date.now();
    for (const [key, entry] of this.store.entries()) {
      if (now > entry.expiresAt) this.store.delete(key);
    }
    return {
      keys: this.store.size,
      hits: this.hits,
      misses: this.misses,
    };
  }
}

class RuntimeMetrics {
  constructor() {
    this.totalQueries = 0;
    this.cacheHits = 0;
    this.errors = 0;
    this.totalLatencyMs = 0;
    this.recentLatencies = [];
    this.precisionSum = 0;
    this.faithfulnessSum = 0;
    this.evaluatedCount = 0;
  }

  record({ latencyMs, cached, error = false, evaluation = null }) {
    this.totalQueries += 1;
    this.totalLatencyMs += latencyMs;
    if (cached) this.cacheHits += 1;
    if (error) this.errors += 1;
    if (evaluation) {
      this.evaluatedCount += 1;
      this.precisionSum += evaluation.contextPrecision || 0;
      this.faithfulnessSum += evaluation.faithfulness || 0;
    }
    this.recentLatencies.push({
      index: this.totalQueries,
      latencyMs: Math.round(latencyMs),
      cached,
    });
    if (this.recentLatencies.length > 20) {
      this.recentLatencies.shift();
    }
  }

  snapshot() {
    const n = this.totalQueries;
    return {
      totalQueries: n,
      averageResponseTimeMs: n > 0 ? Number((this.totalLatencyMs / n).toFixed(2)) : 0,
      cacheHitRate: n > 0 ? Number((this.cacheHits / n).toFixed(4)) : 0,
      errorRate: n > 0 ? Number((this.errors / n).toFixed(4)) : 0,
      averageContextPrecision:
        this.evaluatedCount > 0 ? Number((this.precisionSum / this.evaluatedCount).toFixed(4)) : 0,
      averageFaithfulness:
        this.evaluatedCount > 0 ? Number((this.faithfulnessSum / this.evaluatedCount).toFixed(4)) : 0,
      recentLatencies: [...this.recentLatencies],
    };
  }
}

function timingSafeMatch(provided, expected) {
  if (typeof provided !== 'string' || typeof expected !== 'string' || !expected) {
    return false;
  }
  const bufA = Buffer.from(provided, 'utf8');
  const bufB = Buffer.from(expected, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function sanitizeFilename(name) {
  const base = path.basename(String(name || 'document.pdf'));
  return base.replace(/[^a-zA-Z0-9._ -]/g, '_').slice(0, 120) || 'document.pdf';
}

function validateQueryPayload(body) {
  if (!body || typeof body !== 'object') {
    return { error: 'Request body must be a JSON object' };
  }
  const question = typeof body.question === 'string' ? body.question.trim() : '';
  if (question.length < 3 || question.length > 500) {
    return { error: 'question must be a string between 3 and 500 characters' };
  }
  const mode = body.mode === undefined ? 'graph_hybrid' : String(body.mode);
  if (!RETRIEVAL_MODES.includes(mode)) {
    return { error: `mode must be one of: ${RETRIEVAL_MODES.join(', ')}` };
  }
  const maxResults = body.maxResults === undefined ? 4 : Number(body.maxResults);
  if (!Number.isInteger(maxResults) || maxResults < 1 || maxResults > 12) {
    return { error: 'maxResults must be an integer between 1 and 12' };
  }
  const maxHops = body.maxHops === undefined ? 2 : Number(body.maxHops);
  if (!Number.isInteger(maxHops) || maxHops < 1 || maxHops > 2) {
    return { error: 'maxHops must be 1 or 2' };
  }
  const includeMetadata = Boolean(body.includeMetadata);

  return {
    value: { question, mode, maxResults, maxHops, includeMetadata },
  };
}

export async function createApp(options = {}) {
  const env = options.env || process.env;
  const llm = options.llm || createLLMClient({ env });
  const store =
    options.store ||
    (await createGraphStore({
      env,
      embedFn: llm.embedText,
      seedDemo: options.seedDemo ?? true,
    }));

  const cache = new TTLCache(30 * 60 * 1000, 200);
  const metrics = new RuntimeMetrics();
  let cachedAblation = null;

  const app = express();
  app.disable('x-powered-by');

  app.use(
    helmet({
      contentSecurityPolicy: {
        directives: {
          defaultSrc: ["'self'"],
          scriptSrc: ["'self'"],
          styleSrc: ["'self'", "'unsafe-inline'"],
          imgSrc: ["'self'", 'data:'],
          connectSrc: ["'self'"],
          fontSrc: ["'self'", 'data:'],
          objectSrc: ["'none'"],
          frameAncestors: ["'none'"],
          baseUri: ["'self'"],
          formAction: ["'self'"],
        },
      },
      referrerPolicy: { policy: 'strict-origin-when-cross-origin' },
    })
  );

  const allowedOrigins = (env.FRONTEND_URL || 'http://localhost:5173,http://localhost:3000')
    .split(',')
    .map((o) => o.trim())
    .filter(Boolean);

  app.use(
    cors({
      origin(origin, callback) {
        if (!origin || allowedOrigins.includes(origin)) {
          callback(null, true);
        } else {
          callback(null, false);
        }
      },
      methods: ['GET', 'POST', 'OPTIONS'],
      allowedHeaders: ['Content-Type', 'x-admin-api-key'],
    })
  );

  app.use(express.json({ limit: '1mb' }));

  const windowMs = Number(env.RATE_LIMIT_WINDOW_MS) || 15 * 60 * 1000;
  const maxRequests = Number(options.rateLimitMax ?? env.RATE_LIMIT_MAX) || 120;
  const apiLimiter = rateLimit({
    windowMs,
    max: maxRequests,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    message: { error: 'Rate limit exceeded. Please retry after the cooldown window.' },
  });

  // Mount rate limiter consistently across every /api route
  app.use('/api', apiLimiter);

  const upload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: 10 * 1024 * 1024, files: 1 },
    fileFilter(_req, file, cb) {
      const ext = path.extname(file.originalname || '').toLowerCase();
      if (file.mimetype === 'application/pdf' && ext === '.pdf') {
        cb(null, true);
      } else {
        const err = new Error('Only PDF files (.pdf) are allowed');
        err.statusCode = 400;
        cb(err, false);
      }
    },
  });

  app.get('/api/health', async (_req, res) => {
    const dbHealth = await store.checkHealth();
    const llmHealth = llm.getHealth();
    const status = dbHealth.connected ? 'OK' : 'DEGRADED';

    res.status(dbHealth.connected ? 200 : 503).json({
      status,
      runtimeMode: store.mode === 'neo4j-live' && llm.live ? 'live-neo4j-gemini' : 'deterministic-demo',
      graphDatabase: dbHealth,
      llm: llmHealth,
      cache: cache.stats(),
      metrics: metrics.snapshot(),
      timestamp: new Date().toISOString(),
    });
  });

  app.get('/api/documents', async (_req, res, next) => {
    try {
      const documents = await store.getDocuments();
      res.json({
        documents,
        sampleQueries: BENCHMARK_QUERIES.map((q) => ({
          id: q.id,
          type: q.type,
          question: q.question,
        })),
      });
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/upload', (req, res, next) => {
    upload.single('pdf')(req, res, async (uploadErr) => {
      if (uploadErr) {
        const status = uploadErr.code === 'LIMIT_FILE_SIZE' ? 413 : uploadErr.statusCode || 400;
        return res.status(status).json({ error: uploadErr.message });
      }

      const startTime = Date.now();
      try {
        if (!req.file || !req.file.buffer) {
          return res.status(400).json({ error: 'No PDF file provided under field "pdf"' });
        }

        const safeTitle = sanitizeFilename(req.file.originalname);
        const { text, pageCount } = await extractTextFromPdfBuffer(req.file.buffer);
        const rawChunks = chunkText(text, { maxChars: 650, overlapChars: 120 });

        if (rawChunks.length === 0) {
          return res.status(400).json({ error: 'Uploaded PDF yielded zero text chunks' });
        }

        const docId = `doc_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;
        const preparedChunks = [];
        for (let i = 0; i < rawChunks.length; i++) {
          const embedding = await llm.embedText(rawChunks[i]);
          preparedChunks.push({
            id: `${docId}_chunk_${i}`,
            chunkIndex: i,
            content: rawChunks[i],
            embedding,
          });
        }

        const summary = await store.ingestDocument({
          docId,
          title: safeTitle,
          pageCount,
          uploadedAt: new Date().toISOString(),
          chunks: preparedChunks,
        });

        cache.clear();
        cachedAblation = null;

        return res.status(201).json({
          message: 'PDF indexed into Knowledge Graph successfully',
          ...summary,
          pageCount,
          processingTimeMs: Date.now() - startTime,
          timestamp: new Date().toISOString(),
        });
      } catch (err) {
        if (err.statusCode) {
          return res.status(err.statusCode).json({ error: err.message });
        }
        return next(err);
      }
    });
  });

  app.post('/api/query', async (req, res, next) => {
    const startTime = Date.now();
    try {
      const { error, value } = validateQueryPayload(req.body);
      if (error) {
        return res.status(400).json({ error });
      }

      const { question, mode, maxResults, maxHops, includeMetadata } = value;
      const cacheKey = crypto
        .createHash('sha256')
        .update(JSON.stringify({ question: question.toLowerCase(), mode, maxResults, maxHops, includeMetadata }))
        .digest('hex');

      const cached = cache.get(cacheKey);
      if (cached) {
        const latencyMs = Date.now() - startTime;
        metrics.record({ latencyMs, cached: true, evaluation: cached.evaluation });
        return res.json({
          ...cached,
          cached: true,
          responseTimeMs: latencyMs,
        });
      }

      const allEntities = await store.getAllEntities();
      const previewEntities = allEntities.filter((e) =>
        question.toLowerCase().includes(e.name.toLowerCase())
      );
      const queryVariations = await llm.expandQuery(question, previewEntities);

      const retrieval = await retrieveChunks({
        store,
        embedText: llm.embedText,
        question,
        queryVariations,
        mode,
        maxResults,
        maxHops,
      });

      const answer = await llm.synthesizeAnswer({
        question,
        sources: retrieval.sources,
        graphPaths: retrieval.graphPaths,
      });

      const matchedBenchmark = BENCHMARK_QUERIES.find(
        (b) => b.question.toLowerCase() === question.toLowerCase()
      );

      const evaluation = evaluateQueryResponse({
        question,
        answer,
        sources: retrieval.sources,
        seedEntities: retrieval.seedEntities,
        relevantChunkIds: matchedBenchmark ? matchedBenchmark.relevantChunkIds : null,
      });

      const responseTimeMs = Date.now() - startTime;
      const payload = {
        question,
        answer,
        retrievalMethod: retrieval.mode,
        runtimeMode: store.mode === 'neo4j-live' && llm.live ? 'live-neo4j-gemini' : 'deterministic-demo',
        seedEntities: retrieval.seedEntities,
        graphPaths: retrieval.graphPaths,
        subgraph: retrieval.subgraph,
        cypherPreview: retrieval.cypherPreview,
        queryVariations,
        evaluation,
        sources: retrieval.sources.map((src) => ({
          chunkId: src.chunkId,
          docId: src.docId,
          docTitle: src.docTitle,
          chunkIndex: src.chunkIndex,
          content: src.content,
          rrfScore: src.rrfScore,
          vectorScore: src.vectorScore,
          bm25Score: src.bm25Score,
          graphScore: src.graphScore,
          hopDistance: src.hopDistance,
          matchedEntities: src.matchedEntities,
          paths: src.paths,
          ...(includeMetadata ? { wordCount: src.wordCount } : {}),
        })),
        cached: false,
        responseTimeMs,
        timestamp: new Date().toISOString(),
      };

      cache.set(cacheKey, payload);
      metrics.record({ latencyMs: responseTimeMs, cached: false, evaluation });

      return res.json(payload);
    } catch (err) {
      metrics.record({ latencyMs: Date.now() - startTime, cached: false, error: true });
      return next(err);
    }
  });

  app.get('/api/graph', async (_req, res, next) => {
    try {
      const overview = await store.getFullGraphOverview(32);
      res.json(overview);
    } catch (err) {
      next(err);
    }
  });

  app.get('/api/ablation', async (_req, res, next) => {
    try {
      if (!cachedAblation) {
        cachedAblation = await runAblationBenchmark({
          store,
          embedText: llm.embedText,
          queries: BENCHMARK_QUERIES,
          k: 3,
        });
      }
      res.json(cachedAblation);
    } catch (err) {
      next(err);
    }
  });

  app.get('/api/analytics', async (_req, res, next) => {
    try {
      const graphStats = await store.getAnalytics();
      if (!cachedAblation) {
        cachedAblation = await runAblationBenchmark({
          store,
          embedText: llm.embedText,
          queries: BENCHMARK_QUERIES,
          k: 3,
        });
      }
      res.json({
        graph: graphStats,
        metrics: metrics.snapshot(),
        cacheStats: cache.stats(),
        ablation: cachedAblation,
        adminClearEnabled: Boolean((env.ADMIN_API_KEY || '').trim()),
        timestamp: new Date().toISOString(),
      });
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/admin/clear-cache', (req, res) => {
    const expectedKey = (env.ADMIN_API_KEY || '').trim();
    if (!expectedKey) {
      return res.status(503).json({
        error: 'Admin cache clearing is disabled until ADMIN_API_KEY is configured on the server.',
      });
    }
    const providedKey = String(req.headers['x-admin-api-key'] || '');
    if (!timingSafeMatch(providedKey, expectedKey)) {
      return res.status(401).json({ error: 'Unauthorized: invalid or missing x-admin-api-key header.' });
    }

    cache.clear();
    cachedAblation = null;
    return res.json({
      message: 'Query and ablation caches cleared successfully.',
      cacheStats: cache.stats(),
      timestamp: new Date().toISOString(),
    });
  });

  // Optional static frontend serving for single-port production / preview mode
  const staticDir = options.serveStaticDir;
  if (staticDir && fs.existsSync(staticDir)) {
    app.use(express.static(staticDir));
    app.get(/^\/(?!api\/).*/, (_req, res) => {
      res.sendFile(path.join(staticDir, 'index.html'));
    });
  }

  app.use('/api', (_req, res) => {
    res.status(404).json({ error: 'API endpoint not found' });
  });

  app.use((err, _req, res, _next) => {
    const status = err.statusCode || 500;
    const isDev = env.NODE_ENV === 'development';
    res.status(status).json({
      error: status >= 500 ? 'Internal server error' : err.message,
      ...(isDev && status >= 500 ? { details: err.message } : {}),
    });
  });

  return {
    app,
    store,
    llm,
    cache,
    metrics,
  };
}
