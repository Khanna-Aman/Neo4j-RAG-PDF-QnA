const STOP_WORDS = new Set([
  'a', 'an', 'and', 'are', 'as', 'at', 'be', 'been', 'being', 'by', 'can',
  'could', 'did', 'do', 'does', 'for', 'from', 'had', 'has', 'have', 'how',
  'if', 'in', 'into', 'is', 'it', 'its', 'may', 'might', 'of', 'on', 'or',
  'our', 'should', 'so', 'such', 'than', 'that', 'the', 'their', 'them',
  'then', 'there', 'these', 'they', 'this', 'those', 'through', 'to', 'under',
  'was', 'we', 'were', 'what', 'when', 'where', 'which', 'who', 'why', 'will',
  'with', 'within', 'without', 'would', 'between', 'during', 'across', 'about',
  'after', 'before', 'over', 'each', 'only', 'also', 'both', 'more', 'most',
]);

export function normalizeWhitespace(text) {
  return String(text || '')
    .replace(/\r\n/g, '\n')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export function splitSentences(text) {
  const clean = normalizeWhitespace(text);
  if (!clean) return [];
  const raw = clean
    .split(/(?<=[.!?])\s+(?=[A-Z0-9([])|\n+/)
    .map((s) => s.trim())
    .filter(Boolean);
  return raw;
}

export function chunkText(text, options = {}) {
  const maxChars = options.maxChars ?? 650;
  const overlapChars = options.overlapChars ?? 120;
  const clean = normalizeWhitespace(text);
  if (!clean) return [];
  if (clean.length <= maxChars) return [clean];

  const sentences = splitSentences(clean);
  const chunks = [];
  let current = '';

  for (const sentence of sentences) {
    if (sentence.length > maxChars) {
      if (current.trim()) {
        chunks.push(current.trim());
        current = '';
      }
      for (let start = 0; start < sentence.length; start += Math.max(1, maxChars - overlapChars)) {
        const slice = sentence.slice(start, start + maxChars).trim();
        if (slice) chunks.push(slice);
      }
      continue;
    }

    const candidate = current ? `${current} ${sentence}` : sentence;
    if (candidate.length <= maxChars) {
      current = candidate;
    } else {
      if (current.trim()) chunks.push(current.trim());
      const overlap = current.slice(-overlapChars).trim();
      const overlapStart = overlap.indexOf(' ');
      const cleanOverlap = overlapStart > 0 ? overlap.slice(overlapStart + 1) : overlap;
      current = cleanOverlap ? `${cleanOverlap} ${sentence}` : sentence;
    }
  }

  if (current.trim()) {
    chunks.push(current.trim());
  }

  return chunks;
}

export function tokenize(text, options = {}) {
  const keepStopWords = options.keepStopWords ?? false;
  const matches = String(text || '')
    .toLowerCase()
    .match(/[a-z0-9]+(?:[-_.][a-z0-9]+)*/g);
  if (!matches) return [];
  const tokens = [];
  for (const raw of matches) {
    const token = raw.replace(/^[-_.]+|[-_.]+$/g, '');
    if (!token || token.length < 2) continue;
    if (!keepStopWords && STOP_WORDS.has(token)) continue;
    tokens.push(token);
  }
  return tokens;
}

export function buildCorpusStats(documents) {
  const tokenizedDocs = documents.map((doc) => tokenize(doc));
  const docCount = tokenizedDocs.length;
  const totalTokens = tokenizedDocs.reduce((sum, tokens) => sum + tokens.length, 0);
  const avgDocLength = docCount > 0 ? Math.max(1, totalTokens / docCount) : 1;
  const docFreq = new Map();

  for (const tokens of tokenizedDocs) {
    const unique = new Set(tokens);
    for (const term of unique) {
      docFreq.set(term, (docFreq.get(term) || 0) + 1);
    }
  }

  return {
    docCount,
    avgDocLength,
    docFreq,
    tokenizedDocs,
  };
}

export function computeBM25(query, docTokensOrText, corpusStats, options = {}) {
  const k1 = options.k1 ?? 1.2;
  const b = options.b ?? 0.75;
  const queryTokens = tokenize(query);
  const docTokens = Array.isArray(docTokensOrText)
    ? docTokensOrText
    : tokenize(docTokensOrText);

  if (queryTokens.length === 0 || docTokens.length === 0 || corpusStats.docCount === 0) {
    return 0;
  }

  const tfMap = new Map();
  for (const tok of docTokens) {
    tfMap.set(tok, (tfMap.get(tok) || 0) + 1);
  }

  let score = 0;
  const N = corpusStats.docCount;
  const avgdl = corpusStats.avgDocLength;

  for (const term of queryTokens) {
    const tf = tfMap.get(term) || 0;
    if (tf === 0) continue;
    const df = corpusStats.docFreq.get(term) || 0;
    // Non-negative Okapi BM25+ style IDF
    const idf = Math.log(1 + (N - df + 0.5) / (df + 0.5));
    const numerator = tf * (k1 + 1);
    const denominator = tf + k1 * (1 - b + b * (docTokens.length / avgdl));
    score += idf * (numerator / denominator);
  }

  return Number(score.toFixed(6));
}

function fnv1a32(str, seed = 2166136261) {
  let h = seed >>> 0;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h >>> 0;
}

export function computeDeterministicEmbedding(text, dims = 128) {
  const vec = new Array(dims).fill(0);
  const tokens = tokenize(text);
  if (tokens.length === 0) return vec;

  const addFeature = (feat, weight) => {
    const h1 = fnv1a32(feat, 2166136261);
    const h2 = fnv1a32(feat, 2166136261 ^ 0x9e3779b9);
    const idx = h1 % dims;
    const sign = (h2 & 1) === 0 ? 1 : -1;
    vec[idx] += sign * weight;
  };

  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i];
    addFeature(`w:${tok}`, 1.25);

    if (i + 1 < tokens.length) {
      addFeature(`b:${tok}_${tokens[i + 1]}`, 0.9);
    }

    if (tok.length >= 4) {
      const padded = `^${tok}$`;
      for (let j = 0; j <= padded.length - 4; j++) {
        addFeature(`c:${padded.slice(j, j + 4)}`, 0.35);
      }
    }
  }

  let normSq = 0;
  for (let i = 0; i < dims; i++) {
    normSq += vec[i] * vec[i];
  }
  const norm = Math.sqrt(normSq);
  if (norm === 0) return vec;
  return vec.map((v) => Number((v / norm).toFixed(6)));
}

export function cosineSimilarity(vecA, vecB) {
  if (!Array.isArray(vecA) || !Array.isArray(vecB) || vecA.length === 0 || vecA.length !== vecB.length) {
    return 0;
  }
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < vecA.length; i++) {
    const a = Number(vecA[i]) || 0;
    const b = Number(vecB[i]) || 0;
    dot += a * b;
    normA += a * a;
    normB += b * b;
  }
  if (normA === 0 || normB === 0) return 0;
  return Number((dot / (Math.sqrt(normA) * Math.sqrt(normB))).toFixed(6));
}
