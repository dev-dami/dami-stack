const { test } = require('node:test'); const assert = require('node:assert'); const { runPool } = require('./pool');
const d = (ms, v, log) => () => new Promise(r => { log && log.push('s'+v); setTimeout(() => r(v), ms); });
test('order', async () => assert.deepEqual(await runPool([d(30,1), d(5,2), d(15,3)], 2), [1,2,3]));
test('waits for all', async () => assert.deepEqual(await runPool([d(5,1), d(40,2), d(5,3)], 3), [1,2,3]));
test('empty', async () => assert.deepEqual(await runPool([], 2), []));
test('limit respected', async () => { let a=0,m=0; const t=()=>async()=>{a++;m=Math.max(m,a);await new Promise(r=>setTimeout(r,5));a--;return 1}; await runPool(Array.from({length:9},t),3); assert.equal(m,3); });
test('stops after reject', async () => { const log=[]; const bad=()=>new Promise((_,j)=>setTimeout(()=>j(new Error('x')),5));
  await assert.rejects(runPool([bad, d(50,2,log), d(1,3,log), d(1,4,log)], 2), /x/); await new Promise(r=>setTimeout(r,80)); assert.ok(!log.includes('s4'), 'started after reject: '+log); });
test('limit larger than tasks', async () => assert.deepEqual(await runPool([d(1,'a')], 10), ['a']));
