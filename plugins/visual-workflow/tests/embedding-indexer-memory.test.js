import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { VectorIndex, EMBEDDING_BATCH_SIZE } from '../lib/embedding/indexer.js';

test('vector index rebuild embeds bounded batches and retains all vectors', async t => {
    const directory = await mkdtemp(join(tmpdir(), 'workflow-embedding-batches-'));
    t.after(() => rm(directory, { recursive: true, force: true }));
    const sizes = [];
    const engine = {
        source: 'embedding',
        dimension: 2,
        async ensureReady() {},
        async embed(texts) {
            sizes.push(texts.length);
            return texts.map((_text, index) => [index, 1]);
        },
    };
    const index = new VectorIndex(join(directory, 'index.json'));
    const result = await index.rebuild({
        dataId: 'batch-test',
        records: Array.from({ length: EMBEDDING_BATCH_SIZE + 7 }, (_value, index) => ({ text: `record-${index}` })),
        chunkSize: 100,
        overlap: 0,
        engine,
    });
    assert.deepEqual(sizes, [EMBEDDING_BATCH_SIZE, 7]);
    assert.equal(result.source, 'embedding');
    assert.equal(result.chunks.length, EMBEDDING_BATCH_SIZE + 7);
    assert.ok(result.chunks.every(chunk => chunk.vector.length === 2));
});
