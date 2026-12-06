import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp } from './src/app.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT) || 5000;
const HOST = process.env.HOST || '127.0.0.1';
const distPath = path.resolve(__dirname, '../frontend/dist');
const serveStaticDir =
  process.env.SERVE_FRONTEND === 'false'
    ? null
    : fs.existsSync(distPath)
      ? distPath
      : null;

const { app, store, llm } = await createApp({ serveStaticDir });

const server = app.listen(PORT, HOST, () => {
  const modeLabel =
    store.mode === 'neo4j-live' && llm.live
      ? `Live Neo4j + Gemini (${llm.generationModelName})`
      : 'Deterministic In-Memory Graph-RAG Demo Mode';
  console.log(`Neo4j Graph-RAG server listening on http://${HOST}:${PORT} [${modeLabel}]`);
});

async function shutdown(signal) {
  console.log(`Received ${signal}, shutting down cleanly...`);
  server.close(async () => {
    await store.close();
    process.exit(0);
  });
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
