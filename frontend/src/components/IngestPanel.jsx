import React, { useState, useEffect, useCallback, useRef } from 'react';
import CitationGraph from './CitationGraph.jsx';
import { UploadIcon, GraphLogoIcon } from './Icons.jsx';

export default function IngestPanel({ onIngestSuccess }) {
  const [documents, setDocuments] = useState([]);
  const [graphOverview, setGraphOverview] = useState({ nodes: [], edges: [] });
  const [dragging, setDragging] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [statusBanner, setStatusBanner] = useState(null);
  const fileInputRef = useRef(null);

  const loadCorpus = useCallback(async () => {
    try {
      const [docsRes, graphRes] = await Promise.all([fetch('/api/documents'), fetch('/api/graph')]);
      if (docsRes.ok) {
        const d = await docsRes.json();
        setDocuments(d.documents || []);
      }
      if (graphRes.ok) {
        const g = await graphRes.json();
        setGraphOverview(g);
      }
    } catch {
      setStatusBanner({ type: 'error', text: 'Unable to load indexed documents from backend.' });
    }
  }, []);

  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const [docsRes, graphRes] = await Promise.all([fetch('/api/documents'), fetch('/api/graph')]);
        if (active && docsRes.ok) {
          const d = await docsRes.json();
          setDocuments(d.documents || []);
        }
        if (active && graphRes.ok) {
          const g = await graphRes.json();
          setGraphOverview(g);
        }
      } catch {
        if (active) {
          setStatusBanner({ type: 'error', text: 'Unable to load indexed documents from backend.' });
        }
      }
    })();
    return () => {
      active = false;
    };
  }, []);

  const uploadFile = async (file) => {
    if (!file) return;
    if (!file.name.toLowerCase().endsWith('.pdf') && file.type !== 'application/pdf') {
      setStatusBanner({ type: 'error', text: 'Only PDF documents (.pdf) are supported.' });
      return;
    }

    setUploading(true);
    setStatusBanner({ type: 'info', text: `Extracting chunks, entities, and relations from ${file.name}...` });

    const formData = new FormData();
    formData.append('pdf', file);

    try {
      const res = await fetch('/api/upload', {
        method: 'POST',
        body: formData,
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || `Upload failed with HTTP ${res.status}`);
      }
      setStatusBanner({
        type: 'success',
        text: `Indexed ${data.title}: ${data.chunksProcessed} chunks, ${data.entitiesExtracted} entities, ${data.relationsExtracted} RELATED_TO edges (${data.processingTimeMs} ms).`,
      });
      await loadCorpus();
      if (onIngestSuccess) onIngestSuccess();
    } catch (err) {
      setStatusBanner({ type: 'error', text: err.message || 'PDF ingestion failed.' });
    } finally {
      setUploading(false);
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  return (
    <div className="studio-grid">
      <div className="stack-col">
        <section className="panel" aria-label="PDF Knowledge Graph Ingestion">
          <div className="panel-header">
            <h2 className="panel-title">
              <UploadIcon />
              Ingest PDF into Knowledge Graph
            </h2>
            <span className="panel-meta">Max 10 MB, %PDF- magic verified in memory</span>
          </div>

          <div
            className={`dropzone ${dragging ? 'dragging' : ''}`}
            role="button"
            tabIndex={0}
            aria-label="Upload PDF file"
            onClick={() => fileInputRef.current?.click()}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                fileInputRef.current?.click();
              }
            }}
            onDragOver={(e) => {
              e.preventDefault();
              setDragging(true);
            }}
            onDragLeave={() => setDragging(false)}
            onDrop={(e) => {
              e.preventDefault();
              setDragging(false);
              uploadFile(e.dataTransfer.files?.[0]);
            }}
          >
            <input
              ref={fileInputRef}
              type="file"
              accept="application/pdf,.pdf"
              style={{ display: 'none' }}
              onChange={(e) => uploadFile(e.target.files?.[0])}
              disabled={uploading}
            />
            <UploadIcon size={24} />
            <p style={{ margin: '10px 0 4px', fontWeight: 700 }}>
              {uploading ? 'Indexing PDF into Neo4j graph...' : 'Drop a PDF here or click to browse'}
            </p>
            <p style={{ margin: 0, fontSize: '0.82rem', color: 'var(--ink-muted)' }}>
              Extracts overlapping chunks, typed Entity nodes, and directed RELATED_TO edges.
            </p>
          </div>

          {statusBanner && (
            <div className={`banner ${statusBanner.type === 'success' ? 'success' : statusBanner.type === 'error' ? 'error' : ''}`} role="status">
              {statusBanner.text}
            </div>
          )}
        </section>

        <section className="panel" aria-label="Indexed Document Ledger">
          <div className="panel-header">
            <h2 className="panel-title">Indexed PDF Corpus ({documents.length})</h2>
            <span className="panel-meta">Document -&gt; Chunk -&gt; Entity nodes</span>
          </div>

          <div className="data-table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Document</th>
                  <th className="num">Pages</th>
                  <th className="num">Chunks</th>
                  <th className="num">Entities</th>
                </tr>
              </thead>
              <tbody>
                {documents.map((doc) => (
                  <tr key={doc.id}>
                    <td className="mono">{doc.title}</td>
                    <td className="num">{doc.pageCount}</td>
                    <td className="num">{doc.chunkCount}</td>
                    <td className="num">{doc.entityCount}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      </div>

      <div className="stack-col">
        <section className="panel" aria-label="Corpus Knowledge Graph Topology">
          <div className="panel-header">
            <h2 className="panel-title">
              <GraphLogoIcon size={17} />
              Corpus Entity-Relation Topology
            </h2>
            <span className="panel-meta">
              {graphOverview.nodes.length} entities, {graphOverview.edges.length} edges
            </span>
          </div>
          <CitationGraph
            subgraph={graphOverview}
            title="Full Corpus Entity-Relation Topology"
            height={420}
          />
        </section>
      </div>
    </div>
  );
}
