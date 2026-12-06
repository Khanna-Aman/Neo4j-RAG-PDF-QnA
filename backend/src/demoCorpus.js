export const DEMO_DOCUMENTS = [
  {
    id: 'doc_atlas_gateway',
    title: 'Atlas_Gateway_Architecture.pdf',
    pageCount: 4,
    uploadedAt: '2026-11-10T09:00:00.000Z',
    chunks: [
      {
        id: 'doc_atlas_gateway_chunk_0',
        chunkIndex: 0,
        content:
          'Atlas Gateway acts as the external edge ingress tier and routes incoming customer traffic through Envoy Proxy to regional inference pools. Atlas Gateway uses RateGuard Service to enforce per-tenant burst quotas before any request reaches GPU workers.',
      },
      {
        id: 'doc_atlas_gateway_chunk_1',
        chunkIndex: 1,
        content:
          'RateGuard Service relies on Redis Cluster to store sliding window counters powered by Token Bucket Algorithm. When Redis Cluster latency crosses 12 ms, RateGuard Service emits saturation alerts into Sentinel Telemetry.',
      },
      {
        id: 'doc_atlas_gateway_chunk_2',
        chunkIndex: 2,
        content:
          'Sentinel Telemetry monitors Envoy Proxy circuit breakers and streams structured health metrics to regional dashboards. Operations engineers inspect Sentinel Telemetry whenever edge rejection ratios rise above 0.5 percent.',
      },
    ],
  },
  {
    id: 'doc_helios_inference',
    title: 'Helios_Inference_Engine.pdf',
    pageCount: 5,
    uploadedAt: '2026-11-14T11:30:00.000Z',
    chunks: [
      {
        id: 'doc_helios_inference_chunk_0',
        chunkIndex: 0,
        content:
          'Helios Router receives verified requests from RateGuard Service and dispatches batched prompts to TensorCore Scheduler across A100 and H100 worker nodes. Helios Router enforces P99 Latency SLA targets of 420 ms for interactive queries.',
      },
      {
        id: 'doc_helios_inference_chunk_1',
        chunkIndex: 1,
        content:
          'TensorCore Scheduler uses Triton Runtime to execute quantized transformer graphs with paged attention blocks. Triton Runtime stores active attention states inside KV-Cache Pool to avoid recomputing shared prompt prefixes.',
      },
      {
        id: 'doc_helios_inference_chunk_2',
        chunkIndex: 2,
        content:
          'KV-Cache Pool tracks GPU HBM utilization per shard and exports eviction counters to Sentinel Telemetry. If prefix hit rates drop below 65 percent, TensorCore Scheduler throttles speculative decoding batches to protect P99 Latency SLA.',
      },
    ],
  },
  {
    id: 'doc_pulse_postmortem',
    title: 'Pulse_Incident_Postmortem_2026.pdf',
    pageCount: 3,
    uploadedAt: '2026-11-22T15:15:00.000Z',
    chunks: [
      {
        id: 'doc_pulse_postmortem_chunk_0',
        chunkIndex: 0,
        content:
          'Incident INC-412 began after a tokenizer hotfix triggered Shard-7 Memory Pressure inside KV-Cache Pool during peak Asia-Pacific traffic. Unbounded prefix keys filled 98 percent of shard HBM within four minutes.',
      },
      {
        id: 'doc_pulse_postmortem_chunk_1',
        chunkIndex: 1,
        content:
          'Shard-7 Memory Pressure caused cascade queue timeouts that breached P99 Latency SLA and tripped upstream health checks in Sentinel Telemetry. Automated watchers linked the spike directly to the canary release.',
      },
      {
        id: 'doc_pulse_postmortem_chunk_2',
        chunkIndex: 2,
        content:
          'Canary Rollback Pipeline mitigates Incident INC-412 by draining Shard-7 Memory Pressure, reverting the tokenizer image, and flushing stale KV-Cache Pool blocks. Recovery completed in 118 seconds with zero data loss.',
      },
    ],
  },
  {
    id: 'doc_meridian_storage',
    title: 'Meridian_Storage_Fabric.pdf',
    pageCount: 4,
    uploadedAt: '2026-11-29T18:45:00.000Z',
    chunks: [
      {
        id: 'doc_meridian_storage_chunk_0',
        chunkIndex: 0,
        content:
          'Meridian Fabric stores long-horizon document graphs inside Neo4j Aura Cluster alongside dense embeddings indexed by HNSW Vector Index. Each uploaded PDF yields typed Entity nodes linked through RELATED_TO predicates.',
      },
      {
        id: 'doc_meridian_storage_chunk_1',
        chunkIndex: 1,
        content:
          'Cypher Traversal Engine connects Neo4j Aura Cluster to HNSW Vector Index during multi-hop retrieval. Cypher Traversal Engine integrates with Triton Runtime when reranking candidate subgraphs for high-precision synthesis.',
      },
      {
        id: 'doc_meridian_storage_chunk_2',
        chunkIndex: 2,
        content:
          'Meridian Fabric audits deployment lineage by syncing Canary Rollback Pipeline events into Neo4j Aura Cluster. Postmortem reviewers query Cypher Traversal Engine to trace every service impacted by a rollback.',
      },
    ],
  },
];

// Ground-truth labeled evaluation benchmark spanning 1-hop and 2-hop cross-document queries
export const BENCHMARK_QUERIES = [
  {
    id: 'q1',
    type: 'single-hop',
    question: 'Which backend stores sliding window counters for RateGuard Service?',
    relevantChunkIds: ['doc_atlas_gateway_chunk_1'],
    expectedEntities: ['RateGuard Service', 'Redis Cluster', 'Token Bucket Algorithm'],
  },
  {
    id: 'q2',
    type: 'single-hop',
    question: 'What engine executes quantized transformer graphs for TensorCore Scheduler?',
    relevantChunkIds: ['doc_helios_inference_chunk_1'],
    expectedEntities: ['TensorCore Scheduler', 'Triton Runtime', 'KV-Cache Pool'],
  },
  {
    id: 'q3',
    type: 'single-hop',
    question: 'How does Canary Rollback Pipeline resolve Incident INC-412?',
    relevantChunkIds: ['doc_pulse_postmortem_chunk_2'],
    expectedEntities: ['Canary Rollback Pipeline', 'Incident INC-412', 'Shard-7 Memory Pressure'],
  },
  {
    id: 'q4',
    type: 'single-hop',
    question: 'Where does Meridian Fabric index dense document embeddings?',
    relevantChunkIds: ['doc_meridian_storage_chunk_0'],
    expectedEntities: ['Meridian Fabric', 'Neo4j Aura Cluster', 'HNSW Vector Index'],
  },
  {
    id: 'q5',
    type: 'multi-hop',
    question: 'How does Atlas Gateway connect downstream to Helios Router and P99 Latency SLA?',
    relevantChunkIds: ['doc_atlas_gateway_chunk_0', 'doc_helios_inference_chunk_0'],
    expectedEntities: ['Atlas Gateway', 'RateGuard Service', 'Helios Router', 'P99 Latency SLA'],
  },
  {
    id: 'q6',
    type: 'multi-hop',
    question: 'Which ingress component and quota layer sit upstream of TensorCore Scheduler?',
    relevantChunkIds: ['doc_atlas_gateway_chunk_0', 'doc_helios_inference_chunk_0'],
    expectedEntities: ['Atlas Gateway', 'RateGuard Service', 'Helios Router', 'TensorCore Scheduler'],
  },
  {
    id: 'q7',
    type: 'multi-hop',
    question: 'Trace how Triton Runtime memory storage connects to Incident INC-412.',
    relevantChunkIds: ['doc_helios_inference_chunk_1', 'doc_pulse_postmortem_chunk_0'],
    expectedEntities: ['Triton Runtime', 'KV-Cache Pool', 'Incident INC-412', 'Shard-7 Memory Pressure'],
  },
  {
    id: 'q8',
    type: 'multi-hop',
    question: 'How does Meridian Fabric audit recovery actions triggered for Incident INC-412?',
    relevantChunkIds: ['doc_meridian_storage_chunk_2', 'doc_pulse_postmortem_chunk_2'],
    expectedEntities: ['Meridian Fabric', 'Canary Rollback Pipeline', 'Incident INC-412', 'Neo4j Aura Cluster'],
  },
  {
    id: 'q9',
    type: 'multi-hop',
    question: 'How does Redis Cluster saturation reach the same monitoring plane as Shard-7 Memory Pressure?',
    relevantChunkIds: ['doc_atlas_gateway_chunk_1', 'doc_pulse_postmortem_chunk_1'],
    expectedEntities: ['Redis Cluster', 'Sentinel Telemetry', 'Shard-7 Memory Pressure'],
  },
  {
    id: 'q10',
    type: 'multi-hop',
    question: 'How does Cypher Traversal Engine connect to KV-Cache Pool through model execution?',
    relevantChunkIds: ['doc_meridian_storage_chunk_1', 'doc_helios_inference_chunk_1'],
    expectedEntities: ['Cypher Traversal Engine', 'Triton Runtime', 'KV-Cache Pool'],
  },
];
