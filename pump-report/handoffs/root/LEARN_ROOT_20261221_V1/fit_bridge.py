"""Adapter to the audited ANALYTICS package. The registered two columns are indexes 0 and 5."""
from common import *
import importlib.util
import functools

MODULE = PROJECT/'handoffs/analytics/LEARN_ANALYTICS_20261221_V1/learn.py'
ANALYTICS_SHA = '30efe3a20fbb93ab50c6fa84a7fb98118e7188ed9295cb749f6eb4c9817afcf5'


@functools.lru_cache(maxsize=1)
def algorithm():
    raw=MODULE.read_bytes()
    require(sha256(raw).hexdigest()==ANALYTICS_SHA, 'LEARN_SHA')
    module = importlib.util.module_from_spec(importlib.util.spec_from_file_location('learn',MODULE))
    exec(compile(raw,str(MODULE),'exec'),module.__dict__)
    require(module.SCHEMA==RULES['schema'] and module.VARIANTS['M1_VOLUME_EFF']==(0,5), 'VERSION')
    return module


def attach(payload,f,sha):
    mock=f['origin']=='ARTIFICIAL'
    return algorithm().seal(payload,binding=dict(original_key=f['original_key'],wave_id=f['wave'],cutoff_ms=f['cut']),event_ms=f['event'],received_ms=f['received'],
                            first_available_ms=f['known'],evidence_ref=f['evidence_ref'],
                            source_sha256=sha, origin='SYNTHETIC' if mock else 'OBSERVED',
                            archived_ms=f['known'] if mock else None)


def convert(f,sha,root):
    a=algorithm()
    m=f['market']
    r=bars(f['rows'],f['event']-75*MINUTE,75)
    view=[dict(open_ts=f['event']+(i-75)*MINUTE,close_ts=f['event']+(i-74)*MINUTE,closed=True,
               open=str(o),high=str(h),low=str(l),close=str(c),native_volume_decimal=None if v is None else str(v),
               volume_comparison_key=m['volume_unit']) for i,(o,h,l,c,v) in enumerate(r)]
    p=a.price_features(view,m['instrument'],m['asset'])
    require(number(p['r0_decimal'])==number(root['r']) and p['direction']==root['direction']
            and [float(p['values'][0]), None if p['values'][5] is None else float(p['values'][5])]==root['x'],'FEATURE_MISMATCH')
    row=dict(schema=a.SCHEMA,purpose='DEVELOPMENT' if f['origin']=='ARTIFICIAL' else 'PROSPECTIVE',
             instrument_id=m['instrument'],asset_id=m['asset'],wave_id=f['wave'],original_key=f['original_key'],
             cutoff_ms=f['cut'],task='PRICE_REACTION',target_version=a.PRICE_TARGET,window_ms=a.PRICE_WINDOW,
             regime='REGISTERED_POOLED',features=dict(**p,proof=attach(p,f,sha)),label=None)
    a.identity(row)
    return row


def close_path(f,sha,c):
    a,b=period(c['cut'])
    rows=bars(f['rows'],a,15)
    p=dict(instrument_id=c['market']['instrument'],asset_id=c['market']['asset'],start_ms=a,end_ms=b,
           bar_count=15,contiguous=True,start_price_decimal=str(rows[0][0]),end_price_decimal=str(rows[-1][3]),
           direction=c['direction'],r0_decimal=c['r'],start_basis='FIRST_FULL_OPEN')
    return dict(kind='CLOSED_PRICE_PATH',data=p,proof=attach(p,f,sha))


def fit(samples,when):
    a=algorithm()
    rows=[r['row'] for r in samples]
    dev=rows[0]['purpose']=='DEVELOPMENT'
    require(all((r['purpose']=='DEVELOPMENT')==dev for r in rows),'MIXED_ORIGIN')
    settings=dict(as_of_ms=when,task='PRICE_REACTION',target_version=a.PRICE_TARGET,
                  window_ms=a.PRICE_WINDOW,regime='REGISTERED_POOLED',allow_development=dev)
    for s in samples:
        y,k=a.target(s['row'],as_of_ms=when,allow_development=dev)
        require(y==s['y'] and k<=s['known']<=when,'LABEL_MISMATCH')
    rich=[r for r in rows if r['features']['values'][5] is not None]
    result=dict(source_sha=ANALYTICS_SHA, train_only=True, counts={'control':len(rows),'rich':len(rich)})
    for name,group in [('M1',rows),('M1_VOLUME_EFF',rich)]:
        model=a.fit(group,variant=name,**settings)
        a.verify_model(model)
        require(len(model['training_manifest'])==len(group),'LOST_TRAINING_ROWS')
        result[name]=model
    return result


def predict(fit,row):
    a=algorithm()
    dev=row['purpose']=='DEVELOPMENT'
    require(fit['source_sha']==ANALYTICS_SHA,'VERSION')
    def score(name):
        p=a.predict(fit[name],row,allow_development=dev)['probabilities']
        require(p and all(0<=v<=1 for v in p) and abs(sum(p)-1)<1e-10,'SCORE')
        return p
    control=score('M1')
    missing=row['features']['values'][5] is None or fit['counts']['rich']==0
    return dict(control=control,variant=control if missing else score('M1_VOLUME_EFF'),
                reason='M1_ONLY' if missing else None)
