import neo4j from 'neo4j-driver';
import {
  SCHEMA_CONSTRAINTS,
  UPSERT_DOCUMENT,
  UPSERT_CHUNK,
  UPSERT_ENTITY_MENTION,
  UPSERT_ENTITY_RELATION,
  GET_ALL_CHUNKS,
  GET_ALL_ENTITIES,
  TRAVERSE_MULTIHOP_CHUNKS,
  GET_SUBGRAPH_FOR_CHUNKS,
  GET_DOCUMENTS,
  GET_ANALYTICS,
} from './cypherQueries.js';
import { extractGraphFromText } from './entityExtractor.js';
import { DEMO_DOCUMENTS } from './demoCorpus.js';

function toNumber(val) {
  if (val === null || val === undefined) return 0;
  if (typeof val === 'object' && typeof val.toNumber === 'function') {
    return val.toNumber();
  }
  const n = Number(val);
  return Number.isFinite(n) ? n : 0;
}

export class InMemoryGraphStore {
  constructor() {
    this.mode = 'in-memory-demo';
    this.documents = new Map();
    this.chunks = new Map();
    this.entities = new Map(); // normalizedName -> entity
    this.mentions = new Map(); // chunkId -> Map<normalizedName, count>
    this.entityChunks = new Map(); // normalizedName -> Set<chunkId>
    this.relations = new Map(); // `${sourceNorm}|${predicate}|${targetNorm}` -> relation
    this.adjacency = new Map(); // normalizedName -> Array<{ targetNorm, predicate, weight, direction }>
  }

  async init() {
    return { status: 'Connected (In-Memory Demo Graph)', mode: this.mode };
  }

  async checkHealth() {
    return {
      status: 'Demo (In-Memory Graph)',
      connected: true,
      mode: this.mode,
    };
  }

  async ingestDocument({ docId, title, pageCount = 1, uploadedAt = new Date().toISOString(), chunks }) {
    const charCount = chunks.reduce((sum, c) => sum + c.content.length, 0);
    this.documents.set(docId, {
      id: docId,
      title,
      pageCount,
      charCount,
      chunkCount: chunks.length,
      uploadedAt,
    });

    const ingestedEntities = new Set();
    let relationCount = 0;

    for (const chunk of chunks) {
      const chunkRecord = {
        id: chunk.id,
        docId,
        docTitle: title,
        chunkIndex: chunk.chunkIndex,
        content: chunk.content,
        embedding: chunk.embedding,
        wordCount: chunk.content.split(/\s+/).filter(Boolean).length,
      };
      this.chunks.set(chunk.id, chunkRecord);

      const { entities, relations } = extractGraphFromText(chunk.content, chunk.id);
      if (!this.mentions.has(chunk.id)) {
        this.mentions.set(chunk.id, new Map());
      }
      const chunkMentionMap = this.mentions.get(chunk.id);

      for (const ent of entities) {
        if (!this.entities.has(ent.normalizedName)) {
          this.entities.set(ent.normalizedName, {
            id: ent.id,
            name: ent.name,
            normalizedName: ent.normalizedName,
            type: ent.type,
          });
        }
        chunkMentionMap.set(
          ent.normalizedName,
          (chunkMentionMap.get(ent.normalizedName) || 0) + ent.count
        );
        if (!this.entityChunks.has(ent.normalizedName)) {
          this.entityChunks.set(ent.normalizedName, new Set());
        }
        this.entityChunks.get(ent.normalizedName).add(chunk.id);
        ingestedEntities.add(ent.normalizedName);
      }

      for (const rel of relations) {
        const key = `${rel.sourceNorm}|${rel.predicate}|${rel.targetNorm}`;
        if (!this.relations.has(key)) {
          this.relations.set(key, {
            sourceNorm: rel.sourceNorm,
            targetNorm: rel.targetNorm,
            predicate: rel.predicate,
            weight: rel.weight,
            evidenceChunks: new Set([chunk.id]),
          });
          relationCount += 1;
        } else {
          const existing = this.relations.get(key);
          existing.weight = Number((existing.weight + rel.weight * 0.5).toFixed(3));
          existing.evidenceChunks.add(chunk.id);
        }
      }
    }

    this._rebuildAdjacency();

    return {
      docId,
      title,
      chunksProcessed: chunks.length,
      entitiesExtracted: ingestedEntities.size,
      relationsExtracted: relationCount,
    };
  }

  _rebuildAdjacency() {
    this.adjacency.clear();
    for (const rel of this.relations.values()) {
      if (!this.adjacency.has(rel.sourceNorm)) this.adjacency.set(rel.sourceNorm, []);
      if (!this.adjacency.has(rel.targetNorm)) this.adjacency.set(rel.targetNorm, []);

      this.adjacency.get(rel.sourceNorm).push({
        targetNorm: rel.targetNorm,
        predicate: rel.predicate,
        weight: rel.weight,
        direction: 'out',
      });
      this.adjacency.get(rel.targetNorm).push({
        targetNorm: rel.sourceNorm,
        predicate: rel.predicate,
        weight: rel.weight,
        direction: 'in',
      });
    }
  }

  async getAllChunks() {
    return Array.from(this.chunks.values()).map((c) => {
      const m = this.mentions.get(c.id) || new Map();
      const entities = Array.from(m.keys())
        .map((norm) => this.entities.get(norm)?.name)
        .filter(Boolean);
      return { ...c, entities };
    });
  }

  async getAllEntities() {
    return Array.from(this.entities.values())
      .map((ent) => ({
        ...ent,
        mentionCount: this.entityChunks.get(ent.normalizedName)?.size || 0,
      }))
      .sort((a, b) => b.mentionCount - a.mentionCount || a.name.localeCompare(b.name));
  }

  async traverseMultiHop(seedEntityNorms, { maxHops = 2, limit = 15 } = {}) {
    const validSeeds = seedEntityNorms.filter((n) => this.entities.has(n));
    if (validSeeds.length === 0) return [];

    // BFS up to maxHops from each seed entity
    // Track reached entities: norm -> { minHops, bestScore, paths[] }
    const reached = new Map();

    for (const seedNorm of validSeeds) {
      const seedEnt = this.entities.get(seedNorm);
      const recordReach = (norm, hops, score, pathInfo) => {
        if (!reached.has(norm)) {
          reached.set(norm, {
            entity: this.entities.get(norm),
            minHops: hops,
            bestScore: score,
            seedHops: new Map([[seedNorm, hops]]),
            paths: [pathInfo],
          });
        } else {
          const entry = reached.get(norm);
          const prevSeedHop = entry.seedHops.get(seedNorm);
          if (prevSeedHop === undefined || hops < prevSeedHop) {
            entry.seedHops.set(seedNorm, hops);
          }
          if (hops < entry.minHops) entry.minHops = hops;
          if (score > entry.bestScore) entry.bestScore = score;
          if (entry.paths.length < 8) {
            const dup = entry.paths.some(
              (p) =>
                p.source === pathInfo.source &&
                p.target === pathInfo.target &&
                p.predicates.join('>') === pathInfo.predicates.join('>')
            );
            if (!dup) entry.paths.push(pathInfo);
          }
        }
      };

      recordReach(seedNorm, 0, 1.0, {
        source: seedEnt.name,
        target: seedEnt.name,
        hops: 0,
        predicates: [],
        score: 1.0,
      });

      const queue = [{ norm: seedNorm, hops: 0, weightSum: 0, predicates: [], visited: new Set([seedNorm]) }];
      while (queue.length > 0) {
        const current = queue.shift();
        if (current.hops >= maxHops) continue;

        const neighbors = this.adjacency.get(current.norm) || [];
        for (const edge of neighbors) {
          if (current.visited.has(edge.targetNorm)) continue;
          const nextHops = current.hops + 1;
          const nextWeightSum = current.weightSum + edge.weight;
          const pathScore = Number((nextWeightSum / nextHops).toFixed(4));
          const nextPredicates = [...current.predicates, edge.predicate];
          const targetEnt = this.entities.get(edge.targetNorm);
          if (!targetEnt) continue;

          recordReach(edge.targetNorm, nextHops, pathScore, {
            source: seedEnt.name,
            target: targetEnt.name,
            hops: nextHops,
            predicates: nextPredicates,
            score: pathScore,
          });

          if (nextHops < maxHops) {
            const nextVisited = new Set(current.visited);
            nextVisited.add(edge.targetNorm);
            queue.push({
              norm: edge.targetNorm,
              hops: nextHops,
              weightSum: nextWeightSum,
              predicates: nextPredicates,
              visited: nextVisited,
            });
          }
        }
      }
    }

    // Aggregate reached entities onto chunks mentioning them
    const chunkScores = new Map();
    for (const [entNorm, info] of reached.entries()) {
      const chunkIds = this.entityChunks.get(entNorm) || new Set();
      // Shortest-path bridge strength: entities sitting directly between 2+ query seeds (sum of two smallest seed hop distances <= 2)
      const sortedHops = Array.from(info.seedHops.values()).sort((a, b) => a - b);
      const isTightBridge = validSeeds.length >= 2 && sortedHops.length >= 2 && (sortedHops[0] + sortedHops[1]) <= 2;

      for (const chunkId of chunkIds) {
        const chunk = this.chunks.get(chunkId);
        if (!chunk) continue;
        if (!chunkScores.has(chunkId)) {
          chunkScores.set(chunkId, {
            chunkId,
            docId: chunk.docId,
            docTitle: chunk.docTitle,
            chunkIndex: chunk.chunkIndex,
            content: chunk.content,
            matchedEntities: new Set(),
            directSeedsInChunk: new Set(),
            tightBridgeEntities: new Set(),
            seedsCoveringChunk: new Set(),
            hopDistance: info.minHops,
            entityScoreSum: 0,
            paths: [],
          });
        }
        const agg = chunkScores.get(chunkId);
        agg.matchedEntities.add(info.entity.name);
        for (const sNorm of info.seedHops.keys()) agg.seedsCoveringChunk.add(sNorm);
        if (info.minHops === 0) agg.directSeedsInChunk.add(entNorm);
        if (isTightBridge) agg.tightBridgeEntities.add(entNorm);
        agg.hopDistance = Math.min(agg.hopDistance, info.minHops);
        const hopDecay = info.minHops === 0 ? 1.0 : info.minHops === 1 ? 0.55 : 0.28;
        agg.entityScoreSum += info.bestScore * hopDecay;
        for (const p of info.paths) {
          if (agg.paths.length < 6) {
            agg.paths.push(p);
          }
        }
      }
    }

    return Array.from(chunkScores.values())
      .map((item) => {
        const baseScore = Math.log1p(item.entityScoreSum);
        const directBonus = item.directSeedsInChunk.size * 0.9;
        // Strong reward for chunks containing a direct query seed AND a tight shortest-path bridge entity
        const tightBridgeBonus = item.tightBridgeEntities.size * 1.4;
        const seedPlusBridgeBonus =
          item.directSeedsInChunk.size > 0 && item.tightBridgeEntities.size > 0 ? 1.25 : 0;
        const totalGraphScore = baseScore + directBonus + tightBridgeBonus + seedPlusBridgeBonus;

        return {
          chunkId: item.chunkId,
          docId: item.docId,
          docTitle: item.docTitle,
          chunkIndex: item.chunkIndex,
          content: item.content,
          matchedEntities: Array.from(item.matchedEntities),
          hopDistance: item.hopDistance,
          graphScore: Number(totalGraphScore.toFixed(6)),
          paths: item.paths,
        };
      })
      .sort((a, b) => b.graphScore - a.graphScore || a.hopDistance - b.hopDistance)
      .slice(0, limit);
  }

  async getSubgraphForChunks(chunkIds, highlightEntityNorms = []) {
    const chunkSet = new Set(chunkIds);
    const docNodes = new Map();
    const chunkNodes = [];
    const entitySet = new Set(highlightEntityNorms.filter((n) => this.entities.has(n)));
    const edges = [];

    for (const chunkId of chunkSet) {
      const chunk = this.chunks.get(chunkId);
      if (!chunk) continue;
      const doc = this.documents.get(chunk.docId);
      if (doc && !docNodes.has(doc.id)) {
        docNodes.set(doc.id, { id: doc.id, label: doc.title, kind: 'Document' });
      }
      chunkNodes.push({
        id: chunk.id,
        label: `${chunk.docTitle.replace(/\.pdf$/i, '')} #${chunk.chunkIndex + 1}`,
        kind: 'Chunk',
        docId: chunk.docId,
        chunkIndex: chunk.chunkIndex,
      });

      const m = this.mentions.get(chunk.id) || new Map();
      for (const [entNorm, count] of m.entries()) {
        entitySet.add(entNorm);
        const ent = this.entities.get(entNorm);
        if (ent) {
          edges.push({
            source: chunk.id,
            target: ent.id,
            type: 'MENTIONS',
            predicate: 'MENTIONS',
            weight: count,
          });
        }
      }
    }

    const entityNodes = Array.from(entitySet)
      .map((norm) => this.entities.get(norm))
      .filter(Boolean)
      .map((ent) => ({
        id: ent.id,
        label: ent.name,
        kind: 'Entity',
        entityType: ent.type,
        normalizedName: ent.normalizedName,
        isSeed: highlightEntityNorms.includes(ent.normalizedName),
      }));

    for (const rel of this.relations.values()) {
      if (entitySet.has(rel.sourceNorm) && entitySet.has(rel.targetNorm)) {
        const src = this.entities.get(rel.sourceNorm);
        const tgt = this.entities.get(rel.targetNorm);
        if (src && tgt) {
          edges.push({
            source: src.id,
            target: tgt.id,
            type: 'RELATED_TO',
            predicate: rel.predicate,
            weight: rel.weight,
          });
        }
      }
    }

    return {
      nodes: [...docNodes.values(), ...chunkNodes, ...entityNodes],
      edges,
    };
  }

  async getFullGraphOverview(maxEntities = 28) {
    const allEntities = await this.getAllEntities();
    const topEntities = allEntities.slice(0, maxEntities);
    const allowedNorms = new Set(topEntities.map((e) => e.normalizedName));

    const nodes = topEntities.map((ent) => ({
      id: ent.id,
      label: ent.name,
      kind: 'Entity',
      entityType: ent.type,
      normalizedName: ent.normalizedName,
      mentionCount: ent.mentionCount,
    }));

    const edges = [];
    for (const rel of this.relations.values()) {
      if (allowedNorms.has(rel.sourceNorm) && allowedNorms.has(rel.targetNorm)) {
        const src = this.entities.get(rel.sourceNorm);
        const tgt = this.entities.get(rel.targetNorm);
        if (src && tgt) {
          edges.push({
            source: src.id,
            target: tgt.id,
            type: 'RELATED_TO',
            predicate: rel.predicate,
            weight: rel.weight,
          });
        }
      }
    }

    return { nodes, edges };
  }

  async getDocuments() {
    return Array.from(this.documents.values())
      .map((doc) => {
        const docEntities = new Set();
        for (const chunk of this.chunks.values()) {
          if (chunk.docId !== doc.id) continue;
          const m = this.mentions.get(chunk.id) || new Map();
          for (const norm of m.keys()) docEntities.add(norm);
        }
        return {
          ...doc,
          entityCount: docEntities.size,
        };
      })
      .sort((a, b) => String(b.uploadedAt).localeCompare(String(a.uploadedAt)));
  }

  async getAnalytics() {
    const totalDocs = this.documents.size;
    const totalChunks = this.chunks.size;
    const totalEntities = this.entities.size;
    const totalRelations = this.relations.size;

    let totalMentions = 0;
    for (const m of this.mentions.values()) {
      totalMentions += m.size;
    }

    const avgDocChars = totalDocs > 0
      ? Array.from(this.documents.values()).reduce((s, d) => s + d.charCount, 0) / totalDocs
      : 0;
    const avgWordCount = totalChunks > 0
      ? Array.from(this.chunks.values()).reduce((s, c) => s + c.wordCount, 0) / totalChunks
      : 0;

    return {
      totalDocs,
      avgDocChars: Number(avgDocChars.toFixed(1)),
      totalChunks,
      avgWordCount: Number(avgWordCount.toFixed(1)),
      totalEntities,
      totalRelations,
      totalMentions,
    };
  }

  async close() {}
}

export class Neo4jGraphStore {
  constructor({ uri, user, password, database = 'neo4j' }) {
    this.mode = 'neo4j-live';
    this.database = database;
    this.driver = neo4j.driver(uri, neo4j.auth.basic(user, password));
  }

  _session() {
    return this.driver.session({ database: this.database });
  }

  async init() {
    const session = this._session();
    try {
      for (const stmt of SCHEMA_CONSTRAINTS) {
        await session.run(stmt);
      }
      return { status: 'Connected (Neo4j Live)', mode: this.mode };
    } finally {
      await session.close();
    }
  }

  async checkHealth() {
    const session = this._session();
    try {
      await session.run('RETURN 1 AS ok');
      return { status: 'Connected (Neo4j Live)', connected: true, mode: this.mode };
    } catch (err) {
      return { status: 'Disconnected', connected: false, mode: this.mode, error: err.message };
    } finally {
      await session.close();
    }
  }

  async ingestDocument({ docId, title, pageCount = 1, uploadedAt = new Date().toISOString(), chunks }) {
    const session = this._session();
    const charCount = chunks.reduce((sum, c) => sum + c.content.length, 0);
    const extractedEntities = new Set();
    let extractedRelations = 0;

    try {
      await session.run(UPSERT_DOCUMENT, {
        docId,
        title,
        pageCount: neo4j.int(pageCount),
        charCount: neo4j.int(charCount),
        chunkCount: neo4j.int(chunks.length),
        uploadedAt,
      });

      for (const chunk of chunks) {
        const wordCount = chunk.content.split(/\s+/).filter(Boolean).length;
        await session.run(UPSERT_CHUNK, {
          docId,
          docTitle: title,
          chunkId: chunk.id,
          chunkIndex: neo4j.int(chunk.chunkIndex),
          content: chunk.content,
          embedding: chunk.embedding,
          wordCount: neo4j.int(wordCount),
        });

        const { entities, relations } = extractGraphFromText(chunk.content, chunk.id);
        for (const ent of entities) {
          await session.run(UPSERT_ENTITY_MENTION, {
            chunkId: chunk.id,
            entityId: ent.id,
            name: ent.name,
            normalizedName: ent.normalizedName,
            type: ent.type,
            count: neo4j.int(ent.count),
          });
          extractedEntities.add(ent.normalizedName);
        }

        for (const rel of relations) {
          await session.run(UPSERT_ENTITY_RELATION, {
            sourceNorm: rel.sourceNorm,
            targetNorm: rel.targetNorm,
            predicate: rel.predicate,
            weight: rel.weight,
            chunkId: chunk.id,
          });
          extractedRelations += 1;
        }
      }

      return {
        docId,
        title,
        chunksProcessed: chunks.length,
        entitiesExtracted: extractedEntities.size,
        relationsExtracted: extractedRelations,
      };
    } finally {
      await session.close();
    }
  }

  async getAllChunks() {
    const session = this._session();
    try {
      const result = await session.run(GET_ALL_CHUNKS);
      return result.records.map((rec) => ({
        id: rec.get('id'),
        docId: rec.get('docId'),
        docTitle: rec.get('docTitle'),
        chunkIndex: toNumber(rec.get('chunkIndex')),
        content: rec.get('content'),
        embedding: rec.get('embedding') || [],
        wordCount: toNumber(rec.get('wordCount')),
        entities: (rec.get('entities') || []).filter(Boolean),
      }));
    } finally {
      await session.close();
    }
  }

  async getAllEntities() {
    const session = this._session();
    try {
      const result = await session.run(GET_ALL_ENTITIES);
      return result.records.map((rec) => ({
        id: rec.get('id'),
        name: rec.get('name'),
        normalizedName: rec.get('normalizedName'),
        type: rec.get('type'),
        mentionCount: toNumber(rec.get('mentionCount')),
      }));
    } finally {
      await session.close();
    }
  }

  async traverseMultiHop(seedEntityNorms, { maxHops = 2, limit = 15 } = {}) {
    if (!seedEntityNorms || seedEntityNorms.length === 0) return [];
    const session = this._session();
    try {
      const result = await session.run(TRAVERSE_MULTIHOP_CHUNKS, {
        seedEntities: seedEntityNorms,
        maxHops: neo4j.int(maxHops),
        limit: neo4j.int(limit),
      });
      return result.records.map((rec) => ({
        chunkId: rec.get('chunkId'),
        docId: rec.get('docId'),
        docTitle: rec.get('docTitle'),
        chunkIndex: toNumber(rec.get('chunkIndex')),
        content: rec.get('content'),
        matchedEntities: rec.get('matchedEntities') || [],
        hopDistance: toNumber(rec.get('hopDistance')),
        graphScore: Number(toNumber(rec.get('graphScore')).toFixed(6)),
        paths: (rec.get('paths') || []).map((p) => ({
          source: p.source,
          target: p.target,
          hops: toNumber(p.hops),
          predicates: p.predicates || [],
          score: toNumber(p.score),
        })),
      }));
    } finally {
      await session.close();
    }
  }

  async getSubgraphForChunks(chunkIds, highlightEntityNorms = []) {
    if (!chunkIds || chunkIds.length === 0) return { nodes: [], edges: [] };
    const session = this._session();
    try {
      const result = await session.run(GET_SUBGRAPH_FOR_CHUNKS, { chunkIds });
      if (result.records.length === 0) return { nodes: [], edges: [] };
      const rec = result.records[0];
      const docs = rec.get('documentNodes') || [];
      const chunks = rec.get('chunkNodes') || [];
      const entities = (rec.get('entityNodes') || []).map((e) => ({
        ...e,
        isSeed: highlightEntityNorms.includes(e.normalizedName),
      }));
      const mentionEdges = (rec.get('mentionEdges') || [])
        .filter((e) => e && e.source && e.target)
        .map((e) => ({ ...e, predicate: 'MENTIONS', weight: toNumber(e.count) }));
      const relationEdges = (rec.get('relationEdges') || [])
        .filter((e) => e && e.source && e.target)
        .map((e) => ({ ...e, weight: toNumber(e.weight) }));

      return {
        nodes: [...docs, ...chunks, ...entities],
        edges: [...mentionEdges, ...relationEdges],
      };
    } finally {
      await session.close();
    }
  }

  async getFullGraphOverview(maxEntities = 28) {
    const entities = (await this.getAllEntities()).slice(0, maxEntities);
    const chunks = await this.getAllChunks();
    const chunkIds = chunks.slice(0, 12).map((c) => c.id);
    const sub = await this.getSubgraphForChunks(chunkIds);
    return {
      nodes: entities.map((e) => ({
        id: e.id,
        label: e.name,
        kind: 'Entity',
        entityType: e.type,
        normalizedName: e.normalizedName,
        mentionCount: e.mentionCount,
      })),
      edges: sub.edges.filter((e) => e.type === 'RELATED_TO'),
    };
  }

  async getDocuments() {
    const session = this._session();
    try {
      const result = await session.run(GET_DOCUMENTS);
      return result.records.map((rec) => ({
        id: rec.get('id'),
        title: rec.get('title'),
        pageCount: toNumber(rec.get('pageCount')),
        charCount: toNumber(rec.get('charCount')),
        uploadedAt: rec.get('uploadedAt'),
        chunkCount: toNumber(rec.get('chunkCount')),
        entityCount: toNumber(rec.get('entityCount')),
      }));
    } finally {
      await session.close();
    }
  }

  async getAnalytics() {
    const session = this._session();
    try {
      const result = await session.run(GET_ANALYTICS);
      const rec = result.records[0];
      return {
        totalDocs: toNumber(rec.get('totalDocs')),
        avgDocChars: Number(toNumber(rec.get('avgDocChars')).toFixed(1)),
        totalChunks: toNumber(rec.get('totalChunks')),
        avgWordCount: Number(toNumber(rec.get('avgWordCount')).toFixed(1)),
        totalEntities: toNumber(rec.get('totalEntities')),
        totalRelations: toNumber(rec.get('totalRelations')),
        totalMentions: toNumber(rec.get('totalMentions')),
      };
    } finally {
      await session.close();
    }
  }

  async close() {
    await this.driver.close();
  }
}

export async function seedDemoCorpus(store, embedFn) {
  for (const doc of DEMO_DOCUMENTS) {
    const preparedChunks = [];
    for (const chunk of doc.chunks) {
      const embedding = await embedFn(chunk.content);
      preparedChunks.push({
        id: chunk.id,
        chunkIndex: chunk.chunkIndex,
        content: chunk.content,
        embedding,
      });
    }
    await store.ingestDocument({
      docId: doc.id,
      title: doc.title,
      pageCount: doc.pageCount,
      uploadedAt: doc.uploadedAt,
      chunks: preparedChunks,
    });
  }
}

export async function createGraphStore({ env = process.env, embedFn, seedDemo = true } = {}) {
  const uri = (env.NEO4J_URI || '').trim();
  const user = (env.NEO4J_USER || 'neo4j').trim();
  const password = (env.NEO4J_PASSWORD || '').trim();
  const database = (env.NEO4J_DATABASE || 'neo4j').trim();

  if (uri && password) {
    const store = new Neo4jGraphStore({ uri, user, password, database });
    await store.init();
    return store;
  }

  const store = new InMemoryGraphStore();
  await store.init();
  if (seedDemo && embedFn) {
    await seedDemoCorpus(store, embedFn);
  }
  return store;
}
