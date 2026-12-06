import test from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../src/app.js';

function buildMinimalPdfBuffer(textLine) {
  const safe = textLine.replace(/[()\\]/g, '');
  const stream = `BT\n/F1 12 Tf\n72 720 Td\n(${safe}) Tj\nET\n`;
  const objects = [
    '1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n',
    '2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n',
    '3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>\nendobj\n',
    `4 0 obj\n<< /Length ${Buffer.byteLength(stream, 'ascii')} >>\nstream\n${stream}endstream\nendobj\n`,
    '5 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n',
  ];

  let pdf = '%PDF-1.4\n';
  const offsets = [0];
  for (const obj of objects) {
    offsets.push(Buffer.byteLength(pdf, 'ascii'));
    pdf += obj;
  }
  const xrefPos = Buffer.byteLength(pdf, 'ascii');
  pdf += `xref\n0 ${objects.length + 1}\n`;
  pdf += '0000000000 65535 f \n';
  for (let i = 1; i < offsets.length; i++) {
    pdf += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  }
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefPos}\n%%EOF\n`;
  return Buffer.from(pdf, 'ascii');
}

async function startTestServer(options = {}) {
  const ctx = await createApp(options);
  return new Promise((resolve) => {
    const server = ctx.app.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({
        baseUrl: `http://127.0.0.1:${addr.port}`,
        close: async () => {
          await new Promise((r) => server.close(r));
          await ctx.store.close();
        },
      });
    });
  });
}

test('API health, security headers, query, caching, analytics, and PDF upload work end-to-end', async () => {
  const srv = await startTestServer({
    env: { NODE_ENV: 'test', ADMIN_API_KEY: 'super-secret-admin-key' },
    rateLimitMax: 100,
  });

  try {
    // 1. Health + Security Headers
    const healthRes = await fetch(`${srv.baseUrl}/api/health`);
    assert.equal(healthRes.status, 200);
    assert.ok(healthRes.headers.get('content-security-policy')?.includes("default-src 'self'"));
    assert.equal(healthRes.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(healthRes.headers.get('x-powered-by'), null);
    const health = await healthRes.json();
    assert.equal(health.status, 'OK');
    assert.equal(health.runtimeMode, 'deterministic-demo');

    // 2. Query validation errors
    const badRes = await fetch(`${srv.baseUrl}/api/query`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ question: 'hi' }),
    });
    assert.equal(badRes.status, 400);

    // 3. Real Graph-RAG query + cache hit
    const qBody = {
      question: 'How does Meridian Fabric audit recovery actions triggered for Incident INC-412?',
      mode: 'graph_hybrid',
      maxResults: 4,
      maxHops: 2,
    };
    const qRes1 = await fetch(`${srv.baseUrl}/api/query`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(qBody),
    });
    assert.equal(qRes1.status, 200);
    const qData1 = await qRes1.json();
    assert.equal(qData1.cached, false);
    assert.ok(qData1.sources.length === 4);
    assert.ok(qData1.evaluation.contextPrecision > 0);
    assert.ok(qData1.subgraph.nodes.length > 0);
    assert.ok(qData1.cypherPreview.statement.includes('$seedEntities'));

    const qRes2 = await fetch(`${srv.baseUrl}/api/query`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(qBody),
    });
    const qData2 = await qRes2.json();
    assert.equal(qData2.cached, true);

    // 4. Reject spoofed PDF missing %PDF- magic bytes
    const fakeForm = new FormData();
    fakeForm.append('pdf', new Blob(['not a pdf'], { type: 'application/pdf' }), 'spoof.pdf');
    const fakeUpload = await fetch(`${srv.baseUrl}/api/upload`, {
      method: 'POST',
      body: fakeForm,
    });
    assert.equal(fakeUpload.status, 400);

    // 5. Real PDF upload & graph extraction
    const pdfBuf = buildMinimalPdfBuffer(
      'Aurora Scheduler integrates with Quantum Cache to accelerate Meridian Fabric queries.'
    );
    const realForm = new FormData();
    realForm.append('pdf', new Blob([pdfBuf], { type: 'application/pdf' }), 'Aurora_Design.pdf');
    const upRes = await fetch(`${srv.baseUrl}/api/upload`, {
      method: 'POST',
      body: realForm,
    });
    assert.equal(upRes.status, 201);
    const upData = await upRes.json();
    assert.equal(upData.title, 'Aurora_Design.pdf');
    assert.ok(upData.chunksProcessed >= 1);
    assert.ok(upData.entitiesExtracted >= 2);
    assert.ok(upData.relationsExtracted >= 1);

    // 6. Protected admin cache clear: reject missing/invalid key, accept valid key
    const unauthClear = await fetch(`${srv.baseUrl}/api/admin/clear-cache`, { method: 'POST' });
    assert.equal(unauthClear.status, 401);

    const authClear = await fetch(`${srv.baseUrl}/api/admin/clear-cache`, {
      method: 'POST',
      headers: { 'x-admin-api-key': 'super-secret-admin-key' },
    });
    assert.equal(authClear.status, 200);

    // 7. Analytics + ablation endpoint
    const analyticsRes = await fetch(`${srv.baseUrl}/api/analytics`);
    assert.equal(analyticsRes.status, 200);
    const analytics = await analyticsRes.json();
    assert.ok(analytics.graph.totalDocs >= 5);
    assert.equal(analytics.ablation.modes.length, 3);
  } finally {
    await srv.close();
  }
});

test('Admin clear-cache fails closed (503) when ADMIN_API_KEY is unset and rate limiter enforces limits on /api/*', async () => {
  const srv = await startTestServer({
    env: { NODE_ENV: 'test' },
    rateLimitMax: 3,
  });

  try {
    const r1 = await fetch(`${srv.baseUrl}/api/admin/clear-cache`, { method: 'POST' });
    assert.equal(r1.status, 503);

    const r2 = await fetch(`${srv.baseUrl}/api/health`);
    assert.equal(r2.status, 200);

    const r3 = await fetch(`${srv.baseUrl}/api/health`);
    assert.equal(r3.status, 200);

    const r4 = await fetch(`${srv.baseUrl}/api/health`);
    assert.equal(r4.status, 429, '4th request must hit /api rate limiter');
  } finally {
    await srv.close();
  }
});
