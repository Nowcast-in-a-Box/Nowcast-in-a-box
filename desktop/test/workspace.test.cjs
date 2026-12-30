const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const src = fs.readFileSync(path.join(__dirname, '../../handler/internal/console/workspace.js'), 'utf8');
const {loadLocalCatalog, pipelineStore, executionQueue} = new Function(src + '\nreturn {loadLocalCatalog,pipelineStore,executionQueue}')();
const order = {schema_version:'nib.order.v1', data_id:'cma', models:['irene','lk'], sample_starts:['00:00']};
const catalog = () => loadLocalCatalog(url => {
  assert.equal(url, '/v1/order-options?catalog=1');
  return {data:[{id:'cma',models:[{id:'irene',profile:'adapted'},{id:'lk'}]},
    {id:'dpc',models:[{id:'irene'}]}]};
});

test('catalog retains both routes while counting IRENE once', async () => {
  const c = await catalog();
  assert.equal(c.models.size, 2);
  assert.deepEqual(c.models.get('irene').map(r=>r.data.id), ['dpc','cma']);
  c.check(order);
  assert.throws(()=>c.check({...order,data_id:'dpc'}), /lk is unavailable/);
  await assert.rejects(loadLocalCatalog(()=>({data:[]})), /No supported/);
});

test('pipeline validation, creation and revision preserve the v1 contract', async () => {
  const store = pipelineStore((url,options)=>[url,options?.method,options?.body && JSON.parse(options.body)]);
  const saved = {order_id:'test 1', revision:'abc'};
  assert.deepEqual(store.save(order,null,true), ['/v1/orders/validate','POST',{order}]);
  assert.deepEqual(store.save(order,null,false), ['/v1/orders','POST',{order}]);
  assert.deepEqual(store.save(order,saved,false), ['/v1/orders/test%201','PATCH',{order,revision:'abc'}]);
  assert.equal(store.get(saved.order_id)[0],'/v1/orders/test%201');
  assert.equal(store.remove(saved.order_id)[1],'DELETE');
  assert.equal(store.list()[0],'/v1/orders');
});

test('review guards the snapshot and retry reuses the job key until success', async () => {
  const c = await catalog(), keys = [];
  const jobs = executionQueue(async (url,options)=>{
    assert.equal(url,'/v1/jobs');
    assert.deepEqual(JSON.parse(options.body),{order});
    keys.push(options.headers['Idempotency-Key']);
    if(keys.length===1) throw Error('timeout');
    return {id:'run'};
  });
  jobs.review(order,c);
  await assert.rejects(jobs.submit({...order,models:['lk']},c),/changed/);
  await assert.rejects(jobs.submit(order,c),/timeout/);
  jobs.review(order,c);
  await jobs.submit(order,c);
  assert.equal(keys[0],keys[1]);
  await assert.rejects(jobs.submit(order,c),/changed/);
  jobs.review(order,c);
  await jobs.submit(order,c);
  assert.notEqual(keys[1],keys[2]);
});

const {refreshCatalog,copyPipeline} = new Function(src + '\nreturn {refreshCatalog,copyPipeline}')();
test('cache survives unavailable or incomplete updates and rejects damaged snapshots', async () => {
  const options = {data:[{id:'cma',name:'CMA',models:[{id:'lk',name:'LK'}],fixed:{},verification:{}}],methods:['mae'],max_batch_samples:1};
  const entries = new Map();
  const store = () => ({getItem:k=>entries.get(k),setItem:(k,v)=>entries.set(k,v)});
  const offline = async () => { throw Error('offline'); };
  await assert.rejects(refreshCatalog(offline,store),/No usable/);
  const first = await refreshCatalog(()=>options,store,()=>42);
  assert.equal(first.models.size,1);
  assert.equal((await refreshCatalog(()=>({data:[]}),store)).timestamp,42);
  assert.equal((await refreshCatalog(offline,store)).fallback,true);
  assert.equal((await refreshCatalog(()=>options,store,()=>99)).timestamp,99);
  entries.set('nib.catalog.v1','bad');
  await assert.rejects(refreshCatalog(offline,store),/No usable/);
  assert.match((await refreshCatalog(()=>options,()=>{throw Error()})).warning,/save/);
});

test('duplicate uses an unused ID and independent model settings', () => {
  const original = {...order,order_id:'storm'};
  const draft = copyPipeline(original,new Set(['storm','storm-copy']));
  assert.equal(draft.order_id,'storm-copy-2');
  draft.models.pop();
  assert.equal(original.models.length,2);
});
