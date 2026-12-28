"""Independent offline check against both handoffs. Never open January's test set here."""
from common import *
from comparison import brier,macro,diagnostics,grouping,interval
from fit_bridge import algorithm, MODULE
from collections import Counter
from itertools import combinations
from statistics import mean

ANA=MODULE.parent
SRC=PROJECT/'handoffs/sources/LEARN_SOURCE_20261221_V1'


def verify_peers():
    a=algorithm()
    archive=json.loads((ROOT/'CAPSULES.private.json').read_bytes())
    source=json.loads((SRC/'SOURCE_ROWS.json').read_bytes())
    s={r['row_sha256']:r for r in source['rows'] if r['origin']=='SAVED_435_443'}
    snapshots={r['original_sha256']:r for r in json.loads((ANA/'SNAPSHOTS.json').read_bytes())}
    require(len(archive)==len(s)==len(snapshots)==9,'LOST_DECISION')
    for c in archive:
        row,v=s[c['digest']],snapshots[c['digest']]
        require(c['key']==v['original_key'] and c['known_at']==v['saved_ms']==row['saved_ms'] and
                row['source_sha256']==v['source_sha256'] and v['asset_id']==c['market']['asset_id']==row['asset_id'] and
                row['key']==dict(instrument_id=c['market']['instrument_id'],wave_id=c['wave'],cutoff_ms=c['cut']) and
                (v['instrument_id'],v['wave_id'],v['cutoff_ms'])==(c['market']['instrument_id'],c['wave'],c['cut']),
                'UNMATCHED_ORIGINAL')
        require(row['oi']['status']==row['concentration']['status']=='UNKNOWN' and not row['publication'],'SUBSTITUTION')
        if c['market']['base'] in ('CYS','POWER'):
            require(row['alignment']['common_count']==304,'MISALIGNED_MINUTES')
    metrics=json.loads((ANA/'METRICS.json').read_bytes())
    require(not metrics['publication_allowed'] and not metrics['independent_prospective_windows']
            and not metrics['oi']['verified_pairs'] and all(not r['publishable'] and r['mass'] is None for r in metrics['h']),
            'NO_REAL_SIZE')
    reference=json.loads((INPUT/'WINDOW_RESULT.json').read_bytes())['score_by_model']
    require(all(abs(metrics['legacy_metrics'][k]-reference[k])<1e-6 for k in ('M0','M1','M2','M3')), 'REPRODUCTION')
    def part(name):
        return [json.loads(line) for line in (ANA/name).read_bytes().splitlines()]
    train,test=part('TRAINING_ROWS.jsonl'),part('REFERENCE_WINDOWS.jsonl')
    require((len(train),len(test))==(43,71) and len({a.window_id(r) for r in train+test})==114,'COUNT')
    require({r['asset_id'] for r in train}.isdisjoint(r['asset_id'] for r in test),'REPEATED_ASSET')
    require(max(r['label']['proof']['known_ms'] for r in train)+RULES['design']['embargo_ms']<=
            min(r['features']['window_start_ms'] for r in test),'EMBARGO')
    model={}
    for title,name in [('control','M1'),('variant','M1_VOLUME_EFF')]:
        k=metrics['price_metrics'][name]['model_id']
        m=a.restore_version(ANA/'models',k)
        require(m['development_only'] and m['config']['variant']==name and
                m['config']['target_version']==a.PRICE_TARGET and len(m['training_manifest'])==43,'MODEL')
        require({t['row_sha256'] for t in m['training_manifest']}=={a.digest(r) for r in train},'WRONG_TRAIN')
        model[title]=m
    out=[]
    for row in test:
        f=row['features']
        require(f['proof']['source_sha256'] in snapshots and row['label']['data']['start_basis']=='FIRST_FULL_OPEN',
                'WINDOW_NOT_BOUND')
        unlabelled=dict(row,label=None)
        predicted={k:a.predict(m,unlabelled,allow_development=True)['probabilities'] for k,m in model.items()}
        y,_=a.target(row,as_of_ms=metrics['evaluate_as_of_ms'],allow_development=True)
        loss={k:brier(p,y) for k,p in predicted.items()}
        out.append(dict(id=a.window_id(row),asset=row['asset_id'],wave=row['wave_id'],cut=row['cutoff_ms'],
                        day=str(datetime.fromtimestamp(row['cutoff_ms']/1000,MSK).date()),y=y,
                        **predicted,err0=loss['control'],err1=loss['variant'],delta=loss['variant']-loss['control'],
                        r=float(f['r0_decimal']),direction=f['direction'],strength=float(f['values'][0]),
                        interaction=float(f['values'][5])))
    changes=Counter('harmed' if r['delta']>0 else 'helped' if r['delta']<0 else 'unchanged' for r in out)
    expected=metrics['price_metrics']['M1_VOLUME_EFF']
    require(all(changes[k]==v for k,v in expected['paired_counts'].items()) and
            abs(macro(out,'err1')-expected['model_error'])<1e-9,'RESULT_MISMATCH')
    asset_delta={asset:mean(r['delta'] for r in rr) for asset,rr in grouping(out,'asset').items()}
    top=min(asset_delta,key=asset_delta.get)
    # Choose one pair per market using only pre-label quantities. No independent rows are created.
    pairs=[]
    for asset,rr in grouping(out,'asset').items():
        possible=[(x,y) for x,y in combinations(rr,2) if x['direction']==y['direction'] and
                  abs(x['cut']-y['cut'])>=90*MINUTE and x['interaction']!=y['interaction']]
        if not possible:
            continue
        def distance(pair):
            x,y=pair
            return abs(log(x['r']/y['r']))+abs(log(x['strength']/y['strength']))
        x,y=min(possible,key=distance)
        pairs.append(dict(market=asset,gap=distance((x,y)),first=x,second=y))
    result=dict(domain='DEVELOPMENT_RECONSTRUCTION_ONLY',unseen_trials=0,originals_joined=9,
        missing=source['summary'],legacy=metrics['legacy_metrics'],training=43,comparison=71,
        waves=len({r['wave'] for r in out}),assets=len(asset_delta),days=len(grouping(out,'day')),
        control=macro(out,'err0'),alternative=macro(out,'err1'),delta=macro(out,'delta'),change=changes,
        by_asset=asset_delta,excluded_best=top,without_best=macro([r for r in out if r['asset']!=top],'delta'),
        interval=interval(out),calibration={k:diagnostics(out,k) for k in model},matched_examples=len(pairs),
        worst=sorted(out,key=lambda r:-r['delta'])[0]['delta'],influence_on_card=False,decision='INCONCLUSIVE',
        attribution='PRICE_ONLY',map_eligible=0,actual_forced_labels=0,paid_calls=0)
    require(result['interval'] is None,'TOO_FEW')
    (ROOT/'PAIRS.private.json').write_bytes(packed(pairs))
    (ROOT/'COMPARISON.json').write_bytes(packed(result))
    print({k:v for k,v in result.items() if k not in ('calibration','missing','by_asset','legacy')})

if __name__=='__main__':
    verify_peers()
