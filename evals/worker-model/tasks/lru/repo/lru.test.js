const { test } = require('node:test'); const assert = require('node:assert');
const { LRU } = require('./lru');
test('evicts something when full', () => { const c = new LRU(2); c.set('a',1); c.set('b',2); c.set('c',3); assert.equal(c.size, 2); });
