import { buildCorpusStats, computeBM25, cosineSimilarity } from './textUtils.js';
import { extractQueryEntities } from './entityExtractor.js';
import { buildCypherPreview } from './cypherQueries.js';

export const RETRIEVAL_MODES = ['graph_hybrid', 'chunk_hybrid', 'chunk_vector'];

export function computeReciprocalRankFusion(rankings, { k = 60, weights = {} } = {}) {
  const fused = new Map();

  for (const [channel, rankedIds] of Object.entries(rankings)) {
    const weight = weights[channel] ?? 1.0;
    if (weight <= 0 || !Array.isArray(rankedIds)) continue;

    rankedIds.forEach((chunkId, idx) => {
      const rank = idx + 1;
      const contrib = weight / (k + rank);
      fused.set(chunkId, (fused.get(chunkId) || 0) + contrib);
    });
  }

  return fused;
}

export async function retrieveChunks({
  store,
  embedText,
  question,
  queryVariations = [question],
  mode = 'graph_hybrid',
  maxResults = 5,
  maxHops = 2,
}) {
  const safeMode = RETRIEVAL_MODES.includes(mode) ? mode : 'graph_hybrid';
  const allChunks = await store.getAllChunks();
  if (allChunks.length === 0) {
    return {
      mode: safeMode,
      seedEntities: [],
      sources: [],
      graphPaths: [],
      subgraph: { nodes: [], edges: [] },
      cypherPreview: buildCypherPreview([], maxHops),
    };
  }

  const allEntities = await store.getAllEntities();
  const seedEntities = extractQueryEntities(question, allEntities);
  const seedNorms = seedEntities.map((e) => e.normalizedName);

  // 1. Dense vector ranking (max cosine across query variations)
  const queryVectors = [];
  for (const variation of queryVariations) {
    queryVectors.push(await embedText(variation));
  }

  const vectorScores = new Map();
  for (const chunk of allChunks) {
    let bestSim = -1;
    for (const qVec of queryVectors) {
      const sim = cosineSimilarity(qVec, chunk.embedding);
      if (sim > bestSim) bestSim = sim;
    }
    vectorScores.set(chunk.id, Math.max(0, bestSim));
  }

  const vectorRankedIds = [...allChunks]
    .sort((a, b) => (vectorScores.get(b.id) || 0) - (vectorScores.get(a.id) || 0))
    .filter((c) => (vectorScores.get(c.id) || 0) > 0)
    .map((c) => c.id);

  // 2. Lexical Okapi BM25 ranking
  const corpusStats = buildCorpusStats(allChunks.map((c) => c.content));
  const bm25Scores = new Map();
  allChunks.forEach((chunk, idx) => {
    let bestBm25 = 0;
    for (const variation of queryVariations) {
      const score = computeBM25(variation, corpusStats.tokenizedDocs[idx], corpusStats);
      if (score > bestBm25) bestBm25 = score;
    }
    bm25Scores.set(chunk.id, bestBm25);
  });

  const bm25RankedIds = [...allChunks]
    .sort((a, b) => (bm25Scores.get(b.id) || 0) - (bm25Scores.get(a.id) || 0))
    .filter((c) => (bm25Scores.get(c.id) || 0) > 0)
    .map((c) => c.id);

  // 3. Multi-hop Neo4j Knowledge Graph traversal (only active in graph_hybrid)
  const graphResults = safeMode === 'graph_hybrid'
    ? await store.traverseMultiHop(seedNorms, { maxHops, limit: Math.max(12, maxResults * 3) })
    : [];

  const graphById = new Map(graphResults.map((row) => [row.chunkId, row]));
  const graphRankedIds = graphResults.map((row) => row.chunkId);

  // 4. Fuse rankings per selected retrieval mode
  let fusedScores;
  if (safeMode === 'chunk_vector') {
    fusedScores = new Map(allChunks.map((c) => [c.id, vectorScores.get(c.id) || 0]));
  } else if (safeMode === 'chunk_hybrid') {
    fusedScores = computeReciprocalRankFusion(
      { vector: vectorRankedIds, bm25: bm25RankedIds },
      { k: 60, weights: { vector: 1.0, bm25: 1.0 } }
    );
  } else {
    fusedScores = computeReciprocalRankFusion(
      { vector: vectorRankedIds, bm25: bm25RankedIds, graph: graphRankedIds },
      { k: 60, weights: { vector: 0.65, bm25: 0.65, graph: 1.5 } }
    );
  }

  const chunkById = new Map(allChunks.map((c) => [c.id, c]));
  const candidateIds = Array.from(
    new Set([...fusedScores.keys(), ...allChunks.map((c) => c.id)])
  );

  const ranked = candidateIds
    .map((id) => {
      const chunk = chunkById.get(id);
      const graphHit = graphById.get(id);
      return {
        chunkId: chunk.id,
        docId: chunk.docId,
        docTitle: chunk.docTitle,
        chunkIndex: chunk.chunkIndex,
        content: chunk.content,
        wordCount: chunk.wordCount,
        rrfScore: Number((fusedScores.get(id) || 0).toFixed(6)),
        vectorScore: Number((vectorScores.get(id) || 0).toFixed(4)),
        bm25Score: Number((bm25Scores.get(id) || 0).toFixed(4)),
        graphScore: Number((graphHit?.graphScore || 0).toFixed(4)),
        hopDistance: graphHit ? graphHit.hopDistance : null,
        matchedEntities: graphHit ? graphHit.matchedEntities : (chunk.entities || []).slice(0, 4),
        paths: graphHit ? graphHit.paths : [],
      };
    })
    .sort((a, b) => b.rrfScore - a.rrfScore || b.graphScore - a.graphScore || b.vectorScore - a.vectorScore)
    .slice(0, maxResults);

  const collectedPaths = [];
  const seenPathKeys = new Set();
  for (const item of ranked) {
    for (const p of item.paths) {
      const key = `${p.source}|${p.predicates.join('>')}|${p.target}`;
      if (!seenPathKeys.has(key)) {
        seenPathKeys.add(key);
        collectedPaths.push(p);
      }
    }
  }

  const subgraph = await store.getSubgraphForChunks(
    ranked.map((r) => r.chunkId),
    seedNorms
  );

  return {
    mode: safeMode,
    seedEntities: seedEntities.map((e) => ({
      id: e.id,
      name: e.name,
      normalizedName: e.normalizedName,
      type: e.type,
      confidence: e.matchConfidence,
    })),
    sources: ranked,
    graphPaths: collectedPaths.slice(0, 12),
    subgraph,
    cypherPreview: buildCypherPreview(seedNorms, maxHops),
  };
}
