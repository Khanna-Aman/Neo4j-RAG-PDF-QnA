import { createGraphStore } from '../src/graphStore.js';
import { createLLMClient } from '../src/llmClient.js';
import { runAblationBenchmark } from '../src/evaluator.js';

const llm = createLLMClient({ env: {} });
const store = await createGraphStore({ env: {}, embedFn: llm.embedText, seedDemo: true });
const report = await runAblationBenchmark({ store, embedText: llm.embedText, k: 3 });

if (process.argv.includes('--json')) {
  console.log(JSON.stringify(report, null, 2));
} else {
  console.log(`Graph-RAG Retrieval Ablation (k=${report.k}, n=${report.queryCount}: ${report.singleHopCount} single-hop, ${report.multiHopCount} multi-hop)`);
  console.log('');
  console.log('| Mode | Recall@3 | Precision@3 | MRR | NDCG@3 | Multi-Hop Recall@3 | Full Multi-Hop Bridges |');
  console.log('|---|---:|---:|---:|---:|---:|---:|');
  for (const row of report.modes) {
    console.log(
      `| ${row.label} | ${(row.recallAtK * 100).toFixed(1)}% | ${(row.precisionAtK * 100).toFixed(1)}% | ${row.mrr.toFixed(3)} | ${row.ndcgAtK.toFixed(3)} | ${(row.multiHopRecallAtK * 100).toFixed(1)}% | ${row.fullMultiHopBridges} |`
    );
  }
  console.log('');
  const analytics = await store.getAnalytics();
  console.log('Graph Stats:', JSON.stringify(analytics));
}

await store.close();
