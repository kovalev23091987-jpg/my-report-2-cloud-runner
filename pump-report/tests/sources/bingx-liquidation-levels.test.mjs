import test from 'node:test';
import assert from 'node:assert/strict';
import {createHmac} from 'node:crypto';
import {buildBingxSignedReadRequest, createBingxLiquidationLevelsAdapter} from '../../sources/bingx-liquidation-levels.mjs';

const T=1798529163000, RUN='SYNTHETIC_RUN_A', NEXT='SYNTHETIC_RUN_B', KEY='SYNTHETIC_KEY', SECRET='SYNTHETIC_SECRET';
const symbol='ESPORTS-USDT', path='/openApi/swap/v1/liquidation/levels';
const instrument={instrument_id:'BINGX:USDT_M:101444:ESPORTS-USDT',asset_id:'BINGX_UNDERLYING:ESPORTS',
  native_symbol:symbol,native_contract_id:'101444',venue:'BINGX',market_type:'PERPETUAL',
  base:'ESPORTS',quote:'USDT',settle:'USDT',margin:'USDT'};
const row={symbol,updateTime:T-1000,refreshSeconds:60,currentPrice:'0.1700',intensityUnit:'modelIntensity',
  points:[{price:'0.20',currentIntensity:'18.5',cumulativeLong:'10',cumulativeShort:'8.5'}]};
const body={code:0,data:row};
const expires=T+120000;

function response(data,status=200){return new Response(JSON.stringify(data),{status,headers:{'content-type':'application/json'}});}
function setup(fetchImpl,run=RUN,clock=()=>T,credential=true){
  const calls=[];
  const broker={async requestSignedRead(req){
    calls.push(req);
    assert.equal(req.provider,'BINGX'); assert.equal(req.family,'LIQUIDATIONS');
    assert.equal(req.purpose,'CORE'); assert.equal(req.estimated_cost.http,1);
    assert.equal(req.ttl_ms,0); assert.equal(req.candidate_id,instrument.instrument_id);
    assert.equal(req.run_id,run); assert.equal(req.method,'GET');
    const res=await fetchImpl(req.url,{method:req.method,headers:req.headers});
    let data; try{data=await res.json();}catch{data=null;}
    return {ok:res.ok,status:res.status,data,receipt_id:'RECEIPT_'+calls.length,
      request_started_ts:T-20,received_ts:T,body_bytes:JSON.stringify(data).length,cache_hit:false};
  }};
  const adapter=createBingxLiquidationLevelsAdapter({broker,clock,run_id:run,run_expires_ts:expires,
    ...(credential?{credentials:{apiKey:KEY,apiSecret:SECRET}}:{})});
  return {adapter,calls};
}

test('direct exact-symbol request: one dispatch, no preflight, same-run coalescing, fresh instance rechecks',async()=>{
  const {adapter,calls}=setup(async url=>{
    const u=new URL(url); assert.equal(u.hostname,'open-api.bingx.com'); assert.equal(u.pathname,path);
    assert.equal(u.searchParams.get('symbol'),symbol); assert.equal(u.searchParams.get('timestamp'),String(T));
    assert.match(u.searchParams.get('signature')??'',/^[a-f0-9]{64}$/);
    assert.equal(url.includes(KEY),false); assert.equal(url.includes(SECRET),false);
    return response(body);
  });
  const a=await adapter.read({instrument,run_id:RUN,deadline_ts:T+5000});
  const b=await adapter.read({instrument,run_id:RUN,deadline_ts:T+5000});
  assert.equal(calls.length,1); assert.equal(a.candidate_receipt.receipt_id,b.candidate_receipt.receipt_id);
  assert.equal(calls[0].headers['X-BX-APIKEY'],KEY);
  assert.equal(calls[0].headers['X-SOURCE-KEY'],'BX-AI-SKILL');
  assert.equal(calls[0].cache_key.includes(KEY),false); assert.equal(calls[0].cache_key.includes(SECRET),false);
  assert.equal(calls[0].cache_key.includes(new URL(calls[0].url).searchParams.get('signature')),false);
  assert.equal(a.status,'CAPTURED_UNQUALIFIED'); assert.equal(a.reason,'MODEL_INTENSITY_NOT_ABSOLUTE_USD_SIZE');
  assert.equal(a.model_intensity_unit,'modelIntensity'); assert.equal(a.source_current_price,'0.1700');
  assert.equal(a.absolute_magnitude_value,null); assert.equal(a.absolute_magnitude_unit,null);
  assert.equal(a.publishable,false); assert.deepEqual(a.points,row.points);
  assert.deepEqual(a.coverage,{response_checked:true,evidence_ref:a.candidate_receipt.receipt_id});
  assert.equal(a.source_clock.update_time_ms,T-1000); assert.equal(a.source_clock.inside_source_refresh_window,true);
  const next=setup(async()=>response(body),NEXT);
  const c=await next.adapter.read({instrument,run_id:NEXT,deadline_ts:T+5000});
  assert.equal(c.status,'CAPTURED_UNQUALIFIED'); assert.equal(next.calls.length,1);
});

test('direct builder signs symbol and timestamp; chartSymbols is not part of this adapter',async()=>{
  const request=await buildBingxSignedReadRequest({kind:'liquidation_levels',symbol,timestamp:T,apiKey:KEY,apiSecret:SECRET});
  const u=new URL(request.url); assert.equal(u.pathname,path); assert.equal(u.searchParams.get('symbol'),symbol);
  const sig=u.searchParams.get('signature'); u.searchParams.delete('signature');
  const query=[...u.searchParams.entries()].sort(([a],[b])=>a.localeCompare(b))
    .map(([k,v])=>encodeURIComponent(k)+'='+encodeURIComponent(v)).join('&');
  assert.equal(sig,createHmac('sha256',SECRET).update(query).digest('hex'));
  await assert.rejects(()=>buildBingxSignedReadRequest({kind:'chart_symbols',timestamp:T,apiKey:KEY,apiSecret:SECRET}),
    e=>e.code==='BINGX_SIGNED_ROUTE_NOT_ALLOWLISTED');
});

test('source price and clock stay exact or unknown without becoming publication inputs',async()=>{
  for(const [price,expected,qualification] of [[undefined,null,'MISSING'],[0.17,null,'INVALID'],['0.1700','0.1700','EXACT_POSITIVE_DECIMAL_STRING']]){
    const data={...row}; if(price!==undefined)data.currentPrice=price; else delete data.currentPrice;
    const {adapter,calls}=setup(async()=>response({code:0,data}));
    const result=await adapter.read({instrument,run_id:RUN,deadline_ts:T+5000});
    assert.equal(calls.length,1); assert.equal(result.status,'CAPTURED_UNQUALIFIED');
    assert.equal(result.source_current_price,expected); assert.equal(result.source_current_price_qualification,qualification);
    assert.equal(result.absolute_magnitude_value,null); assert.equal(result.publishable,false);
  }
  const noClock={code:0,data:{symbol,intensityUnit:'modelIntensity',points:[]}};
  const {adapter}=setup(async()=>response(noClock));
  const result=await adapter.read({instrument,run_id:RUN,deadline_ts:T+5000});
  assert.equal(result.status,'CAPTURED_UNQUALIFIED');
  assert.equal(result.source_clock.update_time_ms,null); assert.equal(result.source_clock.refresh_window_ms,null);
  assert.equal(result.source_clock.inside_source_refresh_window,null);
});

test('HTTP/API/malformed and empty, missing or duplicate exact-symbol failures stay NOT_CHECKED without retry',async()=>{
  const cases=[
    [{code:100001,msg:'synthetic business error',data:[]},'BINGX_LEVELS_API_ERROR'],
    [{code:0,data:[]},'BINGX_LEVELS_EMPTY_RESPONSE'],
    [{code:0,data:{...row,symbol:'OTHER-USDT'}},'BINGX_LEVELS_EXACT_SYMBOL_ROW_MISSING'],
    [{code:0,data:[row,{...row}]},'BINGX_LEVELS_DUPLICATE_EXACT_MATCH'],
    [{code:0,data:[row,null]},'BINGX_LEVELS_MALFORMED_PAYLOAD'],
    [{code:0,data:{...row,points:{price:'1'}}},'BINGX_LEVELS_MALFORMED_PAYLOAD'],
    [null,'BINGX_LEVELS_MALFORMED_PAYLOAD']
  ];
  for(const [payload,reason] of cases){
    const fetchImpl=payload===null
      ? async()=>new Response('{', {status:200,headers:{'content-type':'application/json'}})
      : async()=>response(payload);
    const {adapter,calls}=setup(fetchImpl);
    const result=await adapter.read({instrument,run_id:RUN,deadline_ts:T+5000});
    assert.equal(result.status,'NOT_CHECKED'); assert.equal(result.reason,reason);
    assert.equal(calls.length,1); assert.equal(result.publishable,false); assert.equal(result.absolute_magnitude_value,null);
    if(reason==='BINGX_LEVELS_API_ERROR')assert.equal(result.source_api_code,100001);
    assert.notEqual(result.reason,'UNSUPPORTED_CONFIRMED');
  }
  for(const [status,reason] of [[403,'BINGX_HTTP_403_FORBIDDEN'],[429,'BINGX_HTTP_429_RATE_LIMITED'],
    [500,'BINGX_HTTP_NON_200']]){
    const failed=setup(async()=>response(body,status));
    const result=await failed.adapter.read({instrument,run_id:RUN,deadline_ts:T+5000});
    assert.equal(result.status,'NOT_CHECKED'); assert.equal(result.reason,reason);
    assert.equal(result.receipts[0].http_status,status); assert.equal(failed.calls.length,1);
  }
});

test('exact binding, credentials and run scope guards stop before dispatch',async()=>{
  for(const candidate of [{...instrument,asset_id:'BINGX_UNDERLYING:OTHER'},
    {...instrument,native_contract_id:'999'}, {...instrument,venue:'OTHER'}]){
    const h=setup(async()=>response(body));
    const result=await h.adapter.read({instrument:candidate,run_id:RUN,deadline_ts:T+5000});
    assert.equal(result.status,'NOT_CHECKED'); assert.equal(result.reason,'BINGX_FULL_INSTRUMENT_BINDING_REQUIRED');
    assert.equal(h.calls.length,0);
  }
  const noCred=setup(async()=>response(body),RUN,()=>T,false);
  assert.equal((await noCred.adapter.read({instrument,run_id:RUN,deadline_ts:T+5000})).reason,
    'BINGX_READ_CREDENTIALS_UNAVAILABLE');
  const wrongRun=setup(async()=>response(body));
  assert.equal((await wrongRun.adapter.read({instrument,run_id:NEXT,deadline_ts:T+5000})).reason,
    'BINGX_RUN_SCOPE_ID_REQUIRED_OR_MISMATCH');
  assert.equal(noCred.calls.length,0); assert.equal(wrongRun.calls.length,0);
});
