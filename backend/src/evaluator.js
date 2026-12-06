import { splitSentences, tokenize } from './textUtils.js';
import { BENCHMARK_QUERIES } from './demoCorpus.js';
import { retrieveChunks } from './retrieval.js';

export function computeContextPrecisionAtK(retrievedChunkIds, relevantChunkIds, k = retrievedChunkIds.length) {
  const topK = retrievedChunkIds.slice(0, k);
  if (topK.length === 0) return 0;
  const relSet = new Set(relevantChunkIds);
  const hits = topK.filter((id) => relSet.has(id)).length;
  return Number((hits / topK.length).toFixed(4));
}

export function computeContextRecallAtK(retrievedChunkIds, relevantChunkIds, k = retrievedChunkIds.length) {
  if (!relevantChunkIds || relevantChunkIds.length === 0) return 0;
  const topK = new Set(retrievedChunkIds.slice(0, k));
  const hits = relevantChunkIds.filter((id) => topK.has(id)).length;
  return Number((hits / relevantChunkIds.length).toFixed(4));
}

export function computeMRR(retrievedChunkIds, relevantChunkIds) {
  const relSet = new Set(relevantChunkIds);
  for (let i = 0; i < retrievedChunkIds.length; i++) {
    if (relSet.has(retrievedChunkIds[i])) {
      return Number((1 / (i + 1)).toFixed(4));
    }
  }
  return 0;
}

export function computeNDCGAtK(retrievedChunkIds, relevantChunkIds, k = retrievedChunkIds.length) {
  const topK = retrievedChunkIds.slice(0, k);
  const relSet = new Set(relevantChunkIds);
  let dcg = 0;
  topK.forEach((id, idx) => {
    if (relSet.has(id)) {
      dcg += 1 / Math.log2(idx + 2);
    }
  });
  const idealHits = Math.min(k, relSet.size);
  let idcg = 0;
  for (let i = 0; i < idealHits; i++) {
    idcg += 1 / Math.log2(i + 2);
  }
  if (idcg === 0) return 0;
  return Number((dcg / idcg).toFixed(4));
}

export function computeFaithfulness(answer, retrievedChunks) {
  const sentences = splitSentences(answer);
  if (sentences.length === 0) return 0;
  const contextTokens = new Set(
    retrievedChunks.flatMap((c) => tokenize(c.content || ''))
  );
  if (contextTokens.size === 0) return 0;

  let grounded = 0;
  for (const sentence of sentences) {
    const sTokens = tokenize(sentence).filter((t) => t !== 'source');
    if (sTokens.length === 0) {
      grounded += 1;
      continue;
    }
    const covered = sTokens.filter((t) => contextTokens.has(t)).length;
    if (covered / sTokens.length >= 0.45) {
      grounded += 1;
    }
  }

  return Number((grounded / sentences.length).toFixed(4));
}

export function computeAnswerRelevance(question, answer, seedEntities = []) {
  const qTokens = new Set(tokenize(question));
  const aTokens = new Set(tokenize(answer));
  if (qTokens.size === 0 || aTokens.size === 0) return 0;

  const tokenOverlap = [...qTokens].filter((t) => aTokens.has(t)).length / qTokens.size;
  if (seedEntities.length === 0) {
    return Number(Math.min(1, tokenOverlap).toFixed(4));
  }

  const aLower = answer.toLowerCase();
  const entityHits = seedEntities.filter((e) => aLower.includes(e.name.toLowerCase())).length;
  const entityCoverage = entityHits / seedEntities.length;
  return Number(Math.min(1, 0.55 * tokenOverlap + 0.45 * entityCoverage).toFixed(4));
}

export function computeQueryGroundedPrecision(sources, question, seedEntities = []) {
  if (!sources || sources.length === 0) return 0;
  const qTokens = new Set(tokenize(question));
  const seedNames = seedEntities.map((e) => e.name.toLowerCase());

  let relevantCount = 0;
  for (const src of sources) {
    const contentLower = (src.content || '').toLowerCase();
    const matchedSeed = seedNames.some((name) => contentLower.includes(name));
    const hasGraphPath = (src.graphScore || 0) > 0;
    const sTokens = tokenize(src.content || '');
    const tokenHits = sTokens.filter((t) => qTokens.has(t)).length;

    if (matchedSeed || hasGraphPath || tokenHits >= 2) {
      relevantCount += 1;
    }
  }

  return Number((relevantCount / sources.length).toFixed(4));
}

export function evaluateQueryResponse({
  question,
  answer,
  sources,
  seedEntities = [],
  relevantChunkIds = null,
}) {
  const retrievedIds = sources.map((s) => s.chunkId);
  const hasGroundTruth = Array.isArray(relevantChunkIds) && relevantChunkIds.length > 0;

  const contextPrecision = hasGroundTruth
    ? computeContextPrecisionAtK(retrievedIds, relevantChunkIds)
    : computeQueryGroundedPrecision(sources, question, seedEntities);

  const contextRecall = hasGroundTruth
    ? computeContextRecallAtK(retrievedIds, relevantChunkIds)
    : null;

  const faithfulness = computeFaithfulness(answer, sources);
  const answerRelevance = computeAnswerRelevance(question, answer, seedEntities);

  return {
    contextPrecision,
    contextPrecisionType: hasGroundTruth ? 'ground-truth-precision' : 'entity-and-query-grounded-precision',
    contextRecall,
    faithfulness,
    answerRelevance,
    multiHopSourcesUsed: sources.filter((s) => s.hopDistance !== null && s.hopDistance > 0).length,
    timestamp: new Date().toISOString(),
  };
}

export async function runAblationBenchmark({
  store,
  embedText,
  queries = BENCHMARK_QUERIES,
  k = 3,
}) {
  const modes = [
    { key: 'chunk_vector', label: 'Vector Only (Chunk)' },
    { key: 'chunk_hybrid', label: 'Vector + BM25 RRF (Chunk)' },
    { key: 'graph_hybrid', label: 'Graph-RAG (Vector + BM25 + 2-Hop Cypher RRF)' },
  ];

  const summary = [];
  const perQuery = [];

  for (const m of modes) {
    let recallSum = 0;
    let precisionSum = 0;
    let mrrSum = 0;
    let ndcgSum = 0;
    let multiHopRecallSum = 0;
    let multiHopCount = 0;
    let fullBridgeHits = 0;

    for (const q of queries) {
      const res = await retrieveChunks({
        store,
        embedText,
        question: q.question,
        queryVariations: [q.question],
        mode: m.key,
        maxResults: k,
        maxHops: 2,
      });

      const retrievedIds = res.sources.map((s) => s.chunkId);
      const recall = computeContextRecallAtK(retrievedIds, q.relevantChunkIds, k);
      const precision = computeContextPrecisionAtK(retrievedIds, q.relevantChunkIds, k);
      const mrr = computeMRR(retrievedIds, q.relevantChunkIds);
      const ndcg = computeNDCGAtK(retrievedIds, q.relevantChunkIds, k);

      recallSum += recall;
      precisionSum += precision;
      mrrSum += mrr;
      ndcgSum += ndcg;

      if (q.type === 'multi-hop') {
        multiHopCount += 1;
        multiHopRecallSum += recall;
        if (recall === 1) fullBridgeHits += 1;
      }

      if (m.key === 'graph_hybrid') {
        perQuery.push({
          id: q.id,
          type: q.type,
          question: q.question,
          recallAtK: recall,
          precisionAtK: precision,
          mrr,
          ndcgAtK: ndcg,
          retrievedIds,
          relevantChunkIds: q.relevantChunkIds,
          seedEntities: res.seedEntities.map((e) => e.name),
        });
      }
    }

    const total = queries.length || 1;
    summary.push({
      mode: m.key,
      label: m.label,
      k,
      queryCount: queries.length,
      recallAtK: Number((recallSum / total).toFixed(4)),
      precisionAtK: Number((precisionSum / total).toFixed(4)),
      mrr: Number((mrrSum / total).toFixed(4)),
      ndcgAtK: Number((ndcgSum / total).toFixed(4)),
      multiHopRecallAtK: multiHopCount > 0 ? Number((multiHopRecallSum / multiHopCount).toFixed(4)) : 0,
      fullMultiHopBridges: `${fullBridgeHits}/${multiHopCount}`,
    });
  }

  return {
    k,
    queryCount: queries.length,
    singleHopCount: queries.filter((q) => q.type === 'single-hop').length,
    multiHopCount: queries.filter((q) => q.type === 'multi-hop').length,
    modes: summary,
    perQuery,
    evaluatedAt: new Date().toISOString(),
  };
}
