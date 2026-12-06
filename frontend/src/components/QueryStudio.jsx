import React, { useState, useEffect, useCallback, useRef } from 'react';
import CitationGraph from './CitationGraph.jsx';
import { SearchIcon, CodeIcon, GraphLogoIcon } from './Icons.jsx';

const DEFAULT_QUESTION = 'How does Meridian Fabric audit recovery actions triggered for Incident INC-412?';

const PRESET_QUERIES = [
  {
    label: '2-Hop Audit Bridge',
    question: 'How does Meridian Fabric audit recovery actions triggered for Incident INC-412?',
  },
  {
    label: '2-Hop Telemetry Bridge',
    question: 'How does Redis Cluster saturation reach the same monitoring plane as Shard-7 Memory Pressure?',
  },
  {
    label: '2-Hop Ingress to SLA',
    question: 'How does Atlas Gateway connect downstream to Helios Router and P99 Latency SLA?',
  },
  {
    label: '1-Hop KV-Cache Runtime',
    question: 'What engine executes quantized transformer graphs for TensorCore Scheduler?',
  },
];

export default function QueryStudio({ onQueryComplete }) {
  const [question, setQuestion] = useState(DEFAULT_QUESTION);
  const [mode, setMode] = useState('graph_hybrid');
  const [maxHops, setMaxHops] = useState(2);
  const [maxResults, setMaxResults] = useState(4);
  const [showCypher, setShowCypher] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);
  const [result, setResult] = useState(null);
  const didInitRef = useRef(false);

  const executeQuery = useCallback(
    async (qText, opts = {}) => {
      const trimmed = String(qText || '').trim();
      if (trimmed.length < 3) return;
      const runMode = opts.mode ?? mode;
      const runHops = opts.maxHops ?? maxHops;
      const runMax = opts.maxResults ?? maxResults;

      setLoading(true);
      setError(null);

      try {
        const res = await fetch('/api/query', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            question: trimmed,
            mode: runMode,
            maxHops: runHops,
            maxResults: runMax,
            includeMetadata: true,
          }),
        });
        const data = await res.json();
        if (!res.ok) {
          throw new Error(data.error || `Request failed with HTTP ${res.status}`);
        }
        setResult(data);
        if (onQueryComplete) onQueryComplete();
      } catch (err) {
        setError(err.message || 'Query execution failed');
      } finally {
        setLoading(false);
      }
    },
    [mode, maxHops, maxResults, onQueryComplete]
  );

  useEffect(() => {
    if (!didInitRef.current) {
      didInitRef.current = true;
      executeQuery(DEFAULT_QUESTION, { mode: 'graph_hybrid', maxHops: 2, maxResults: 4 });
    }
  }, [executeQuery]);

  const handleSubmit = (e) => {
    e.preventDefault();
    executeQuery(question);
  };

  return (
    <div>
      <section className="panel query-composer" aria-label="Knowledge Graph Query Composer">
        <div className="panel-header">
          <h2 className="panel-title">
            <SearchIcon />
            Multi-Hop Knowledge Graph Query
          </h2>
          <span className="panel-meta">
            Entity extraction + parameterized Cypher traversal + 3-way RRF
          </span>
        </div>

        <form onSubmit={handleSubmit}>
          <div className="query-form-row">
            <input
              type="text"
              className="text-input"
              aria-label="Ask a question over indexed PDFs"
              placeholder="Ask a multi-hop question across your PDF knowledge graph..."
              value={question}
              onChange={(e) => setQuestion(e.target.value)}
              disabled={loading}
            />
            <button
              type="submit"
              className="btn-primary"
              disabled={loading || question.trim().length < 3}
            >
              <SearchIcon size={15} />
              {loading ? 'Traversing...' : 'Run Graph-RAG'}
            </button>
          </div>

          <div className="controls-bar">
            <label className="control-field">
              Retrieval Mode
              <select
                className="select-input"
                value={mode}
                onChange={(e) => {
                  const next = e.target.value;
                  setMode(next);
                  if (question.trim().length >= 3) {
                    executeQuery(question, { mode: next });
                  }
                }}
                disabled={loading}
              >
                <option value="graph_hybrid">Graph-RAG (2-Hop Cypher RRF)</option>
                <option value="chunk_hybrid">Chunk Hybrid (Vector + BM25)</option>
                <option value="chunk_vector">Chunk Vector Only</option>
              </select>
            </label>

            <label className="control-field">
              Cypher Hops
              <select
                className="select-input"
                value={maxHops}
                onChange={(e) => {
                  const next = Number(e.target.value);
                  setMaxHops(next);
                  if (question.trim().length >= 3) {
                    executeQuery(question, { maxHops: next });
                  }
                }}
                disabled={loading || mode !== 'graph_hybrid'}
              >
                <option value={1}>1-Hop Neighbors</option>
                <option value={2}>2-Hop Bridges</option>
              </select>
            </label>

            <label className="control-field">
              Top-K
              <select
                className="select-input"
                value={maxResults}
                onChange={(e) => {
                  const next = Number(e.target.value);
                  setMaxResults(next);
                  if (question.trim().length >= 3) {
                    executeQuery(question, { maxResults: next });
                  }
                }}
                disabled={loading}
              >
                <option value={3}>3 Chunks</option>
                <option value={4}>4 Chunks</option>
                <option value={6}>6 Chunks</option>
              </select>
            </label>
          </div>
        </form>

        <div className="sample-strip">
          <span className="sample-label">Presets:</span>
          {PRESET_QUERIES.map((preset) => (
            <button
              key={preset.label}
              type="button"
              className="sample-chip"
              onClick={() => {
                setQuestion(preset.question);
                executeQuery(preset.question);
              }}
              disabled={loading}
            >
              {preset.label}
            </button>
          ))}
        </div>

        {error && (
          <div className="banner error" role="alert">
            {error}
          </div>
        )}
      </section>

      {result && (
        <div className="studio-grid">
          <div className="stack-col">
            <section className="panel" aria-label="Grounded Answer and Evaluation">
              <div className="panel-header">
                <h2 className="panel-title">Grounded Synthesis</h2>
                <div className="score-row">
                  <span className="badge copper">{result.retrievalMethod}</span>
                  <span className="badge">{result.responseTimeMs} ms</span>
                  {result.cached && <span className="badge verdigris">Cached</span>}
                </div>
              </div>

              <p className="answer-prose">{result.answer}</p>

              <div className="metric-strip">
                <div className="metric-tile">
                  <div className="metric-label">Context Precision</div>
                  <div className="metric-value accent">
                    {(result.evaluation.contextPrecision * 100).toFixed(0)}%
                  </div>
                </div>
                <div className="metric-tile">
                  <div className="metric-label">Faithfulness</div>
                  <div className="metric-value">
                    {(result.evaluation.faithfulness * 100).toFixed(0)}%
                  </div>
                </div>
                <div className="metric-tile">
                  <div className="metric-label">Answer Relevance</div>
                  <div className="metric-value">
                    {(result.evaluation.answerRelevance * 100).toFixed(0)}%
                  </div>
                </div>
                <div className="metric-tile">
                  <div className="metric-label">
                    {result.evaluation.contextRecall !== null ? 'Context Recall' : 'Multi-Hop Hits'}
                  </div>
                  <div className="metric-value">
                    {result.evaluation.contextRecall !== null
                      ? `${(result.evaluation.contextRecall * 100).toFixed(0)}%`
                      : result.evaluation.multiHopSourcesUsed}
                  </div>
                </div>
              </div>

              {result.seedEntities && result.seedEntities.length > 0 && (
                <div className="seed-row">
                  <span className="sample-label" style={{ alignSelf: 'center' }}>
                    Seed Entities:
                  </span>
                  {result.seedEntities.map((ent) => (
                    <span key={ent.id} className="badge copper">
                      {ent.name} ({ent.type})
                    </span>
                  ))}
                </div>
              )}

              <button
                type="button"
                className="btn-secondary"
                onClick={() => setShowCypher((prev) => !prev)}
                aria-expanded={showCypher}
              >
                <CodeIcon size={14} />
                {showCypher ? 'Hide Parameterized Cypher' : 'Inspect Parameterized Cypher'}
              </button>

              {showCypher && result.cypherPreview && (
                <div className="cypher-box mono">
                  <pre>{result.cypherPreview.statement}</pre>
                  <div style={{ marginTop: 8, color: 'var(--ink-muted)' }}>
                    Params: {JSON.stringify(result.cypherPreview.params)}
                  </div>
                </div>
              )}
            </section>

            <section className="panel" aria-label="Ranked Evidence Chunks">
              <div className="panel-header">
                <h2 className="panel-title">Ranked Evidence Chunks ({result.sources.length})</h2>
                <span className="panel-meta">Transparent RRF + Graph + Vector + BM25 signals</span>
              </div>

              <div className="source-list">
                {result.sources.map((src, idx) => (
                  <article key={src.chunkId} className="source-card">
                    <div className="source-head">
                      <span className="source-doc">
                        #{idx + 1} {src.docTitle} (Chunk {src.chunkIndex + 1})
                      </span>
                      <div className="score-row">
                        <span className="badge copper">RRF {src.rrfScore.toFixed(4)}</span>
                        <span className="badge verdigris">
                          Graph {src.graphScore.toFixed(2)}
                          {src.hopDistance !== null ? ` (${src.hopDistance}h)` : ''}
                        </span>
                        <span className="badge slate">Vec {src.vectorScore.toFixed(2)}</span>
                        <span className="badge">BM25 {src.bm25Score.toFixed(2)}</span>
                      </div>
                    </div>
                    <p className="source-body">{src.content}</p>
                    {src.matchedEntities && src.matchedEntities.length > 0 && (
                      <div className="score-row">
                        {src.matchedEntities.map((entName) => (
                          <span key={entName} className="badge">
                            {entName}
                          </span>
                        ))}
                      </div>
                    )}
                  </article>
                ))}
              </div>
            </section>
          </div>

          <div className="stack-col">
            <section className="panel" aria-label="Interactive Citation Knowledge Graph">
              <div className="panel-header">
                <h2 className="panel-title">
                  <GraphLogoIcon size={17} />
                  Entity-Relation Citation Graph
                </h2>
                <span className="panel-meta">Click any node to inspect edges</span>
              </div>

              <CitationGraph subgraph={result.subgraph} />

              {result.graphPaths && result.graphPaths.filter((p) => p.hops > 0).length > 0 && (
                <div style={{ marginTop: 14 }}>
                  <div className="sample-label" style={{ marginBottom: 6 }}>
                    Traversed Relationship Paths
                  </div>
                  <ul className="path-list">
                    {result.graphPaths
                      .filter((p) => p.hops > 0)
                      .slice(0, 6)
                      .map((p, idx) => (
                        <li key={`${p.source}-${p.target}-${idx}`} className="path-item mono">
                          {p.source} {'-[ '}
                          <strong>{p.predicates.join(' -> ')}</strong>
                          {' ]-> '} {p.target} ({p.hops}-hop)
                        </li>
                      ))}
                  </ul>
                </div>
              )}
            </section>
          </div>
        </div>
      )}
    </div>
  );
}
