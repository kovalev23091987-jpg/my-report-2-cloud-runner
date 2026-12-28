"""Atomic, offline, after-finalization replay. Nothing here opens a connection."""
import os
import fcntl
import tempfile
import copy
from common import *

PLAN = digest(RULES)
TRAIN_END = int(datetime(2027,1,16,tzinfo=MSK).timestamp()*1000)
CHANNELS = ['PRICE15_OPEN_V1','DELTA_OI_OBSERVED','OBSERVED_EXPOSURE','FORCED_CLOSE','TOUCH','PLAN_ACK_THEN_EXIT']


def blank(mode):
    require(mode in ('ARTIFICIAL','OBSERVED'), 'CLASS')
    return dict(plan=PLAN, mode=mode, snapshots={}, waves={}, labels={}, conflicts={},
                versions={}, invalid={}, current=None, frozen=None, sequence=[], skipped={},
                last=0, automatic_promotion=False, telegram=False)


def verify(s):
    require(s['plan']==PLAN and not s['automatic_promotion'] and not s['telegram'], 'REGISTER')
    for key,v in s['versions'].items():
        require(key==digest(v) and (v['parent'] is None or v['parent'] in s['versions']), 'INVALID_VERSION')
    for name in ['current','frozen']:
        ptr = s[name]
        require(ptr is None or (ptr in s['versions'] and ptr not in s['invalid']), 'BAD_POINTER')


def load_state(path, mode):
    if not path.exists():
        return blank(mode)
    e = json.loads(path.read_bytes())
    require(digest(e['state'])==e['digest'] and e['state']['mode']==mode,'STORE_CHANGED')
    verify(e['state'])
    return e['state']


def write_state(path, s):
    verify(s)
    data = packed(dict(state=s, digest=digest(s)))
    with tempfile.NamedTemporaryFile(dir=path.parent,delete=False) as t:
        temp = Path(t.name)
        try:
            t.write(data)
            t.flush()
            os.fsync(t.fileno())
            require(temp.read_bytes()==data, 'WRITE_VERIFY')
            os.replace(temp,path)
            folder = os.open(path.parent,os.O_RDONLY)
            try:
                os.fsync(folder)
            finally:
                os.close(folder)
        finally:
            temp.unlink(missing_ok=True)


def observed(e, mode, when):
    require(e['sha256']==digest(e['fact']), 'EVIDENCE_DIGEST')
    f = e['fact']
    require(f['origin']==mode and f['source']=='BINGX_NATIVE_1M_CLOSED' and f['complete'] is True
            and f['evidence_ref'] and f['clock_ref'] and f['clock_unit']=='UTC_MS', 'SOURCE')
    m=f['market']
    require(all(type(m[k]) is str and m[k].strip() for k in
                ('instrument','contract_id','revision','asset','base','quote','settle','volume_unit','asset_proof')),
            'IDENTITY')
    require(m['quote']==m['settle']=='USDT' and m['volume_unit']=='BASE'
            and m['instrument']=='BINGX:USDT_M:'+m['contract_id']+':'+m['base']+'-USDT', 'UNIT')
    require(all(type(f[k])==int and f[k]>10**12 for k in ('event','received','known','cut'))
            and f['event']<=f['received']<=f['known']<=when, 'LATE_OR_FUTURE')
    require(f['wave'] and f['rules'] and f['target']==TARGET, 'BINDING')
    return f


def identity(f):
    m=f['market']
    return digest([m['instrument'],m['revision'],m['asset'],f['wave'],f['cut'],TARGET,f['rules']])


def clip_capsule(c, prior):
    require(type(prior.get('features'))==int and type(prior.get('bytes'))==int
            and 0<=prior['features']<=48 and 0<=prior['bytes']<=65536,'SPACE_UNKNOWN')
    return prior['features']+6<=48 and prior['bytes']+len(packed(c))<=65536


def verify_delivery_link(f, when):
    """Check structure only; observed batches still need separately reviewed originals and admission."""
    d=f.get('delivery_link')
    require(type(d) is dict, 'DELIVERY_MISSING')
    require(d.get('state')=='SENT' and d.get('mode')=='AUTO' and d.get('run_purpose')=='PRODUCTION',
            'DELIVERY_PURPOSE')
    require(d.get('run_id')==f.get('run_id') and d.get('analysis_key')==f.get('original_key')
            and d.get('instrument_id')==f['market']['instrument'] and d.get('analysis_ts')==f['cut']
            and d.get('mode')==f.get('mode') and d.get('source_value_json_sha256')==f.get('source_value_json_sha256'),
            'DELIVERY_BINDING')
    for k in ('run_id','analysis_key','instrument_id','card_id','message_id','recipient'):
        require(type(d.get(k)) is str and d[k].strip(), 'DELIVERY_ID')
    for k in ('analysis_ts','send_started_ts','ack_received_ts'):
        require(type(d.get(k)) is int and d[k]>10**12, 'DELIVERY_CLOCK')
    require(d['analysis_ts']<=d['send_started_ts']<=d['ack_received_ts']<=when, 'DELIVERY_CLOCK')
    for k in ('text_hash','saved_delivery_json_sha256','source_value_json_sha256'):
        v=d.get(k)
        require(type(v) is str and len(v)==64 and all(c in '0123456789abcdef' for c in v), 'DELIVERY_DIGEST')
    return d


def capture(s,e,when):
    from fit_bridge import predict, convert
    f=observed(e,s['mode'],when)
    key=identity(f)
    if key in s['snapshots']:
        require(s['snapshots'][key]['sha']==e['sha256'], 'CHANGED_CUT')
        return
    delivery=verify_delivery_link(f,when) if s['mode']=='OBSERVED' else None
    cut=f['cut']
    wave=digest([f['market']['asset'],f['wave']])
    require(f['event']<=f['received']<=f['known']<=cut<=when, 'DECISION_CUTOFF')
    require(f['event']==cut//MINUTE*MINUTE and cut<f['expires']
            and f['mode'] in ('AUTO','MANUAL') and f['eligible'] is True, 'STALE_CUT')
    # Price used only for the opening gap; it is not a regressor.
    p=f['price']
    require(p['instrument']==f['market']['instrument'] and p['proof'] and number(p['value'])>0
            and p['event']<=p['received']<=p['known']<=cut<p['expires'], 'STALE_PRICE')
    part=fold(cut)
    require(part!='excluded' and f['market']['base']!='IDOL' and not f.get('prior_experiment'), 'HOLDOUT_GUARD')
    if wave in s['waves']:
        s['skipped'][key]=dict(reason='REPEAT_WAVE',phase=part,cut=cut)
        return
    c=dict(wave=f['wave'],cut=cut,market=f['market'],mode=f['mode'],rules=f['rules'],sha=e['sha256'],
           original=f['evidence_ref'],p0=p['value'],target=TARGET,phase=part,regimes=f['regimes'],
           **factors(f['rows'],cut))
    if delivery is not None:
        c['delivery_link']=delivery
    c['row']=convert(f,e['sha256'],c)
    model = s['current'] if part=='training' else s['frozen']
    c.update(model=model,prediction=None,reason='UNTRAINED')
    if model is not None:
        v=s['versions'][model]
        require(v['as_of']<cut, 'FUTURE_MODEL')
        c['prediction']=predict(v['fit'],c['row'])
        c['reason']=c['prediction']['reason']
    if not clip_capsule(c,f['prior']):
        s['skipped'][key]=dict(reason='NO_SPACE',phase=part,cut=cut)
        s['waves'][wave]=key
        return
    s['snapshots'][key]=c
    s['waves'][wave]=key


def add_price(s,e,when):
    f=observed(e,s['mode'],when)
    key=identity(f)
    c=s['snapshots'].get(key)
    require(c and f['original_key']==c['row']['original_key'] and f['market']==c['market'] and f['event']==period(c['cut'])[1]
            and f['evidence_ref']!=c['original'], 'OUTCOME_ID_OR_INTERVAL')
    from fit_bridge import close_path
    row=outcome(c,f['rows'])
    row['label']=close_path(f,e['sha256'],c)
    versions=s['labels'].setdefault(key,{})
    # Two receipts for identical bars count only once, regardless of export ID.
    if row['prices'] in versions:
        return
    versions[row['prices']]=dict(**row,sha=e['sha256'],known=f['known'],accepted=when,
                                 ref=f['evidence_ref'],source=f['source'])
    if len(versions)>1:
        s['conflicts'][key]=sorted(versions)
        for k,v in s['versions'].items():
            if key in v['members']:
                s['invalid'].setdefault(k,[]).append(key)
                if s['current']==k:
                    s['current']=None
                if s['frozen']==k:
                    s['frozen']=None


def train(s,when):
    from fit_bridge import fit
    samples=[]
    for k in sorted(s['labels']):
        c=s['snapshots'][k]
        if k not in s['conflicts'] and c['phase']=='training':
            label=next(iter(s['labels'][k].values()))
            samples.append(dict(row=dict(c['row'],label=label['label']),id=k,asset=c['market']['asset'],wave=c['wave'],x=c['x'],y=label['y'],
                                decision_sha=c['sha'],target_sha=label['sha'],known=label['accepted']))
    if not samples:
        return
    fitted=fit(samples,when)
    require(digest(fitted)==digest(fit(samples,when)), 'NOT_REPRODUCIBLE')
    v=dict(as_of=when, plan=PLAN, target=TARGET, parent=s['current'], members=[r['id'] for r in samples],
           rows_sha=digest(samples), n=len(samples),fit=fitted,mode=s['mode'],status='RESEARCH_ONLY')
    k=digest(v)
    s['versions'][k]=v
    s['current']=k


def event(s,b):
    when=b['as_of']
    require(type(when)==int and when>s['last'], 'NON_MONOTONE_BATCH')
    if s['last']<TRAIN_END<=when:
        s['frozen']=s['current']
    # Snapshots are sealed before any labels from the same batch enter training.
    for e in b['decisions']:
        capture(s,e,when)
    prior=digest(s['labels'])
    for e in b['answers']:
        add_price(s,e,when)
    if prior!=digest(s['labels']) and any(s['snapshots'][identity(e['fact'])]['phase']=='training' for e in b['answers']):
        train(s,when)
    s['last']=when


def process(path,mode,batches,now,*,enabled=False,interrupt=None,rollback=None):
    """Pin each local batch externally. Hashing verifies linkage, not provider rights."""
    if not enabled:
        return {'status':'OFF'}
    # No approved prospective batch yet. Supply verified digests through a separately reviewed release.
    require(mode=='ARTIFICIAL' or not batches, 'NO_APPROVED_OBSERVED_BATCH')
    require(len(batches)<=512 and not (batches and rollback),'SCOPE')
    require(type(now) is int and (mode=='ARTIFICIAL' or now<=int(datetime.now().timestamp()*1000)), 'NOW')
    with path.with_suffix('.lock').open('a+b') as lock:
        fcntl.flock(lock,fcntl.LOCK_EX)
        s=load_state(path,mode)
        original=digest(s)
        if rollback:
            require(rollback in s['versions'] and rollback not in s['invalid'], 'CANNOT_ROLL_BACK')
            require(now>=s['last'], 'BEFORE_LAST')
            if s['current']!=rollback:
                s['sequence'].append(dict(rollback=rollback,previous=s['current'],at=now))
                s['current']=rollback
                s['last']=now
        for expected,b in batches:
            require(expected==digest(b) and b['mode']==mode and b['schema']==RULES['schema']
                    and b['as_of']<=now and len(b['decisions'])+len(b['answers'])<=128, 'BATCH')
            if any(row.get('batch')==expected for row in s['sequence']):
                continue
            if b['as_of']<s['last']:
                continue
            if b['as_of']==s['last']:
                # Ignore redelivery with a different wrapper only if every fact already exists.
                seen={c['sha'] for c in s['snapshots'].values()}
                seen.update(l['sha'] for v in s['labels'].values() for l in v.values())
                require(all(e['sha256']==digest(e['fact']) and e['sha256'] in seen
                            for e in b['decisions']+b['answers']),'SAME_BATCH_CLOCK')
                continue
            event(s,b)
            s['sequence'].append(dict(batch=expected,cut=b['as_of'],version=s['current']))
        if original!=digest(s):
            if interrupt:
                interrupt(copy.deepcopy(s))
            write_state(path,s)
        return report(s)


def report(s):
    counts={t:0 for t in CHANNELS}
    counts[TARGET]=len(s['labels'])-len(s['conflicts'])
    return dict(status='INCONCLUSIVE',sha=digest(s),current=s['current'], frozen=s['frozen'],
                cases=len(s['snapshots']),pending=len(s['snapshots'])-len(s['labels']),
                conflicts=len(s['conflicts']),invalidated=len(s['invalid']),labels=counts,
                versions=len(s['versions']),skipped=len(s['skipped']),publishable=False,
                magnitude_value=None,size_class=None,map_zones=[])


if __name__=='__main__':
    import argparse
    parser=argparse.ArgumentParser(description='Offline replay of retained, reviewed local envelopes only')
    parser.add_argument('mode',choices=('OBSERVED','ARTIFICIAL'))
    parser.add_argument('manifest',type=Path)
    parser.add_argument('sha256')
    parser.add_argument('--apply-local',action='store_true')
    parser.add_argument('--rollback')
    args=parser.parse_args()
    manifest=read(args.manifest,args.sha256)
    folder=ROOT/'verified'/args.mode
    if args.apply_local:
        folder.mkdir(parents=True,exist_ok=True)
    print(packed(process(folder/'state.json',args.mode,manifest['batches'],
                         manifest['as_of'],enabled=args.apply_local,rollback=args.rollback)).decode())
