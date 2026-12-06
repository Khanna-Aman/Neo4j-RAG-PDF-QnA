import { splitSentences, tokenize } from './textUtils.js';

const ENTITY_STOP_STARTS = new Set([
  'The', 'This', 'That', 'These', 'Those', 'When', 'Where', 'While', 'During',
  'After', 'Before', 'Within', 'Across', 'Each', 'Every', 'Because', 'Although',
  'However', 'Therefore', 'Furthermore', 'Additionally', 'In', 'On', 'At', 'By',
  'For', 'From', 'With', 'Without', 'Under', 'Over', 'Into', 'Through', 'To',
  'All', 'Both', 'Only', 'Most', 'Some', 'Many', 'Such', 'Section', 'Figure',
  'Table', 'Page', 'Note', 'Summary', 'Overview', 'Conclusion', 'Introduction',
  'What', 'Which', 'How', 'Why', 'Who', 'Does', 'Can', 'Are', 'Was', 'Were',
  'If', 'As', 'An', 'A', 'It', 'Its', 'Our', 'We', 'They', 'Their',
]);

const SINGLE_TOKEN_WHITELIST = new Set([
  'Neo4j', 'Redis', 'Envoy', 'Triton', 'Gemini', 'Cypher', 'HNSW', 'BM25',
  'Kubernetes', 'Docker', 'PostgreSQL', 'Prometheus', 'Grafana', 'Kafka',
  'PyTorch', 'GraphQL', 'OpenTelemetry', 'gRPC', 'TLS', 'OAuth', 'CUDA',
]);

const PREDICATE_RULES = [
  { predicate: 'ROUTES_TO', pattern: /\b(routes?|forwards?|proxies|dispatches?|directs?)\b/i },
  { predicate: 'TRIGGERS', pattern: /\b(triggers?|initiates?|invokes?|activates?|causes?|caused|escalates?)\b/i },
  { predicate: 'MITIGATES', pattern: /\b(mitigates?|resolves?|prevents?|drains?|isolates?|recovers?|stabilizes?)\b/i },
  { predicate: 'FEEDS_INTO', pattern: /\b(feeds?|streams?|emits?|exports?|publishes?|reports?|sends?)\b/i },
  { predicate: 'STORES_IN', pattern: /\b(stores?|persists?|indexes?|caches?|writes?|materializes?)\b/i },
  { predicate: 'MONITORS', pattern: /\b(monitors?|tracks?|measures?|alerts?|observes?|audits?|inspects?)\b/i },
  { predicate: 'INTEGRATES_WITH', pattern: /\b(integrates?|connects?|coordinates?|syncs?|bridges?|links?)\b/i },
  { predicate: 'USES', pattern: /\b(uses?|relies|depends?|backed|powered|enforces?|executes?|queries?|runs?)\b/i },
];

export function normalizeEntityName(name) {
  return String(name || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
}

export function classifyEntityType(name) {
  const lower = name.toLowerCase();
  if (/\b(inc-\d+|incident|outage|pressure|spike|failure|fault)\b/.test(lower)) return 'INCIDENT';
  if (/\b(sla|latency|throughput|recall|precision|mrr|ndcg|budget|quota|p99|p95)\b/.test(lower)) return 'METRIC';
  if (/\b(algorithm|index|bm25|hnsw|rrf|bucket|traversal|cypher|vector)\b/.test(lower)) return 'ALGORITHM';
  if (/\b(cluster|pool|fabric|neo4j|redis|aura|shard|cache|storage|database)\b/.test(lower)) return 'INFRASTRUCTURE';
  if (/\b(model|gemini|llm|embedding|encoder|transformer|triton|tensorcore)\b/.test(lower)) return 'MODEL';
  if (/\b(gateway|proxy|service|router|pipeline|scheduler|telemetry|engine|runtime|sentinel|atlas|helios|meridian)\b/.test(lower)) {
    return 'SYSTEM';
  }
  return 'CONCEPT';
}

function cleanCandidateSpan(span) {
  const words = span.trim().split(/\s+/);
  while (words.length > 0 && ENTITY_STOP_STARTS.has(words[0])) {
    words.shift();
  }
  while (words.length > 0 && ['Of', 'The', 'And', 'For', 'In', 'On', 'To'].includes(words[words.length - 1])) {
    words.pop();
  }
  return words.join(' ').trim();
}

export function extractEntitiesFromSentence(sentence) {
  const found = new Map();

  const register = (rawName, position) => {
    const cleaned = cleanCandidateSpan(rawName);
    if (!cleaned || cleaned.length < 2) return;
    const wordCount = cleaned.split(/\s+/).length;
    if (wordCount === 1) {
      const isAcronymOrCode = /^[A-Z0-9]{2,}(?:-[A-Z0-9]+)+$/.test(cleaned) || /^[A-Z]{3,}$/.test(cleaned);
      if (!SINGLE_TOKEN_WHITELIST.has(cleaned) && !isAcronymOrCode) return;
    }
    const normalizedName = normalizeEntityName(cleaned);
    if (!normalizedName || normalizedName.length < 2) return;
    if (!found.has(normalizedName)) {
      found.set(normalizedName, {
        id: `ent_${normalizedName}`,
        name: cleaned,
        normalizedName,
        type: classifyEntityType(cleaned),
        position,
        count: 1,
      });
    } else {
      found.get(normalizedName).count += 1;
    }
  };

  // Multi-word technical/proper noun phrases (including hyphenated and numbered identifiers like KV-Cache Pool, Shard-7 Memory Pressure, INC-412, P99 Latency SLA)
  const coveredSpans = [];
  const phraseRegex = /\b(?:[A-Z][A-Za-z0-9]*(?:-[A-Za-z0-9]+)*)(?:\s+(?:[A-Z][A-Za-z0-9]*(?:-[A-Za-z0-9]+)*|[0-9]+(?:\.[0-9]+)?)){0,4}\b/g;
  let match;
  while ((match = phraseRegex.exec(sentence)) !== null) {
    const start = match.index;
    const end = match.index + match[0].length;
    coveredSpans.push([start, end]);
    register(match[0], start);
  }

  // Explicit whitelist single tokens only when not already contained inside a longer multi-word entity span
  for (const term of SINGLE_TOKEN_WHITELIST) {
    const re = new RegExp(`\\b${term}\\b`, 'g');
    let termMatch;
    while ((termMatch = re.exec(sentence)) !== null) {
      const start = termMatch.index;
      const end = start + term.length;
      const insideLonger = coveredSpans.some(([s, e]) => start >= s && end <= e && (e - s) > term.length);
      if (!insideLonger) {
        register(term, start);
      }
    }
  }

  return Array.from(found.values()).sort((a, b) => a.position - b.position);
}

function inferPredicateBetween(betweenText) {
  for (const rule of PREDICATE_RULES) {
    if (rule.pattern.test(betweenText)) {
      return { predicate: rule.predicate, weight: 1.0 };
    }
  }
  return { predicate: 'CO_MENTIONED', weight: 0.45 };
}

export function extractGraphFromText(text, chunkId = 'chunk_0') {
  const sentences = splitSentences(text);
  const entityMap = new Map();
  const relationMap = new Map();

  for (const sentence of sentences) {
    const sentenceEntities = extractEntitiesFromSentence(sentence);

    for (const ent of sentenceEntities) {
      if (!entityMap.has(ent.normalizedName)) {
        entityMap.set(ent.normalizedName, {
          id: ent.id,
          name: ent.name,
          normalizedName: ent.normalizedName,
          type: ent.type,
          count: ent.count,
        });
      } else {
        entityMap.get(ent.normalizedName).count += ent.count;
      }
    }

    // Extract directed relations between ordered pairs in the same sentence
    for (let i = 0; i < sentenceEntities.length; i++) {
      for (let j = i + 1; j < sentenceEntities.length; j++) {
        const source = sentenceEntities[i];
        const target = sentenceEntities[j];
        if (source.normalizedName === target.normalizedName) continue;

        const startIdx = source.position + source.name.length;
        const endIdx = target.position;
        const between = endIdx > startIdx ? sentence.slice(startIdx, endIdx) : '';

        // Only infer explicit verbs when the two entities are reasonably close in the sentence
        const inferred = between.length <= 120
          ? inferPredicateBetween(between)
          : { predicate: 'CO_MENTIONED', weight: 0.35 };

        // Avoid duplicating noisy distant co-mentions when a sentence has many entities
        if (inferred.predicate === 'CO_MENTIONED' && j - i > 2) continue;

        const relKey = `${source.normalizedName}|${inferred.predicate}|${target.normalizedName}`;
        if (!relationMap.has(relKey)) {
          relationMap.set(relKey, {
            source: source.name,
            sourceNorm: source.normalizedName,
            target: target.name,
            targetNorm: target.normalizedName,
            predicate: inferred.predicate,
            weight: inferred.weight,
            chunkId,
          });
        } else {
          const existing = relationMap.get(relKey);
          existing.weight = Number((existing.weight + inferred.weight * 0.5).toFixed(3));
        }
      }
    }
  }

  return {
    entities: Array.from(entityMap.values()),
    relations: Array.from(relationMap.values()),
  };
}

export function extractQueryEntities(question, knownEntities = []) {
  const qLower = String(question || '').toLowerCase();
  const qTokens = new Set(tokenize(question));
  const matched = new Map();

  // 1. Match against known knowledge-graph entities (exact phrase or strong token overlap)
  for (const ent of knownEntities) {
    const entNameLower = ent.name.toLowerCase();
    const entTokens = tokenize(ent.name);
    if (entTokens.length === 0) continue;

    if (qLower.includes(entNameLower)) {
      matched.set(ent.normalizedName, {
        ...ent,
        matchConfidence: 1.0,
      });
      continue;
    }

    const overlap = entTokens.filter((t) => qTokens.has(t)).length;
    const ratio = overlap / entTokens.length;
    if ((entTokens.length >= 2 && overlap >= 2 && ratio >= 0.65) || (entTokens.length === 1 && overlap === 1 && entTokens[0].length >= 4)) {
      matched.set(ent.normalizedName, {
        ...ent,
        matchConfidence: Number((0.6 + 0.35 * ratio).toFixed(3)),
      });
    }
  }

  // 2. Also run direct proper-noun extraction on the question text
  const extracted = extractEntitiesFromSentence(question);
  for (const ent of extracted) {
    if (!matched.has(ent.normalizedName)) {
      const known = knownEntities.find((k) => k.normalizedName === ent.normalizedName);
      if (known) {
        matched.set(known.normalizedName, { ...known, matchConfidence: 0.95 });
      }
    }
  }

  return Array.from(matched.values()).sort((a, b) => b.matchConfidence - a.matchConfidence);
}
