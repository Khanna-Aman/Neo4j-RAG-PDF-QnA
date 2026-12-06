export const SCHEMA_CONSTRAINTS = [
  'CREATE CONSTRAINT document_id_unique IF NOT EXISTS FOR (d:Document) REQUIRE d.id IS UNIQUE',
  'CREATE CONSTRAINT chunk_id_unique IF NOT EXISTS FOR (c:Chunk) REQUIRE c.id IS UNIQUE',
  'CREATE CONSTRAINT entity_norm_unique IF NOT EXISTS FOR (e:Entity) REQUIRE e.normalizedName IS UNIQUE',
  'CREATE INDEX entity_type_idx IF NOT EXISTS FOR (e:Entity) ON (e.type)',
];

export const UPSERT_DOCUMENT = `
MERGE (d:Document {id: $docId})
SET d.title = $title,
    d.pageCount = $pageCount,
    d.charCount = $charCount,
    d.chunkCount = $chunkCount,
    d.uploadedAt = $uploadedAt
RETURN d.id AS docId
`.trim();

export const UPSERT_CHUNK = `
MATCH (d:Document {id: $docId})
MERGE (c:Chunk {id: $chunkId})
SET c.docId = $docId,
    c.docTitle = $docTitle,
    c.chunkIndex = $chunkIndex,
    c.content = $content,
    c.embedding = $embedding,
    c.wordCount = $wordCount
MERGE (d)-[:HAS_CHUNK]->(c)
RETURN c.id AS chunkId
`.trim();

export const UPSERT_ENTITY_MENTION = `
MATCH (c:Chunk {id: $chunkId})
MERGE (e:Entity {normalizedName: $normalizedName})
ON CREATE SET e.id = $entityId,
              e.name = $name,
              e.type = $type
MERGE (c)-[m:MENTIONS]->(e)
SET m.count = coalesce(m.count, 0) + $count
RETURN e.normalizedName AS normalizedName
`.trim();

export const UPSERT_ENTITY_RELATION = `
MATCH (a:Entity {normalizedName: $sourceNorm})
MATCH (b:Entity {normalizedName: $targetNorm})
MERGE (a)-[r:RELATED_TO {predicate: $predicate}]->(b)
ON CREATE SET r.weight = $weight,
              r.evidenceChunks = [$chunkId]
ON MATCH SET r.weight = r.weight + $weight,
             r.evidenceChunks = CASE
               WHEN $chunkId IN r.evidenceChunks THEN r.evidenceChunks
               ELSE r.evidenceChunks + $chunkId
             END
RETURN r.predicate AS predicate
`.trim();

export const GET_ALL_CHUNKS = `
MATCH (d:Document)-[:HAS_CHUNK]->(c:Chunk)
OPTIONAL MATCH (c)-[:MENTIONS]->(e:Entity)
RETURN c.id AS id,
       c.docId AS docId,
       d.title AS docTitle,
       c.chunkIndex AS chunkIndex,
       c.content AS content,
       c.embedding AS embedding,
       c.wordCount AS wordCount,
       collect(DISTINCT e.name) AS entities
ORDER BY d.uploadedAt DESC, c.chunkIndex ASC
`.trim();

export const GET_ALL_ENTITIES = `
MATCH (e:Entity)
OPTIONAL MATCH (c:Chunk)-[:MENTIONS]->(e)
RETURN e.id AS id,
       e.name AS name,
       e.normalizedName AS normalizedName,
       e.type AS type,
       count(DISTINCT c) AS mentionCount
ORDER BY mentionCount DESC, e.name ASC
`.trim();

export const TRAVERSE_MULTIHOP_CHUNKS = `
UNWIND $seedEntities AS seedName
MATCH (seed:Entity {normalizedName: seedName})
OPTIONAL MATCH path = (seed)-[r:RELATED_TO*1..2]-(neighbor:Entity)
WHERE neighbor IS NULL OR length(path) <= $maxHops
WITH seed,
     neighbor,
     path,
     CASE WHEN path IS NULL THEN 0 ELSE length(path) END AS hops,
     CASE
       WHEN path IS NULL THEN 1.0
       ELSE reduce(w = 0.0, rel IN relationships(path) | w + coalesce(rel.weight, 1.0)) / toFloat(length(path))
     END AS pathScore
WITH collect(DISTINCT {
       entity: seed,
       hops: 0,
       score: 1.0,
       source: seed.name,
       target: seed.name,
       predicates: []
     }) +
     collect(DISTINCT CASE WHEN neighbor IS NOT NULL THEN {
       entity: neighbor,
       hops: hops,
       score: pathScore,
       source: seed.name,
       target: neighbor.name,
       predicates: [rel IN relationships(path) | rel.predicate]
     } END) AS reachedRows
UNWIND [row IN reachedRows WHERE row IS NOT NULL] AS row
WITH row.entity AS ent,
     min(row.hops) AS minHops,
     max(row.score) AS bestScore,
     count(DISTINCT row.source) AS seedCoverage,
     collect(DISTINCT {
       source: row.source,
       target: row.target,
       hops: row.hops,
       predicates: row.predicates,
       score: row.score
     }) AS entityPaths
MATCH (d:Document)-[:HAS_CHUNK]->(c:Chunk)-[:MENTIONS]->(ent)
WITH c, d,
     collect(DISTINCT ent.name) AS matchedEntities,
     min(minHops) AS hopDistance,
     sum(bestScore * (CASE minHops WHEN 0 THEN 1.0 WHEN 1 THEN 0.68 ELSE 0.44 END) * (1.0 + 0.55 * (seedCoverage - 1))) AS graphScore,
     reduce(acc = [], p IN collect(entityPaths) | acc + p) AS rawPaths
RETURN c.id AS chunkId,
       c.docId AS docId,
       d.title AS docTitle,
       c.chunkIndex AS chunkIndex,
       c.content AS content,
       matchedEntities,
       hopDistance,
       graphScore,
       rawPaths[0..6] AS paths
ORDER BY graphScore DESC
LIMIT $limit
`.trim();

export const GET_SUBGRAPH_FOR_CHUNKS = `
MATCH (d:Document)-[:HAS_CHUNK]->(c:Chunk)
WHERE c.id IN $chunkIds
OPTIONAL MATCH (c)-[m:MENTIONS]->(e:Entity)
WITH collect(DISTINCT d) AS docs,
     collect(DISTINCT c) AS chunks,
     collect(DISTINCT e) AS entities,
     collect(DISTINCT { source: c.id, target: e.id, type: 'MENTIONS', count: m.count }) AS mentionEdges
OPTIONAL MATCH (a:Entity)-[r:RELATED_TO]->(b:Entity)
WHERE a IN entities AND b IN entities
RETURN [d IN docs | { id: d.id, label: d.title, kind: 'Document' }] AS documentNodes,
       [c IN chunks | { id: c.id, label: c.docTitle + ' #' + toString(c.chunkIndex), kind: 'Chunk', docId: c.docId, chunkIndex: c.chunkIndex }] AS chunkNodes,
       [e IN entities | { id: e.id, label: e.name, kind: 'Entity', entityType: e.type, normalizedName: e.normalizedName }] AS entityNodes,
       mentionEdges,
       collect(DISTINCT CASE WHEN r IS NOT NULL THEN {
         source: a.id,
         target: b.id,
         type: 'RELATED_TO',
         predicate: r.predicate,
         weight: r.weight
       } END) AS relationEdges
`.trim();

export const GET_DOCUMENTS = `
MATCH (d:Document)
OPTIONAL MATCH (d)-[:HAS_CHUNK]->(c:Chunk)
OPTIONAL MATCH (c)-[:MENTIONS]->(e:Entity)
RETURN d.id AS id,
       d.title AS title,
       d.pageCount AS pageCount,
       d.charCount AS charCount,
       d.uploadedAt AS uploadedAt,
       count(DISTINCT c) AS chunkCount,
       count(DISTINCT e) AS entityCount
ORDER BY d.uploadedAt DESC
`.trim();

export const GET_ANALYTICS = `
OPTIONAL MATCH (d:Document)
WITH count(DISTINCT d) AS totalDocs, avg(coalesce(d.charCount, 0)) AS avgDocChars
OPTIONAL MATCH (c:Chunk)
WITH totalDocs, avgDocChars, count(DISTINCT c) AS totalChunks, avg(coalesce(c.wordCount, 0)) AS avgWordCount
OPTIONAL MATCH (e:Entity)
WITH totalDocs, avgDocChars, totalChunks, avgWordCount, count(DISTINCT e) AS totalEntities
OPTIONAL MATCH ()-[r:RELATED_TO]->()
WITH totalDocs, avgDocChars, totalChunks, avgWordCount, totalEntities, count(r) AS totalRelations
OPTIONAL MATCH ()-[m:MENTIONS]->()
RETURN totalDocs, avgDocChars, totalChunks, avgWordCount, totalEntities, totalRelations, count(m) AS totalMentions
`.trim();

export function buildCypherPreview(seedEntityNorms, maxHops = 2) {
  return {
    statement: [
      'UNWIND $seedEntities AS seedName',
      'MATCH (seed:Entity {normalizedName: seedName})',
      'OPTIONAL MATCH path = (seed)-[r:RELATED_TO*1..2]-(neighbor:Entity)',
      'WHERE neighbor IS NULL OR length(path) <= $maxHops',
      'MATCH (d:Document)-[:HAS_CHUNK]->(c:Chunk)-[:MENTIONS]->(ent)',
      'RETURN c.id, d.title, matchedEntities, hopDistance, graphScore',
      'ORDER BY graphScore DESC LIMIT $limit',
    ].join('\n'),
    params: {
      seedEntities: seedEntityNorms,
      maxHops,
    },
  };
}
