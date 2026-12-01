const { test } = require('node:test'); const assert = require('node:assert');
const { LRU } = require('./lru');
test('evicts least recent', () => { const c=new LRU(2); c.set('a',1); c.set('b',2); c.get('a'); c.set('c',3); assert.equal(c.get('b'),undefined); assert.equal(c.get('a'),1); assert.equal(c.get('c'),3); });
test('update existing does not evict', () => { const c=new LRU(2); c.set('a',1); c.set('b',2); c.set('a',9); assert.equal(c.size,2); assert.equal(c.get('b'),2); assert.equal(c.get('a'),9); });
test('update refreshes recency', () => { const c=new LRU(2); c.set('a',1); c.set('b',2); c.set('a',3); c.set('c',4); assert.equal(c.get('b'),undefined); assert.equal(c.get('a'),3); });
test('cap 1', () => { const c=new LRU(1); c.set('a',1); c.set('b',2); assert.equal(c.get('a'),undefined); assert.equal(c.get('b'),2); });
