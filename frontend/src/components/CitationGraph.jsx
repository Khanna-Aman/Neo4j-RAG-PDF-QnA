import React, { useMemo, useState } from 'react';

function formatNodeLabel(node) {
  const s = String(node.label || '');
  if (node.kind === 'Chunk') {
    const match = s.match(/^(.*?)\s*(#\d+)$/);
    if (match) {
      const base = match[1].replace(/_/g, ' ').replace(/\b\d{4}\b/g, '').trim();
      const shortBase = base.length > 15 ? `${base.slice(0, 14)}.` : base;
      return `${shortBase} ${match[2]}`;
    }
  }
  return s.length > 20 ? `${s.slice(0, 19)}...` : s;
}

export default function CitationGraph({ subgraph, title = 'Entity-Relation Citation Subgraph', height = 360 }) {
  const [selectedId, setSelectedId] = useState(null);

  const layout = useMemo(() => {
    const rawNodes = subgraph?.nodes || [];
    const rawEdges = subgraph?.edges || [];
    const width = 680;
    const h = height;

    const entityNodes = rawNodes.filter((n) => n.kind === 'Entity').slice(0, 14);
    const chunkNodes = rawNodes.filter((n) => n.kind === 'Chunk').slice(0, 6);

    const positioned = [];
    const posById = new Map();

    // Place chunk nodes cleanly across the top architectural rail when present
    if (chunkNodes.length > 0) {
      const marginX = 76;
      const span = Math.max(1, width - marginX * 2);
      chunkNodes.forEach((node, idx) => {
        const x =
          chunkNodes.length === 1
            ? width / 2
            : marginX + (span * idx) / (chunkNodes.length - 1);
        const y = 44;
        const item = { ...node, x, y, r: 15 };
        positioned.push(item);
        posById.set(node.id, item);
      });
    }

    // Arrange entity nodes on a clean elliptical ring below chunks (seeds highlighted prominently)
    const cx = width / 2;
    const cy = chunkNodes.length > 0 ? h * 0.62 : h * 0.5;
    const rx = Math.min(255, width * 0.39);
    const ry = chunkNodes.length > 0 ? Math.min(110, h * 0.29) : Math.min(130, h * 0.37);

    const sortedEntities = [...entityNodes].sort((a, b) => Number(Boolean(b.isSeed)) - Number(Boolean(a.isSeed)));
    sortedEntities.forEach((node, idx) => {
      const angle = -Math.PI / 2 + (2 * Math.PI * idx) / Math.max(1, sortedEntities.length);
      const x = cx + rx * Math.cos(angle);
      const y = cy + ry * Math.sin(angle);
      const item = { ...node, x, y, r: node.isSeed ? 17 : 13 };
      positioned.push(item);
      posById.set(node.id, item);
    });

    const visibleEdges = rawEdges.filter((e) => posById.has(e.source) && posById.has(e.target));

    return { width, height: h, nodes: positioned, posById, edges: visibleEdges };
  }, [subgraph, height]);

  const selectedNode = layout.nodes.find((n) => n.id === selectedId) || null;
  const connectedEdges = selectedNode
    ? layout.edges.filter((e) => e.source === selectedNode.id || e.target === selectedNode.id)
    : [];

  if (layout.nodes.length === 0) {
    return <div className="empty-state">Run a query or index a PDF to inspect extracted entity-relation paths.</div>;
  }

  return (
    <div>
      <div className="graph-frame">
        <svg
          className="graph-svg"
          viewBox={`0 0 ${layout.width} ${layout.height}`}
          role="img"
          aria-label={title}
        >
          <defs>
            <pattern id="studio-grid" width="28" height="28" patternUnits="userSpaceOnUse">
              <path d="M 28 0 L 0 0 0 28" fill="none" stroke="var(--graph-grid)" strokeWidth="0.7" />
            </pattern>
            <marker id="arrow-rel" viewBox="0 0 10 10" refX="19" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
              <path d="M 0 1.5 L 10 5 L 0 8.5 z" fill="var(--verdigris)" />
            </marker>
          </defs>

          <rect width={layout.width} height={layout.height} fill="url(#studio-grid)" />

          {layout.edges.map((edge, idx) => {
            const src = layout.posById.get(edge.source);
            const tgt = layout.posById.get(edge.target);
            if (!src || !tgt) return null;
            const isRel = edge.type === 'RELATED_TO';
            const highlighted =
              !selectedId || edge.source === selectedId || edge.target === selectedId;
            const mx = (src.x + tgt.x) / 2;
            const my = (src.y + tgt.y) / 2;

            return (
              <g key={`${edge.source}-${edge.target}-${edge.predicate}-${idx}`} opacity={highlighted ? 0.92 : 0.22}>
                <line
                  x1={src.x}
                  y1={src.y}
                  x2={tgt.x}
                  y2={tgt.y}
                  stroke={isRel ? 'var(--verdigris)' : 'var(--border-strong)'}
                  strokeWidth={isRel ? 1.8 : 1.1}
                  strokeDasharray={isRel ? undefined : '4 3'}
                  markerEnd={isRel ? 'url(#arrow-rel)' : undefined}
                />
                {isRel && edge.predicate && edge.predicate !== 'CO_MENTIONED' && (
                  <text
                    x={mx}
                    y={my - 4}
                    textAnchor="middle"
                    fontSize="8.5"
                    fontWeight="700"
                    fill="var(--ink-secondary)"
                    style={{
                      paintOrder: 'stroke',
                      stroke: 'var(--graph-bg)',
                      strokeWidth: 4,
                      strokeLinejoin: 'round',
                    }}
                  >
                    {edge.predicate}
                  </text>
                )}
              </g>
            );
          })}

          {layout.nodes.map((node) => {
            const isChunk = node.kind === 'Chunk';
            const isSeed = Boolean(node.isSeed);
            const isSelected = node.id === selectedId;
            const fill = isChunk
              ? 'var(--slate-node)'
              : isSeed
                ? 'var(--copper)'
                : 'var(--verdigris)';

            return (
              <g
                key={node.id}
                transform={`translate(${node.x}, ${node.y})`}
                onClick={() => setSelectedId(isSelected ? null : node.id)}
                style={{ cursor: 'pointer' }}
                role="button"
                tabIndex={0}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    setSelectedId(isSelected ? null : node.id);
                  }
                }}
              >
                {isSeed && (
                  <circle
                    r={node.r + 5}
                    fill="none"
                    stroke="var(--copper)"
                    strokeWidth="1.4"
                    strokeDasharray="3 2"
                    opacity="0.85"
                  />
                )}
                {isChunk ? (
                  <rect
                    x={-16}
                    y={-12}
                    width={32}
                    height={24}
                    rx={6}
                    fill={fill}
                    stroke={isSelected ? 'var(--ink)' : 'var(--bg-surface)'}
                    strokeWidth={isSelected ? 2.5 : 1.5}
                  />
                ) : (
                  <circle
                    r={node.r}
                    fill={fill}
                    stroke={isSelected ? 'var(--ink)' : 'var(--bg-surface)'}
                    strokeWidth={isSelected ? 2.5 : 1.5}
                  />
                )}
                <text
                  y={isChunk ? -17 : node.r + 13}
                  textAnchor="middle"
                  fontSize="10"
                  fontWeight={isSeed || isSelected ? '700' : '600'}
                  fill="var(--ink)"
                  style={{
                    paintOrder: 'stroke',
                    stroke: 'var(--graph-bg)',
                    strokeWidth: 3.5,
                    strokeLinejoin: 'round',
                  }}
                >
                  {formatNodeLabel(node)}
                </text>
              </g>
            );
          })}
        </svg>
      </div>

      <div className="graph-legend">
        <span className="legend-item">
          <span className="legend-swatch" style={{ background: 'var(--copper)' }} />
          Seed Entity (Query Match)
        </span>
        <span className="legend-item">
          <span className="legend-swatch" style={{ background: 'var(--verdigris)' }} />
          Traversed Entity (1-2 Hops)
        </span>
        <span className="legend-item">
          <span className="legend-swatch" style={{ background: 'var(--slate-node)', borderRadius: 3 }} />
          Retrieved Chunk
        </span>
      </div>

      {selectedNode && (
        <div className="node-inspector">
          <strong>{selectedNode.label}</strong> ({selectedNode.kind}
          {selectedNode.entityType ? ` / ${selectedNode.entityType}` : ''})
          {' : '}
          {connectedEdges.length} visible edge{connectedEdges.length === 1 ? '' : 's'}
          {connectedEdges.length > 0 && (
            <span>
              {' ('}
              {Array.from(new Set(connectedEdges.map((e) => e.predicate || e.type))).join(', ')}
              {')'}
            </span>
          )}
        </div>
      )}
    </div>
  );
}
