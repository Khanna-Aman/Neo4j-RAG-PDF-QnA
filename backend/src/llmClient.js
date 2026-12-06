import { GoogleGenerativeAI } from '@google/generative-ai';
import { computeDeterministicEmbedding, splitSentences, tokenize } from './textUtils.js';

export function createLLMClient({ env = process.env } = {}) {
  const apiKey = (env.GEMINI_API_KEY || '').trim();
  const generationModelName = (env.GEMINI_GENERATION_MODEL || 'gemini-2.5-flash').trim();
  const embeddingModelName = (env.GEMINI_EMBEDDING_MODEL || 'text-embedding-004').trim();

  const live = Boolean(apiKey && !apiKey.startsWith('your_'));
  const genAI = live ? new GoogleGenerativeAI(apiKey) : null;
  const generationModel = live ? genAI.getGenerativeModel({ model: generationModelName }) : null;
  const embeddingModel = live ? genAI.getGenerativeModel({ model: embeddingModelName }) : null;

  async function embedText(text) {
    if (!live) {
      return computeDeterministicEmbedding(text);
    }
    const result = await embeddingModel.embedContent(text);
    return result.embedding.values;
  }

  async function expandQuery(question, seedEntities = []) {
    if (!live) {
      const variations = [question];
      if (seedEntities.length >= 2) {
        variations.push(
          `Relationship path connecting ${seedEntities.slice(0, 3).map((e) => e.name).join(' and ')}`
        );
      } else if (seedEntities.length === 1) {
        variations.push(`Architecture dependencies and downstream impact of ${seedEntities[0].name}`);
      }
      return variations;
    }

    const prompt = [
      'Generate 2 concise alternative retrieval queries for a Knowledge-Graph RAG index.',
      'Preserve exact system and entity names. Output one query per line without numbering.',
      `Question: ${question}`,
    ].join('\n');

    try {
      const response = await generationModel.generateContent(prompt);
      const raw = response.response.text();
      const lines = raw
        .split('\n')
        .map((line) => line.replace(/^\d+[.)]\s*/, '').trim())
        .filter((line) => line.length >= 6)
        .slice(0, 2);
      return [question, ...lines];
    } catch {
      return [question];
    }
  }

  async function synthesizeAnswer({ question, sources, graphPaths = [] }) {
    if (sources.length === 0) {
      return 'No indexed documents matched this query. Upload a PDF document or reset the demo corpus to query the knowledge graph.';
    }

    if (!live) {
      return buildGroundedDeterministicAnswer({ question, sources, graphPaths });
    }

    const contextBlock = sources
      .map(
        (src, idx) =>
          `[Source ${idx + 1} | ${src.docTitle} #${src.chunkIndex + 1} | Entities: ${(src.matchedEntities || []).join(', ')}]\n${src.content}`
      )
      .join('\n\n');

    const pathBlock = graphPaths
      .filter((p) => p.hops > 0)
      .slice(0, 5)
      .map((p) => `${p.source} -[${p.predicates.join(' -> ')}]-> ${p.target} (${p.hops}-hop)`)
      .join('\n');

    const prompt = [
      'Answer the question strictly from the retrieved context and entity paths below.',
      'Cite sources inline as [Source N]. State explicitly if evidence is insufficient.',
      '',
      'Entity Graph Paths:',
      pathBlock || 'Direct entity mentions only.',
      '',
      'Retrieved Context:',
      contextBlock,
      '',
      `Question: ${question}`,
    ].join('\n');

    const response = await generationModel.generateContent(prompt);
    return response.response.text().trim();
  }

  function getHealth() {
    return {
      mode: live ? 'gemini-live' : 'deterministic-demo',
      generationModel: live ? generationModelName : 'deterministic-extractive-synthesis',
      embeddingModel: live ? embeddingModelName : 'feature-hash-128d',
      status: live ? `Configured (${generationModelName})` : 'Demo (Deterministic)',
    };
  }

  return {
    live,
    generationModelName,
    embeddingModelName,
    embedText,
    expandQuery,
    synthesizeAnswer,
    getHealth,
  };
}

function buildGroundedDeterministicAnswer({ question, sources, graphPaths }) {
  const qTokens = new Set(tokenize(question));
  const selectedSentences = [];

  sources.slice(0, 3).forEach((src, idx) => {
    const sentences = splitSentences(src.content);
    let bestSentence = sentences[0] || src.content;
    let bestOverlap = -1;

    for (const sentence of sentences) {
      const sTokens = tokenize(sentence);
      const overlap = sTokens.filter((t) => qTokens.has(t)).length;
      if (overlap > bestOverlap) {
        bestOverlap = overlap;
        bestSentence = sentence;
      }
    }

    selectedSentences.push(`${bestSentence} [Source ${idx + 1}: ${src.docTitle} #${src.chunkIndex + 1}]`);
  });

  const multiHopPaths = graphPaths.filter((p) => p.hops > 0).slice(0, 2);
  if (multiHopPaths.length > 0) {
    const pathSummary = multiHopPaths
      .map((p) => `${p.source} (${p.predicates.join(' -> ')}) ${p.target}`)
      .join('; ');
    selectedSentences.push(`Knowledge graph traversal linked these passages via: ${pathSummary}.`);
  }

  return selectedSentences.join(' ');
}
