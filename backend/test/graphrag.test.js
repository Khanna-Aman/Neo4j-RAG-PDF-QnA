import test from 'node:test';
import assert from 'node:assert/strict';

import {
  chunkText,
  buildCorpusStats,
  computeBM25,
  computeDeterministicEmbedding,
  cosineSimilarity,
} from '../src/textUtils.js';
import {
  extractGraphFromText,
  extractQueryEntities,
} from '../src/entityExtractor.js';
import * as cypher from '../src/cypherQueries.js';
import { createGraphStore } from '../src/graphStore.js';
import { createLLMClient } from '../src/llmClient.js';
import { retrieveChunks } from '../src/retrieval.js';
import {
  computeContextPrecisionAtK,
  computeContextRecallAtK,
  computeMRR,
  computeNDCGAtK,
  computeFaithfulness,
  evaluateQueryResponse,
  runAblationBenchmark,
} from '../src/evaluator.js';

test('chunkText splits long text with sentence awareness and overlap', () => {
  const sentences = Array.from(
    { length: 14 },
    (_, i) => `Sentence ${i + 1} describes Atlas Gateway routing metrics through Envoy Proxy cleanly.`
  ).join(' ');
  const chunks = chunkText(sentences, { maxChars: 240, overlapChars: 60 });
  assert.ok(chunks.length >= 3, `expected >=3 chunks, got ${chunks.length}`);
  assert.ok(chunks.every((c) => c.length <= 260));
});

test('Okapi BM25 uses token stats and produces strictly non-negative scores', () => {
  const docs = [
    'Atlas Gateway routes requests through Envoy Proxy to RateGuard Service.',
    'Redis Cluster stores counters using Token Bucket Algorithm.',
    'Canary Rollback Pipeline mitigates Incident INC-412 in two minutes.',
  ];
  const stats = buildCorpusStats(docs);
  const s1 = computeBM25('Redis Cluster Token Bucket', stats.tokenizedDocs[1], stats);
  const s0 = computeBM25('Redis Cluster Token Bucket', stats.tokenizedDocs[0], stats);
  assert.ok(s1 > 0, 'relevant chunk should have positive BM25');
  assert.equal(s0, 0, 'non-matching chunk should have zero BM25');
});

test('Deterministic embeddings are unit-normalized and capture lexical similarity', () => {
  const a = computeDeterministicEmbedding('Triton Runtime uses KV-Cache Pool for paged attention');
  const b = computeDeterministicEmbedding('KV-Cache Pool stores attention blocks for Triton Runtime');
  const c = computeDeterministicEmbedding('Canary Rollback Pipeline drains shard memory pressure');
  assert.equal(a.length, 128);
  assert.ok(cosineSimilarity(a, b) > cosineSimilarity(a, c));
  assert.ok(Math.abs(cosineSimilarity(a, a) - 1) < 1e-4);
});

test('Entity-relation extraction avoids substring ghosts and infers typed predicates', () => {
  const sample =
    'TensorCore Scheduler uses Triton Runtime to execute models. Canary Rollback Pipeline mitigates Incident INC-412 inside KV-Cache Pool.';
  const { entities, relations } = extractGraphFromText(sample, 'test_chunk');
  const names = entities.map((e) => e.name);

  assert.ok(names.includes('TensorCore Scheduler'));
  assert.ok(names.includes('Triton Runtime'));
  assert.ok(!names.includes('Triton'), 'should not create standalone substring ghost Triton');
  assert.ok(names.includes('Canary Rollback Pipeline'));
  assert.ok(names.includes('Incident INC-412'));
  assert.ok(names.includes('KV-Cache Pool'));

  const predicates = relations.map((r) => `${r.source}->${r.predicate}->${r.target}`);
  assert.ok(predicates.some((p) => p.includes('TensorCore Scheduler->USES->Triton Runtime')));
  assert.ok(predicates.some((p) => p.includes('Canary Rollback Pipeline->MITIGATES->Incident INC-412')));
});

test('Cypher templates are strictly parameterized and include full Graph-RAG schema', () => {
  const queries = [
    cypher.UPSERT_DOCUMENT,
    cypher.UPSERT_CHUNK,
    cypher.UPSERT_ENTITY_MENTION,
    cypher.UPSERT_ENTITY_RELATION,
    cypher.TRAVERSE_MULTIHOP_CHUNKS,
    cypher.GET_SUBGRAPH_FOR_CHUNKS,
  ];
  for (const q of queries) {
    assert.ok(!q.includes('${'), 'Cypher template must never use JS string interpolation');
    assert.ok(q.includes('$'), 'Cypher statement must use bound $parameters');
  }
  assert.match(cypher.UPSERT_ENTITY_MENTION, /\[m?:MENTIONS\]->\(e\)/);
  assert.match(cypher.UPSERT_ENTITY_RELATION, /\[r?:RELATED_TO/);
  assert.ok(cypher.TRAVERSE_MULTIHOP_CHUNKS.includes('RELATED_TO*1..2'));
});

test('Multi-hop Graph-RAG outperforms Chunk-Only baselines on committed benchmark', async () => {
  const llm = createLLMClient({ env: {} });
  const store = await createGraphStore({ env: {}, embedFn: llm.embedText, seedDemo: true });
  try {
    const report = await runAblationBenchmark({ store, embedText: llm.embedText, k: 3 });
    const vec = report.modes.find((m) => m.mode === 'chunk_vector');
    const hyb = report.modes.find((m) => m.mode === 'chunk_hybrid');
    const graph = report.modes.find((m) => m.mode === 'graph_hybrid');

    assert.ok(vec && hyb && graph);
    assert.ok(graph.recallAtK > vec.recallAtK, `Graph Recall@3 (${graph.recallAtK}) must beat Vector (${vec.recallAtK})`);
    assert.ok(graph.recallAtK > hyb.recallAtK, `Graph Recall@3 (${graph.recallAtK}) must beat Hybrid Chunk (${hyb.recallAtK})`);
    assert.ok(graph.multiHopRecallAtK > hyb.multiHopRecallAtK);
    assert.ok(graph.ndcgAtK > hyb.ndcgAtK);
    assert.ok(graph.precisionAtK > hyb.precisionAtK);

    // Verify multi-hop traversal populates real graph paths and subgraph
    const allEntities = await store.getAllEntities();
    const seeds = extractQueryEntities(
      'How does Meridian Fabric audit recovery actions triggered for Incident INC-412?',
      allEntities
    );
    assert.ok(seeds.length >= 2);

    const res = await retrieveChunks({
      store,
      embedText: llm.embedText,
      question: 'How does Meridian Fabric audit recovery actions triggered for Incident INC-412?',
      mode: 'graph_hybrid',
      maxResults: 4,
      maxHops: 2,
    });
    assert.ok(res.graphPaths.some((p) => p.hops >= 1));
    assert.ok(res.subgraph.edges.some((e) => e.type === 'RELATED_TO'));
    assert.ok(res.subgraph.edges.some((e) => e.type === 'MENTIONS'));
  } finally {
    await store.close();
  }
});

test('RAGEvaluator computes accurate non-zero precision, recall, MRR, NDCG, and faithfulness', () => {
  assert.equal(computeContextPrecisionAtK(['a', 'b', 'c'], ['a', 'c'], 3), Number((2 / 3).toFixed(4)));
  assert.equal(computeContextRecallAtK(['a', 'b', 'c'], ['a', 'c'], 3), 1);
  assert.equal(computeMRR(['x', 'a', 'c'], ['a', 'c']), 0.5);
  assert.ok(computeNDCGAtK(['a', 'c', 'x'], ['a', 'c'], 3) > 0.99);

  const chunks = [
    { chunkId: 'c1', content: 'Canary Rollback Pipeline mitigates Incident INC-412 by draining Shard-7 Memory Pressure.' },
  ];
  const answer = 'Canary Rollback Pipeline mitigates Incident INC-412 by draining Shard-7 Memory Pressure [Source 1].';
  assert.equal(computeFaithfulness(answer, chunks), 1);

  const evalRes = evaluateQueryResponse({
    question: 'How does Canary Rollback Pipeline mitigate Incident INC-412?',
    answer,
    sources: [{ ...chunks[0], graphScore: 2.1, hopDistance: 1 }],
    seedEntities: [{ name: 'Incident INC-412' }],
  });
  assert.ok(evalRes.contextPrecision > 0, 'contextPrecision must not be hardcoded zero');
  assert.ok(evalRes.faithfulness > 0.5);
  assert.ok(evalRes.answerRelevance > 0.5);
});
