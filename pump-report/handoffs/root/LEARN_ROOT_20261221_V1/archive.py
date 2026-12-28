"""Read existing authenticated summaries and originals only. Never infer an ACK from READY."""
from common import *
from collections import Counter

ARCH = PROJECT / '.private/root-universal-check-20261221-v1'
PREV = PROJECT / '.private/root-ordinary-fix-20261221-v1'
pins = read(ARCH/'HANDOFF.json', 'b6829256f44773f8a924b92f066a1beaff826c73ef6219c65a6c8d6d39ba094f')['private_file_hashes']


def native(name):
    key = name+'.private.json'
    return read(ARCH/key, pins[key])['result'][0]['results']


def replay():
    require(sha256((PREV/'SHADOW_REGISTER.json').read_bytes()).hexdigest() == RULES['previous_shadow_sha'], 'OVERLAP')
    paired = {str(r['stats']['message']):r for r in read(PREV/'PAIRED.private.json','e14b22708e241cf4498ddba505a18b2106d7abcb984526f359a5f480e14ea72f')}
    summary = read(PREV/'REPLAY_122.json','30798b039804dc055608ded2e9ac0d98f6ea9094000042adb460684b3aa93564')
    runs = read(ARCH/'READ_ACK.json',pins['READ_ACK.json'])['rows']
    deep = {r['state_key']:r for i in range(0,122,25) for r in native('ANALYSIS'+str(i))}
    source = {r['state_key']:r['value_json'] for i in [0,3,6] for r in native('SOURCE'+str(i))}
    cards = {}
    for item in native('DELIVERIES'):
        c = json.loads(item['value_json'])
        ack = c['receipt']
        msg = str(c['message_id'])
        require(c['state']=='SENT' and str(ack['message_id'])==msg and ack['card_id']==c['card_id'] and
                c['text']==c['analysis']['card_text'] and sha256(c['text'].encode()).hexdigest()==c['text_hash']==ack['text_hash']
                and ack['recipient']==c['recipient'] and c['send_started_ts']<=ack['http_ack_received_ts'], 'ACK')
        k = c['analysis']['run_id']
        require(k not in cards and msg in paired, 'JOIN')
        cards[k] = dict(card_id=c['card_id'],message_id=msg,text_hash=c['text_hash'],
                        recipient=ack['recipient'],send_started_ts=c['send_started_ts'],
                        ack_received_ts=ack['http_ack_received_ts'],run_purpose=c['analysis']['run_purpose'],
                        mode=c['analysis']['mode'],run_id=k,
                        saved_delivery_json_sha256=sha256(item['value_json'].encode()).hexdigest())
    flow, windows, seen, plan = [], [], set(), Counter()
    for r in runs:
        pending = json.loads(r['deferred'] or '[]')
        require(r['N']+len(pending)==1 and r['M']==0, 'DENOMINATOR')
        if pending:
            flow.append(dict(run=r['id'], stage='DEFERRED', instrument=pending[0]['instrument_id'],
                             reason=pending[0]['source_coverage']['detail'], response=None))
            continue
        key = r['c0_0']
        z = deep[key]
        require(z['field0']==r['id'] and z['field2']==r['c0_1'] and z['field4']==r['c0_2'] and z['field15']=='OBSERVED', 'DEEP_JOIN')
        flow.append(dict(run=r['id'], original=key, instrument=z['field2'], stage='READY' if z['field4'] else 'CHECKED',
                         reason=z['field3'], decision_time=z['field1'], linked=bool(r['c0_7']), response=None,
                         coverage='SUMMARY_ONLY' if key not in source else 'ORIGINAL'))
        if key not in source:
            continue
        obj = json.loads(source[key],parse_float=D)
        a = obj['analysis']
        inp = obj['input']
        t = a['analysis_ts']
        u = a['instrument']
        require(t==inp['analysis_ts'] and a['run_id']==r['id'] and u['instrument_id']==z['field2'] and
                u['instrument_id']==inp['instrument']['instrument_id'] and obj['evidence_class']=='OBSERVED'
                and a['mode']=='AUTO' and a['run_purpose']=='PRODUCTION' and t<=obj['saved_ts'], 'ORIGIN')
        card = cards[r['id']]
        msg, text_hash, ack_at = card['message_id'],card['text_hash'],card['ack_received_ts']
        require(msg not in seen and sha256(a['card_text'].encode()).hexdigest()==text_hash
                and card['run_purpose']==a['run_purpose'] and card['mode']==a['mode'], 'RENDER')
        seen.add(msg)
        delivery=dict(state='SENT',run_purpose=card['run_purpose'],mode=card['mode'],run_id=card['run_id'],
                      analysis_key=key,instrument_id=u['instrument_id'],analysis_ts=t,
                      card_id=card['card_id'],message_id=card['message_id'],text_hash=text_hash,
                      recipient=card['recipient'],send_started_ts=card['send_started_ts'],
                      ack_received_ts=ack_at,saved_delivery_json_sha256=card['saved_delivery_json_sha256'],
                      source_value_json_sha256=sha256(source[key].encode()).hexdigest())
        plan['UNKNOWN' if paired[msg]['pair']['A'] is None else str(paired[msg]['pair']['A'])] += 1
        g = inp['facts']
        groups = {}
        for name,f in g.items():
            if not isinstance(f,dict):
                groups[name] = 'NO_FACT'
            elif f.get('status')!='USABLE':
                groups[name] = f.get('status','NO_STATUS')
            elif f.get('instrument_id')!=u['instrument_id'] or f.get('origin')!='OBSERVED':
                groups[name] = 'IDENTITY'
            elif not all(isinstance(f.get(k),int) for k in ('event_ts','received_ts','expires_ts')):
                groups[name] = 'CLOCK_UNKNOWN'
            elif f['event_ts']<=f['received_ts']<=t<f['expires_ts']:
                groups[name] = 'ARCHIVE_ONLY' if f.get('first_available') is None else 'CHECK_AVAILABILITY'
            else:
                groups[name] = 'CLOCK_INVALID'
        q = g['candles']
        gap = (t//MINUTE*MINUTE-q['event_ts'])//MINUTE
        why = 'MISSING_LAST_MINUTE' if gap else 'FIRST_AVAILABILITY_UNATTESTED'
        feat = None
        if not gap and groups['candles']=='ARCHIVE_ONLY' and groups['price']=='ARCHIVE_ONLY':
            rows = [[b[k] for k in ('open_ts','open','high','low','close','native_volume_decimal')] for b in q['value'][-75:]]
            require(all(b['closed'] and b['close_ts']<=t for b in q['value']), 'FUTURE')
            feat = factors(rows,t)
        windows.append(dict(key=key,digest=sha256(source[key].encode()).hexdigest(),cut=t,p0=str(a['reference_price']),
                            market={k:u[k] for k in ['instrument_id','asset_id','venue','market_type','base','quote','settle','identity_evidence_ref']},
                            wave=a['wave_id'],mode=a['mode'],rules=a['rules_version'],implementation=obj['implementation_sha256'],
                            groups=groups,model=None,forecast=None,known_at=obj['saved_ts'],message=msg,ack_at=ack_at,reason=why,
                            reconstructed=feat,delivery_link=delivery,trainable=False,independent=False,target=TARGET,y=None))
    totals = Counter(x['stage'] for x in flow)
    require(len(flow)==summary['runs'] and len(deep)==summary['checked'] and totals['READY']==summary['ready']
            and len(windows)==len(source)==len(cards)==9, 'COUNT')
    result = dict(domain='OBSERVED_AUTO_SELECTIONS_ONLY', entire_universe_complete=False, mode='DEVELOPMENT',
                  unique_runs=len({r['run'] for r in flow}), stages=totals, deep=len(deep),
                  denied_by_reason=Counter(x['reason'] for x in flow if x['stage']=='DEFERRED'),
                  no_full_input=len(deep)-len(source), linked=sum(bool(r.get('linked')) for r in flow),
                  distinct_verified_ack=len(cards), plan_A=plan, price15_open_known=0, forced_known=0, independent_known=0,
                  reconstructed=sum(r['reconstructed'] is not None for r in windows),
                  abstentions=Counter(r['reason'] for r in windows), same_wave_outcome_not_inferred=True,
                  source_digest=digest(flow), capsules_digest=digest(windows))
    return flow, windows, result


if __name__=='__main__':
    flow, windows, out = replay()
    for name,value in [('FLOW.private',flow),('CAPSULES.private',windows),('DECISIONS',out)]:
        (ROOT/(name+'.json')).write_bytes(packed(value))
    print(packed(out).decode())
