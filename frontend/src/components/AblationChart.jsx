import React from 'react';

const METRIC_KEYS = [
  { key: 'recallAtK', label: 'Recall@3' },
  { key: 'precisionAtK', label: 'Precision@3' },
  { key: 'mrr', label: 'MRR' },
  { key: 'ndcgAtK', label: 'NDCG@3' },
  { key: 'multiHopRecallAtK', label: 'Multi-Hop R@3' },
];

const SERIES_COLORS = [
  { mode: 'chunk_vector', label: 'Vector Only (Chunk)', fill: 'var(--slate-node)' },
  { mode: 'chunk_hybrid', label: 'Vector + BM25 RRF', fill: 'var(--border-strong)' },
  { mode: 'graph_hybrid', label: 'Graph-RAG (2-Hop Cypher RRF)', fill: 'var(--copper)' },
];

export default function AblationChart({ modes = [] }) {
  if (!modes || modes.length === 0) {
    return <div className="empty-state">Ablation metrics unavailable.</div>;
  }

  const byMode = new Map(modes.map((m) => [m.mode, m]));
  const width = 680;
  const height = 212;
  const pad = { top: 22, right: 20, bottom: 38, left: 46 };
  const plotW = width - pad.left - pad.right;
  const plotH = height - pad.top - pad.bottom;
  const groupW = plotW / METRIC_KEYS.length;
  const barW = Math.min(26, (groupW - 22) / SERIES_COLORS.length);

  return (
    <div>
      <div className="graph-frame">
        <svg
          className="graph-svg"
          viewBox={`0 0 ${width} ${height}`}
          role="img"
          aria-label="Retrieval ablation comparison chart across Vector Only, Hybrid Chunk RRF, and 2-Hop Graph-RAG RRF"
        >
          {[0, 0.25, 0.5, 0.75, 1.0].map((tick) => {
            const y = pad.top + plotH * (1 - tick);
            return (
              <g key={tick}>
                <line
                  x1={pad.left}
                  y1={y}
                  x2={width - pad.right}
                  y2={y}
                  stroke="var(--border)"
                  strokeWidth="1"
                  strokeDasharray={tick === 0 ? undefined : '3 3'}
                />
                <text
                  x={pad.left - 8}
                  y={y + 4}
                  textAnchor="end"
                  fontSize="10"
                  fill="var(--ink-muted)"
                >
                  {Math.round(tick * 100)}%
                </text>
              </g>
            );
          })}

          {METRIC_KEYS.map((metric, gIdx) => {
            const groupCenter = pad.left + gIdx * groupW + groupW / 2;
            const totalBarsW = SERIES_COLORS.length * barW + (SERIES_COLORS.length - 1) * 5;
            const startX = groupCenter - totalBarsW / 2;

            return (
              <g key={metric.key}>
                {SERIES_COLORS.map((series, sIdx) => {
                  const row = byMode.get(series.mode);
                  const val = row ? Number(row[metric.key]) || 0 : 0;
                  const barH = Math.max(2, val * plotH);
                  const x = startX + sIdx * (barW + 5);
                  const y = pad.top + plotH - barH;

                  return (
                    <g key={series.mode}>
                      <rect
                        x={x}
                        y={y}
                        width={barW}
                        height={barH}
                        rx={3}
                        fill={series.fill}
                      />
                      <text
                        x={x + barW / 2}
                        y={y - 5}
                        textAnchor="middle"
                        fontSize="9"
                        fontWeight={series.mode === 'graph_hybrid' ? '700' : '500'}
                        fill={series.mode === 'graph_hybrid' ? 'var(--copper)' : 'var(--ink-muted)'}
                      >
                        {Math.round(val * 100)}
                      </text>
                    </g>
                  );
                })}
                <text
                  x={groupCenter}
                  y={height - 18}
                  textAnchor="middle"
                  fontSize="10.5"
                  fontWeight="600"
                  fill="var(--ink-secondary)"
                >
                  {metric.label}
                </text>
              </g>
            );
          })}
        </svg>
      </div>

      <div className="graph-legend">
        {SERIES_COLORS.map((s) => (
          <span key={s.mode} className="legend-item">
            <span className="legend-swatch" style={{ background: s.fill, borderRadius: 3 }} />
            {s.label}
          </span>
        ))}
      </div>
    </div>
  );
}
