import React, { useState, useEffect, useCallback } from 'react';
import QueryStudio from './components/QueryStudio.jsx';
import IngestPanel from './components/IngestPanel.jsx';
import AnalyticsPanel from './components/AnalyticsPanel.jsx';
import {
  GraphLogoIcon,
  SearchIcon,
  UploadIcon,
  ChartIcon,
  SunIcon,
  MoonIcon,
} from './components/Icons.jsx';

function getInitialTheme() {
  try {
    const saved = window.localStorage.getItem('graphrag-theme');
    if (saved === 'light' || saved === 'dark') return saved;
  } catch {
    // ignore storage restrictions
  }
  return 'dark';
}

export default function App() {
  const [theme, setTheme] = useState(getInitialTheme);
  const [activeTab, setActiveTab] = useState('query');
  const [health, setHealth] = useState(null);

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme);
    try {
      window.localStorage.setItem('graphrag-theme', theme);
    } catch {
      // ignore storage restrictions
    }
  }, [theme]);

  const refreshHealth = useCallback(async () => {
    try {
      const res = await fetch('/api/health');
      const data = await res.json();
      setHealth(data);
    } catch {
      setHealth({ status: 'DEGRADED', runtimeMode: 'offline' });
    }
  }, []);

  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const res = await fetch('/api/health');
        const data = await res.json();
        if (active) setHealth(data);
      } catch {
        if (active) setHealth({ status: 'DEGRADED', runtimeMode: 'offline' });
      }
    })();
    return () => {
      active = false;
    };
  }, []);

  const isHealthy = health?.status === 'OK';
  const modeLabel =
    health?.runtimeMode === 'live-neo4j-gemini'
      ? `Neo4j Live + ${health?.llm?.generationModel || 'Gemini'}`
      : 'Deterministic Graph-RAG Demo';

  return (
    <div className="studio-shell">
      <header className="topbar">
        <div className="brand-group">
          <div className="brand-mark">
            <GraphLogoIcon size={21} />
          </div>
          <div>
            <h1 className="brand-title">Neo4j Graph-RAG Studio</h1>
            <p className="brand-subtitle">
              Entity-relation PDF knowledge graph, parameterized Cypher traversal, and hybrid RRF retrieval
            </p>
          </div>
        </div>

        <div className="topbar-controls">
          <div className="status-pill" title={health?.graphDatabase?.status || 'Checking backend'}>
            <span className={`status-dot ${isHealthy ? '' : 'degraded'}`} />
            <span>{health ? modeLabel : 'Connecting...'}</span>
          </div>

          <button
            type="button"
            className="theme-toggle"
            onClick={() => setTheme((prev) => (prev === 'dark' ? 'light' : 'dark'))}
            aria-label={`Switch to ${theme === 'dark' ? 'Light' : 'Dark'} mode`}
          >
            {theme === 'dark' ? <SunIcon /> : <MoonIcon />}
            <span>{theme === 'dark' ? 'Light' : 'Dark'}</span>
          </button>
        </div>
      </header>

      <nav className="nav-tabs" aria-label="Studio sections">
        <button
          type="button"
          className={`nav-tab ${activeTab === 'query' ? 'active' : ''}`}
          onClick={() => setActiveTab('query')}
        >
          <SearchIcon size={15} />
          Query & Citation Graph
        </button>
        <button
          type="button"
          className={`nav-tab ${activeTab === 'ingest' ? 'active' : ''}`}
          onClick={() => setActiveTab('ingest')}
        >
          <UploadIcon size={15} />
          Ingest & Corpus
        </button>
        <button
          type="button"
          className={`nav-tab ${activeTab === 'analytics' ? 'active' : ''}`}
          onClick={() => setActiveTab('analytics')}
        >
          <ChartIcon size={15} />
          Ablation & Telemetry
        </button>
      </nav>

      <main>
        {activeTab === 'query' && <QueryStudio onQueryComplete={refreshHealth} />}
        {activeTab === 'ingest' && <IngestPanel onIngestSuccess={refreshHealth} />}
        {activeTab === 'analytics' && <AnalyticsPanel />}
      </main>
    </div>
  );
}
