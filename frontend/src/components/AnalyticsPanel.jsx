import React, { useState, useEffect, useCallback } from 'react';
import AblationChart from './AblationChart.jsx';
import { ChartIcon } from './Icons.jsx';

export default function AnalyticsPanel() {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [adminKey, setAdminKey] = useState('');
  const [adminStatus, setAdminStatus] = useState(null);
  const [clearing, setClearing] = useState(false);

  const loadAnalytics = useCallback(async () => {
    try {
      const res = await fetch('/api/analytics');
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const json = await res.json();
      setData(json);
      setError(null);
    } catch (err) {
      setError(err.message || 'Failed to load analytics');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const res = await fetch('/api/analytics');
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const json = await res.json();
        if (active) {
          setData(json);
          setError(null);
        }
      } catch (err) {
        if (active) setError(err.message || 'Failed to load analytics');
      } finally {
        if (active) setLoading(false);
      }
    })();
    return () => {
      active = false;
    };
  }, []);

  const handleClearCache = async (e) => {
    e.preventDefault();
    setClearing(true);
    setAdminStatus(null);
    try {
      const res = await fetch('/api/admin/clear-cache', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-admin-api-key': adminKey,
        },
      });
      const json = await res.json();
      if (!res.ok) {
        setAdminStatus({ type: 'error', text: json.error || `HTTP ${res.status}` });
      } else {
        setAdminStatus({ type: 'success', text: json.message || 'Cache cleared.' });
        setAdminKey('');
        await loadAnalytics();
      }
    } catch (err) {
      setAdminStatus({ type: 'error', text: err.message || 'Cache clear request failed.' });
    } finally {
      setClearing(false);
    }
  };

  if (loading) {
    return <div className="panel empty-state">Running ablation benchmark and loading graph telemetry...</div>;
  }

  if (error || !data) {
    return (
      <div className="panel">
        <div className="banner error" role="alert">
          Unable to load analytics: {error}
        </div>
      </div>
    );
  }

  const { graph, metrics, cacheStats, ablation } = data;

  return (
    <div className="stack-col">
      <div className="kpi-grid">
        <div className="metric-tile">
          <div className="metric-label">Knowledge Graph Nodes</div>
          <div className="metric-value">
            {graph.totalEntities} Entities / {graph.totalChunks} Chunks
          </div>
        </div>
        <div className="metric-tile">
          <div className="metric-label">Graph Relationships</div>
          <div className="metric-value accent">
            {graph.totalRelations} RELATED_TO / {graph.totalMentions} MENTIONS
          </div>
        </div>
        <div className="metric-tile">
          <div className="metric-label">Queries & Avg Latency</div>
          <div className="metric-value">
            {metrics.totalQueries} ({metrics.averageResponseTimeMs} ms)
          </div>
        </div>
        <div className="metric-tile">
          <div className="metric-label">Cache Hit / Faithfulness</div>
          <div className="metric-value">
            {(metrics.cacheHitRate * 100).toFixed(0)}% / {(metrics.averageFaithfulness * 100).toFixed(0)}%
          </div>
        </div>
      </div>

      <section className="panel" aria-label="Retrieval Ablation Benchmark">
        <div className="panel-header">
          <h2 className="panel-title">
            <ChartIcon />
            Empirical Retrieval Ablation (k={ablation.k}, n={ablation.queryCount}: {ablation.singleHopCount} Single-Hop, {ablation.multiHopCount} Multi-Hop)
          </h2>
          <span className="panel-meta">Measured live against committed labeled benchmark</span>
        </div>

        <AblationChart modes={ablation.modes} />

        <div className="data-table-wrap" style={{ marginTop: 16 }}>
          <table className="data-table">
            <thead>
              <tr>
                <th>Retrieval Pipeline</th>
                <th className="num">Recall@3</th>
                <th className="num">Precision@3</th>
                <th className="num">MRR</th>
                <th className="num">NDCG@3</th>
                <th className="num">Multi-Hop R@3</th>
                <th className="num">Full Bridges</th>
              </tr>
            </thead>
            <tbody>
              {ablation.modes.map((row) => (
                <tr key={row.mode}>
                  <td>
                    <strong>{row.label}</strong>
                  </td>
                  <td className="num">{(row.recallAtK * 100).toFixed(1)}%</td>
                  <td className="num">{(row.precisionAtK * 100).toFixed(1)}%</td>
                  <td className="num">{row.mrr.toFixed(3)}</td>
                  <td className="num">{row.ndcgAtK.toFixed(3)}</td>
                  <td className="num">{(row.multiHopRecallAtK * 100).toFixed(1)}%</td>
                  <td className="num">{row.fullMultiHopBridges}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <section className="panel" aria-label="Protected Cache Administration">
        <div className="panel-header">
          <h2 className="panel-title">Cache Controls (Protected Admin Endpoint)</h2>
          <span className="panel-meta">
            Keys: {cacheStats.keys} | Hits: {cacheStats.hits} | Misses: {cacheStats.misses}
          </span>
        </div>

        <form onSubmit={handleClearCache} className="admin-row">
          <input
            type="password"
            className="text-input"
            aria-label="Admin API Key"
            placeholder={
              data.adminClearEnabled
                ? 'Enter x-admin-api-key to clear cache'
                : 'Disabled (set ADMIN_API_KEY in backend env)'
            }
            value={adminKey}
            onChange={(e) => setAdminKey(e.target.value)}
            disabled={clearing}
          />
          <button type="submit" className="btn-secondary" disabled={clearing}>
            {clearing ? 'Clearing...' : 'Clear Query Cache'}
          </button>
        </form>

        {adminStatus && (
          <div
            className={`banner ${adminStatus.type === 'success' ? 'success' : 'error'}`}
            role="status"
          >
            {adminStatus.text}
          </div>
        )}
      </section>
    </div>
  );
}
