import test from 'node:test';
import assert from 'node:assert/strict';
import {createUnifiedBudget,createRequestBroker,RESOURCE_LIMITS} from '../../runtime/budget.mjs';
import {MemoryStore} from '../../runtime/store.mjs';

const now=Date.parse('2026-12-29T08:10:00Z');
const apiKey='ARTIFICIAL_BINGX_API_KEY_42';
const sourceKey='BX-AI-SKILL';
const signature='a'.repeat(64);
const symbol='CFG-USDT';
const timestamp=String(now);
const levelsPath='/openApi/swap/v1/liquidation/levels';
const urlFor=(path=levelsPath,sig=signature)=>`https://open-api.bingx.com${path}?symbol=${symbol}&timestamp=${timestamp}&signature=${sig}`;
const cacheKey=`BINGX_MODEL_LEVELS_V1:liquidation_levels:${symbol}:ARTIFICIAL_SIGNED_READ:BINGX:USDT_M:102382:CFG-USDT`;
const paths=[levelsPath];

function fixture({allowed_paths=paths,fetch_impl=async()=>Response.json({code:0,data:{ok:true}})}={}) {
  const store=new MemoryStore();
  const policy={version:'signed-test-v1',evidence_ref:'ARTIFICIAL_TEST_ONLY',project_daily_cap:100,project_monthly_cap:1000,per_minute_cap:100,
    allowed_hosts:['open-api.bingx.com'],allowed_paths};
  const budget=createUnifiedBudget({store,run_id:'ARTIFICIAL_SIGNED_READ',mode:'MANUAL',clock:()=>now,policies:{BINGX:policy},
    admission:{provider_policy_version:policy.version,expires_ts:now+60000},protected_reserves:{http_by_provider:{BINGX:0},delivery_http:0,outcomes_http:0}});
  const broker=createRequestBroker({budget,store,clock:()=>now,fetch_impl});
  const request={provider:'BINGX',family:'LIQUIDATIONS',purpose:'CORE',candidate_id:'BINGX:USDT_M:102382:CFG-USDT',cache_key:cacheKey,
    url:urlFor(),method:'GET',headers:{'X-BX-APIKEY':apiKey,'X-SOURCE-KEY':sourceKey},timeout_ms:10000,ttl_ms:0,estimated_cost:{http:1}};
  return {store,budget,broker,request};
}

test('signed BingX read sends the signature only on wire and persists no credential or signed URL',async()=>{
  const calls=[];
  const {store,budget,broker,request}=fixture({fetch_impl:async(url,options)=>{calls.push({url,options});return Response.json({code:0,data:{value:1}});}});
  const result=await broker.requestSignedRead(request);
  assert.equal(calls.length,1);
  assert.equal(calls[0].url,request.url);
  assert.equal(calls[0].options.headers['X-BX-APIKEY'],apiKey);
  assert.equal(calls[0].options.headers['X-SOURCE-KEY'],sourceKey);
  assert.equal(result.data.data.value,1);
  assert.equal(budget.summary().total,1);
  const persisted=JSON.stringify([...store.rows.entries()]);
  assert.equal(store.rows.size,1);
  assert.equal([...store.rows.keys()][0],'pump:resources');
  for(const secret of [apiKey,signature,request.url])assert.equal(persisted.includes(secret),false);
  assert.equal(JSON.stringify(result).includes(apiKey),false);
  assert.equal(JSON.stringify(result).includes(signature),false);
});

test('signed request refuses invalid scope before budget reserve or HTTP',async()=>{
  const calls=[];
  const {budget,broker,request}=fixture({fetch_impl:async url=>{calls.push(url);return Response.json({code:0});}});
  await assert.rejects(broker.requestSignedRead({...request,url:'https://open-api.bingx.com/openApi/swap/v1/quote/other?symbol=CFG-USDT&timestamp=1798531800000&signature='+signature}),{code:'SIGNED_BINGX_ROUTE_NOT_ALLOWLISTED'});
  await assert.rejects(broker.requestSignedRead({...request,url:urlFor(levelsPath,'bad')}),{code:'SIGNED_BINGX_QUERY_REQUIRED'});
  await assert.rejects(broker.request({...request}),{code:'SIGNED_BINGX_READ_API_REQUIRED'});
  assert.equal(calls.length,0);
  assert.equal(budget.summary().total,0);
});

test('signed read refuses persistent TTL before reserve or HTTP',async()=>{
  const calls=[];
  const {budget,broker,request}=fixture({fetch_impl:async url=>{calls.push(url);return Response.json({code:0});}});
  await assert.rejects(broker.requestSignedRead({...request,ttl_ms:1000}),{code:'SIGNED_BINGX_PERSISTENT_CACHE_REFUSED'});
  assert.equal(calls.length,0);
  assert.equal(budget.summary().total,0);
});

test('signed read requires the exact documented source header before reserve or HTTP',async()=>{
  let calls=0;
  const {budget,broker,request}=fixture({fetch_impl:async()=>{calls++;return Response.json({code:0});}});
  for(const headers of [
    {'X-BX-APIKEY':apiKey},
    {'X-BX-APIKEY':apiKey,'X-SOURCE-KEY':'OTHER'},
    {'X-BX-APIKEY':apiKey,'X-SOURCE-KEY':sourceKey,'X-EXTRA':'unexpected'},
    {'X-BX-APIKEY':apiKey,'X-SOURCE-KEY':sourceKey,'x-source-key':sourceKey}
  ]) await assert.rejects(broker.requestSignedRead({...request,headers}),{code:'SIGNED_BINGX_SOURCE_KEY_HEADER_REQUIRED'});
  assert.equal(calls,0);
  assert.equal(budget.summary().total,0);
});

test('signed read ignores an existing cache entry and makes its separately charged request',async()=>{
  let calls=0;
  const {store,budget,broker,request}=fixture({fetch_impl:async()=>{calls++;return Response.json({code:0,data:{fresh:true}});}});
  const identityUrl=request.url.replace(`&signature=${signature}`,'');
  const key=`BINGX:${cacheKey}:${identityUrl}`;
  await store.set(`pump:cache:${key}`,{ok:true,status:200,data:{cached:true},received_ts:now,cache_hit:false,receipt_id:'ARTIFICIAL_OLD_RECEIPT'});
  const result=await broker.requestSignedRead(request);
  assert.equal(calls,1);
  assert.deepEqual(result.data,{code:0,data:{fresh:true}});
  assert.equal(result.cache_hit,false);
  assert.equal(budget.summary().total,1);
});

test('signed request still requires the installed provider route admission',async()=>{
  const calls=[];
  const {budget,broker,request}=fixture({allowed_paths:['/openApi/swap/v2/quote/ticker'],fetch_impl:async url=>{calls.push(url);return Response.json({code:0});}});
  await assert.rejects(broker.requestSignedRead(request),{code:'PROVIDER_ROUTE_NOT_ADMITTED'});
  assert.equal(calls.length,0);
  assert.equal(budget.summary().total,0);
});

test('signed network failure hides URL and API key while retaining charged unknown cost',async()=>{
  const calls=[];
  const {store,budget,broker,request}=fixture({fetch_impl:async url=>{calls.push(url);throw new Error(`test failure ${url} ${apiKey}`);}});
  await assert.rejects(broker.requestSignedRead(request),error=>{
    assert.equal(error.message,'BINGX_SIGNED_REQUEST_FAILED');
    assert.equal(error.receipt_id!==undefined,true);
    const text=JSON.stringify({message:error.message,details:error.details,stack:error.stack});
    assert.equal(text.includes(apiKey),false);
    assert.equal(text.includes(signature),false);
    return true;
  });
  assert.equal(calls.length,1);
  assert.equal(budget.summary().total,1);
  assert.equal(budget.summary().unknown,1);
  const state=await store.get('pump:resources');
  assert.equal(Object.keys(state.unknown).length,1);
  assert.equal(JSON.stringify(state).includes(apiKey),false);
  assert.equal(JSON.stringify(state).includes(signature),false);
});

test('signed reads do not share in-flight results across credential scopes',async()=>{
  let calls=0;
  const {broker,request}=fixture({fetch_impl:async()=>{calls++;await new Promise(resolve=>setTimeout(resolve,5));return Response.json({code:0,data:{call:calls}});}});
  await Promise.all([broker.requestSignedRead(request),broker.requestSignedRead({...request,headers:{'X-BX-APIKEY':'ARTIFICIAL_OTHER_KEY_17','X-SOURCE-KEY':sourceKey}})]);
  assert.equal(calls,2);
});
