import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '../..');

const TEXT_EXTENSIONS = new Set([
  '.js', '.jsx', '.mjs', '.cjs', '.json', '.md', '.yml', '.yaml',
  '.css', '.html', '.txt', '.example',
]);

function walkProjectFiles(dir, results = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === '.git' || entry.name === 'node_modules' || entry.name === 'dist' || entry.name === 'build') {
      continue;
    }
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walkProjectFiles(full, results);
    } else {
      results.push(full);
    }
  }
  return results;
}

test('Repository hygiene: canonical MIT license, zero bloat, zero em dashes, zero alerts, zero PII/paths', () => {
  // 1. Canonical MIT LICENSE
  const licensePath = path.join(REPO_ROOT, 'LICENSE');
  assert.ok(fs.existsSync(licensePath), 'LICENSE must exist');
  const licenseText = fs.readFileSync(licensePath, 'utf8');
  assert.ok(licenseText.startsWith('MIT License\n'), 'LICENSE must start with canonical MIT License header');
  assert.ok(licenseText.includes('Permission is hereby granted, free of charge'));

  // 2. Prohibited legacy directories/files absent
  for (const forbidden of ['Step1.md', 'Step2.md', 'Step3.md', 'Step4.md', 'backend/logs', 'backend/uploads']) {
    assert.ok(!fs.existsSync(path.join(REPO_ROOT, forbidden)), `${forbidden} must not exist in repository`);
  }

  // 3. Scan source, docs, and workflows
  const files = walkProjectFiles(REPO_ROOT);
  const emDashHits = [];
  const personalPathHits = [];
  const alertHits = [];
  const legacyPhaseHits = [];

  for (const fullPath of files) {
    const rel = path.relative(REPO_ROOT, fullPath);
    if (rel.endsWith('package-lock.json')) continue;
    const ext = path.extname(fullPath).toLowerCase();
    const base = path.basename(fullPath);
    if (!TEXT_EXTENSIONS.has(ext) && base !== 'Dockerfile' && base !== 'LICENSE') continue;

    const content = fs.readFileSync(fullPath, 'utf8');

    if (content.includes('\u2014')) {
      emDashHits.push(rel);
    }
    if (
      rel !== 'backend/test/hygiene.test.js' &&
      (/D:\\Aman/i.test(content) || /\/Users\/aman\//i.test(content) || /AIza[0-9A-Za-z_-]{30,}/.test(content))
    ) {
      personalPathHits.push(rel);
    }
    if (rel.startsWith('frontend/src/') && /\b(?:window\.)?alert\s*\(/.test(content)) {
      alertHits.push(rel);
    }
    if (
      rel !== 'backend/test/hygiene.test.js' &&
      /\bPhase\s+[45]\b/.test(content)
    ) {
      legacyPhaseHits.push(rel);
    }
  }

  assert.deepEqual(emDashHits, [], `Found em dashes (U+2014) in: ${emDashHits.join(', ')}`);
  assert.deepEqual(personalPathHits, [], `Found personal paths or secrets in: ${personalPathHits.join(', ')}`);
  assert.deepEqual(alertHits, [], `Found window.alert() in: ${alertHits.join(', ')}`);
  assert.deepEqual(legacyPhaseHits, [], `Found leftover Phase 4/5 dev strings in: ${legacyPhaseHits.join(', ')}`);
});

test('CI workflow enforces least-privilege permissions, concurrency, timeout, and 40-hex SHA-pinned actions', () => {
  const ciPath = path.join(REPO_ROOT, '.github/workflows/ci.yml');
  if (!fs.existsSync(ciPath)) {
    assert.fail('.github/workflows/ci.yml must exist');
  }
  const ci = fs.readFileSync(ciPath, 'utf8');
  assert.ok(/permissions:\s*\n\s+contents:\s*read/.test(ci), 'CI must declare permissions: contents: read');
  assert.ok(ci.includes('concurrency:'), 'CI must declare concurrency cancellation');
  assert.ok(ci.includes('timeout-minutes:'), 'CI must declare timeout-minutes');
  assert.ok(ci.includes('persist-credentials: false'), 'CI checkout must set persist-credentials: false');

  const usesMatches = [...ci.matchAll(/uses:\s*([^\s#]+)/g)].map((m) => m[1]);
  assert.ok(usesMatches.length >= 2, 'CI must pin third-party actions');
  for (const actionRef of usesMatches) {
    assert.match(actionRef, /@[0-9a-f]{40}$/, `Action ${actionRef} must be pinned to a 40-hex commit SHA`);
  }
});
