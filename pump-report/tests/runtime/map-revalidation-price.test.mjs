import test from 'node:test';
import assert from 'node:assert/strict';
import {MemoryStore} from '../../runtime/store.mjs';
import {createDelivery} from '../../runtime/delivery.mjs';
import {sendSavedTelegram} from '../../runtime/telegram-send.mjs';
import {revalidatePumpCard} from '../../runtime/worker.mjs';
import {textHash} from '../../runtime/text-hash.mjs';
import {analyzePump,renderPumpCard} from '../../analytics/index.mjs';
import {selectZones} from '../../analytics/zones.mjs';
import {START_PROFILE} from '../../profile/start-v1.mjs';
import {fact,input,instrument,zone,T} from '../analytics/fixtures.mjs';

function mappedAnalysis(reference_price=100,lower=110){
  const raw=zone('UP',lower,lower+5,{venue:'BINGX',market_id:instrument.instrument_id,price_comparability:null});
  const liquidations=selectZones({status:'USABLE',zones:[raw]},instrument,reference_price,1,T,START_PROFILE);
  assert.equal(liquidations.map_mode,'WITH_MAP');
  return {ready:true,automatic_eligible:true,wave_id:'ARTIFICIAL_MAP_REVALIDATION',instrument:{...instrument},reference_price,liquidations,
    plan:{potential_pct:{minimum:10,maximum:20,basis:'GROSS_ENTRY_TO_EXIT_NOT_EXECUTED_PROFIT'}},card_text:`Ликвидации сверху: ${lower}–${lower+5} — большая, ARTIFICIAL.\n`};
}

test('final revalidated P0 reaches the Telegram guard and blocks an immutable map that fell inside 10%',async()=>{
  const now=T,original=mappedAnalysis(100,110),store=new MemoryStore();let reservations=0,http=0,passedPrice=null;
  const budget={reserve:async()=>{reservations++;return {state:'RESERVED'};},finalize:async receipt=>{receipt.state='CONFIRMED';}};
  const delivery=createDelivery({store,recipient:'ARTIFICIAL',clock:()=>now,
    revalidate:async()=>({valid:true,reference_price:100.1,reference_price_expires_ts:now+20000}),
    send:async args=>{passedPrice=args.revalidated_reference_price;return sendSavedTelegram({budget,token:'ARTIFICIAL',recipient:args.recipient,text:args.text,
      card:await store.get('pump:card:'+args.card_id),clock:()=>now,revalidated_reference_price:args.revalidated_reference_price,
      revalidated_reference_price_expires_ts:args.revalidated_reference_price_expires_ts,
      fetch_impl:async()=>{http++;return {ok:true,status:200,json:async()=>({ok:true,result:{message_id:1,chat:{id:'ARTIFICIAL'},text:args.text}})};}});}});
  const queued=await delivery.enqueue(original,{mode:'MANUAL',expires_ts:now+30000});
  const result=await delivery.dispatch(queued.card_id),saved=await store.get('pump:card:'+queued.card_id);
  assert.equal(passedPrice,100.1);
  assert.equal(result.state,'ERROR');
  assert.equal(saved.reason,'SEND_REFUSED_BEFORE_HTTP');
  assert.equal(reservations,0);
  assert.equal(http,0);
});

test('a mapped card refuses a missing revalidated P0 before any budget reservation',async()=>{
  let reservations=0,http=0;
  const budget={reserve:async()=>{reservations++;return {state:'RESERVED'};},finalize:async()=>{}};
  await assert.rejects(()=>sendSavedTelegram({budget,token:'ARTIFICIAL',recipient:'ARTIFICIAL',text:'Ликвидации сверху: 110–115 — большая, ARTIFICIAL.\n',clock:()=>T,
    card:{mode:'MANUAL',card_id:'ARTIFICIAL_MISSING_P0',expires_ts:T+30000,analysis:mappedAnalysis()},
    fetch_impl:async()=>{http++;throw Error('MUST_NOT_FETCH');}}),/PUBLICATION_MAP_REVALIDATION_PRICE_REQUIRED/);
  assert.equal(reservations,0);
  assert.equal(http,0);
});

test('rounded text boundary is checked against the fresh P0, not only the raw zone',async()=>{
  const analysis=mappedAnalysis(100,110.00000014);let reservations=0,http=0;
  const budget={reserve:async()=>{reservations++;return {state:'RESERVED'};},finalize:async()=>{}};
  const text='Ликвидации сверху: 110.0000001–115.0000001 — большая, ARTIFICIAL.\n';
  await assert.rejects(()=>sendSavedTelegram({budget,token:'ARTIFICIAL',recipient:'ARTIFICIAL',text,clock:()=>T,
    revalidated_reference_price:100.0000001,revalidated_reference_price_expires_ts:T+30000,
    card:{mode:'MANUAL',card_id:'ARTIFICIAL_ROUNDED_MAP',expires_ts:T+30000,analysis},
    fetch_impl:async()=>{http++;throw Error('MUST_NOT_FETCH');}}),/PUBLICATION_MAP_DISPLAYED_DISTANCE_BELOW_10_PERCENT_P0/);
  assert.equal(reservations,0);
  assert.equal(http,0);
});

test('printed spacing is checked exactly and a correctly spaced two-sided map may send',async()=>{
  const p0=100,liquidations=selectZones({status:'USABLE',zones:[
    zone('UP_NEAR',110,112,{venue:'BINGX',market_id:instrument.instrument_id,price_comparability:null}),
    zone('UP_FAR',125,127,{venue:'BINGX',market_id:instrument.instrument_id,price_comparability:null}),
    zone('DOWN_NEAR',85,90,{venue:'BINGX',market_id:instrument.instrument_id,price_comparability:null}),
    zone('DOWN_FAR',73,75,{venue:'BINGX',market_id:instrument.instrument_id,price_comparability:null})
  ]},instrument,p0,1,T,START_PROFILE);
  assert.equal(liquidations.zones_up.length,2);assert.equal(liquidations.zones_down.length,2);
  const analysis={...mappedAnalysis(p0,110),liquidations};let http=0,reserved=0;
  const budget={reserve:async()=>{reserved++;return {state:'RESERVED'};},finalize:async r=>{r.state='CONFIRMED';}};
  const text='Ликвидации сверху: 110–112 — большая, ARTIFICIAL; 125–127 — большая, ARTIFICIAL.\nЛиквидации снизу: 85–90 — большая, ARTIFICIAL; 73–75 — большая, ARTIFICIAL.\n';
  const sent=await sendSavedTelegram({budget,token:'ARTIFICIAL',recipient:'ARTIFICIAL',text,clock:()=>T,
    revalidated_reference_price:p0,revalidated_reference_price_expires_ts:T+30000,
    card:{mode:'MANUAL',card_id:'ARTIFICIAL_TWO_SIDED_MAP',expires_ts:T+30000,analysis},
    fetch_impl:async()=>{http++;return {ok:true,status:200,json:async()=>({ok:true,result:{message_id:1,chat:{id:'ARTIFICIAL'},text}})};}});
  assert.equal(sent.ok,true);assert.equal(reserved,1);assert.equal(http,1);
  let partialReservations=0,partialHttp=0;
  await assert.rejects(()=>sendSavedTelegram({budget:{reserve:async()=>{partialReservations++;return {state:'RESERVED'};},finalize:async()=>{}},
    token:'ARTIFICIAL',recipient:'ARTIFICIAL',text:'Ликвидации сверху: 110–112 — большая, ARTIFICIAL; 125–127 — большая, ARTIFICIAL.\n',clock:()=>T,
    revalidated_reference_price:p0,revalidated_reference_price_expires_ts:T+30000,
    card:{mode:'MANUAL',card_id:'ARTIFICIAL_PARTIAL_MAP',expires_ts:T+30000,analysis},
    fetch_impl:async()=>{partialHttp++;throw Error('MUST_NOT_FETCH');}}),/PUBLICATION_MAP_DISPLAYED_SIDE_MISSING/);
  assert.equal(partialReservations,0);assert.equal(partialHttp,0);
});

test('a renderer-omitted optional map does not block the ordinary card',async()=>{
  const savedInput=input();savedInput.liquidations={status:'USABLE',zones:[zone('UP',123.3,124.3,{venue:'BINGX',market_id:instrument.instrument_id,price_comparability:null})]};
  const analysis=analyzePump(savedInput);assert.equal(analysis.ready,true);assert.equal(analysis.liquidations.map_mode,'WITH_MAP');
  const withoutMap={...analysis,liquidations:{...analysis.liquidations,map_mode:'WITHOUT_MAP',zones_up:[],zones_down:[]}},text=renderPumpCard(withoutMap);
  assert.doesNotMatch(text,/Ликвидации сверху:|Ликвидации снизу:/);
  const budget={reserve:async()=>({state:'RESERVED'}),finalize:async r=>{r.state='CONFIRMED';}};let http=0;
  const sent=await sendSavedTelegram({budget,token:'ARTIFICIAL',recipient:'ARTIFICIAL',text,clock:()=>T,
    card:{mode:'MANUAL',card_id:'ARTIFICIAL_MAP_OMITTED',expires_ts:T+30000,analysis},
    fetch_impl:async()=>{http++;return {ok:true,status:200,json:async()=>({ok:true,result:{message_id:1,chat:{id:'ARTIFICIAL'},text}})};}});
  assert.equal(sent.ok,true);assert.equal(http,1);
});

test('arbitrary or partial map removal is refused before reservation',async()=>{
  const base=input();base.liquidations={status:'USABLE',zones:[zone('UP',123.3,124.3,{venue:'BINGX',market_id:instrument.instrument_id,price_comparability:null})]};
  const analysis=analyzePump(base);assert.equal(analysis.liquidations.map_mode,'WITH_MAP');let reservations=0,http=0;
  const budget={reserve:async()=>{reservations++;return {state:'RESERVED'};},finalize:async()=>{}};
  await assert.rejects(()=>sendSavedTelegram({budget,token:'ARTIFICIAL',recipient:'ARTIFICIAL',text:'card with removed map',clock:()=>T,
    card:{mode:'MANUAL',card_id:'ARTIFICIAL_NONCANONICAL_OMISSION',expires_ts:T+30000,analysis},
    fetch_impl:async()=>{http++;throw Error('MUST_NOT_FETCH');}}),/PUBLICATION_MAP_OMISSION_NOT_CANONICAL/);
  assert.equal(reservations,0);assert.equal(http,0);
});

test('printed adjacent gap fails even when both raw zones still pass at fresh P0',async()=>{
  const p0=100.0000001,raw=[
    zone('UP_NEAR',110.0000002,112.00000015,{venue:'BINGX',market_id:instrument.instrument_id,price_comparability:null}),
    zone('UP_FAR',122.00000024,124,{venue:'BINGX',market_id:instrument.instrument_id,price_comparability:null})
  ];
  const liquidations=selectZones({status:'USABLE',zones:raw},instrument,p0,1,T,START_PROFILE);
  assert.equal(liquidations.zones_up.length,2);
  const analysis={...mappedAnalysis(p0,raw[0].lower),liquidations};let reservations=0,http=0;
  const budget={reserve:async()=>{reservations++;return {state:'RESERVED'};},finalize:async()=>{}};
  const text='Ликвидации сверху: 110.0000002–112.0000002 — большая, ARTIFICIAL; 122.0000002–124 — большая, ARTIFICIAL.\n';
  await assert.rejects(()=>sendSavedTelegram({budget,token:'ARTIFICIAL',recipient:'ARTIFICIAL',text,clock:()=>T,
    revalidated_reference_price:p0,revalidated_reference_price_expires_ts:T+30000,
    card:{mode:'MANUAL',card_id:'ARTIFICIAL_ROUNDED_GAP',expires_ts:T+30000,analysis},
    fetch_impl:async()=>{http++;throw Error('MUST_NOT_FETCH');}}),/PUBLICATION_MAP_DISPLAYED_SPACING_BELOW_10_PERCENT_P0/);
  assert.equal(reservations,0);assert.equal(http,0);
});

test('revalidatePumpCard checks printed zones at fresh BingX price and ignores an omitted optional map',async()=>{
  const check=async({lower,mapDisplayed=true})=>{
    const savedInput=input();
    savedInput.liquidations={status:'USABLE',zones:[zone('UP',lower,lower+1,{venue:'BINGX',market_id:instrument.instrument_id,price_comparability:null})],coverage:{status:'CONTROLLED'}};
    const savedAnalysis=analyzePump(savedInput);assert.equal(savedAnalysis.ready,true);assert.equal(savedAnalysis.reference_price,112);
    const key='pump:analysis:'+await textHash(JSON.stringify(savedAnalysis)),store=new MemoryStore();
    await store.set(key,{analysis:savedAnalysis,input:savedInput});
    const noMapAnalysis={...savedAnalysis,liquidations:{...savedAnalysis.liquidations,map_mode:'WITHOUT_MAP',zones_up:[],zones_down:[]}};
    const card={analysis:{...savedAnalysis,source_input_key:key},text:mapDisplayed?savedAnalysis.card_text:renderPumpCard(noMapAnalysis),mode:'MANUAL',expires_ts:T+30000};
    const now=T+1000,updatedFacts={price:fact('price',112.01,'USDT_PER_BASE',now),orderbook:fact('orderbook',savedInput.facts.orderbook.value,'USDT_PRICE_BASE_QUANTITY',now)};
    return revalidatePumpCard({card,store,sources:{getCore:async()=>({facts:updatedFacts})},clock:()=>now});
  };
  const stale=await check({lower:123.2});
  assert.equal(stale.valid,false);
  assert.equal(stale.reference_price,112.01);
  assert.equal(stale.reference_price_expires_ts,T+31000);
  assert.equal(stale.reason,'PUBLICATION_MAP_MINIMUM_DISTANCE_BELOW_10_PERCENT_P0');
  const stillValid=await check({lower:123.3});
  assert.equal(stillValid.valid,true);
  assert.equal(stillValid.reference_price,112.01);
  const omitted=await check({lower:123.2,mapDisplayed:false});
  assert.equal(omitted.valid,true);
  assert.equal(omitted.reference_price,112.01);
});

test('a revalidated P0 that expires before actual Telegram HTTP blocks the send',async()=>{
  let now=T,reserved=0,http=0,finalized=null;
  const budget={reserve:async()=>{reserved++;now=T+50;return {state:'RESERVED'};},finalize:async(receipt,meta)=>{finalized=meta;receipt.state='FINALIZED';}};
  await assert.rejects(()=>sendSavedTelegram({budget,token:'ARTIFICIAL',recipient:'ARTIFICIAL',text:'Ликвидации сверху: 110–115 — большая, ARTIFICIAL.\n',clock:()=>now,
    revalidated_reference_price:100,revalidated_reference_price_expires_ts:T+100,
    card:{mode:'MANUAL',card_id:'ARTIFICIAL_EXPIRED_P0',expires_ts:T+30000,analysis:mappedAnalysis()},
    native_tail:{beforeTelegram:()=>{now+=51;}},
    fetch_impl:async()=>{http++;throw Error('MUST_NOT_FETCH');}}),/PUBLICATION_MAP_REVALIDATION_PRICE_EXPIRED/);
  assert.equal(reserved,1);
  assert.equal(http,0);
  assert.equal(finalized.network_attempted,false);
});
