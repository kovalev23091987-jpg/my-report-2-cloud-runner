"""Read sealed forecasts only. No training on evaluation data."""
from common import *
from collections import Counter, defaultdict
from random import Random
from statistics import mean

EVAL_END=int(datetime(2027,3,1,tzinfo=MSK).timestamp()*1000)


def binary(yes, no, unknown):
    n=yes+no+unknown
    return {'known':yes+no,'unknown':unknown,'rate_bounds':[yes/n,(yes+unknown)/n] if n else None}


def brier(p,y):
    return sum((v-(j==y))**2 for j,v in enumerate(p))


def grouping(rows,col):
    groups=defaultdict(list)
    for r in rows:
        groups[r[col]].append(r)
    return groups


def macro(rows,col):
    if not rows:
        return None
    return mean(mean(r[col] for r in group) for group in grouping(rows,'asset').values())


def interval(rows):
    # Resample independently on asset and calendar date. Preserve the same pairs.
    by_asset=grouping(rows,'asset')
    assets,days=sorted(by_asset),sorted(grouping(rows,'day'))
    if len(assets)<20 or len(days)<20:
        return None
    rng=Random(20261221)
    draws=[]
    for _ in range(2000):
        weights=Counter(rng.choices(days,k=len(days)))
        per={}
        for name,group in by_asset.items():
            n=sum(weights[r['day']] for r in group)
            if n:
                per[name]=sum(r['delta']*weights[r['day']] for r in group)/n
        x=[per[a] for a in rng.choices(assets,k=len(assets)) if a in per]
        if x:
            draws.append(mean(x))
    if len(draws)<1950:
        return None
    d=sorted(draws)
    return [d[int(len(d)*0.025)],d[int(len(d)*0.975)]]


def diagnostics(rows,tag):
    matrix=[[0]*3 for _ in range(3)]
    groups=defaultdict(list)
    for r in rows:
        p=r[tag]
        label=max(range(3),key=p.__getitem__)
        matrix[r['y']][label]+=1
        groups[min(9,int(max(p)*10))].append((max(p),label==r['y']))
    return dict(confusion=matrix,reliability=[dict(decile=k,n=len(v),p=mean(p for p,_ in v),
        observed=mean(ok for _,ok in v)) for k,v in sorted(groups.items())])


def evaluate(rows,n):
    require(n>=len(rows) and len({(r['asset'],r['wave']) for r in rows})==len(rows),'WAVE')
    assets=grouping(rows,'asset')
    by={k:macro(g,'delta') for k,g in assets.items()}
    best=min(by,key=by.get) if by else None
    counts=Counter('helped' if r['delta']<0 else 'harmed' if r['delta']>0 else 'unchanged' for r in rows)
    gap=n-len(rows)
    ci=interval(rows)
    sections={k:{str(g):dict(n=len(v),delta=macro(v,'delta')) for g,v in grouping(rows,k).items()}
              for k in ('cohort','day','liquidity','listing_age','impulse','wave_kind')}
    return dict(intended=n,paired=len(rows),unscored=gap,assets=len(assets),days=len(sections['day']),
        paired_coverage=len(rows)/n if n else None,control_only=sum(r['fallback'] for r in rows),
        missing_fraction=gap/n if n else None,change={k:counts[k] for k in ('helped','harmed','unchanged')},
        gain_frequency_bounds=binary(counts['helped'],len(rows)-counts['helped'],gap),
        control=macro(rows,'err0'),alternative=macro(rows,'err1'),delta=macro(rows,'delta'),
        by_asset=by,delta_without_best=macro([r for r in rows if r['asset']!=best],'delta'),
        breakdown=sections,paired_95=ci,calibration={k:diagnostics(rows,k) for k in ('control','variant')},
        worst=[{'id':r['id'],'delta':r['delta']} for r in sorted(rows,key=lambda r:-r['delta'])[:5]],
        status='INCONCLUSIVE' if ci is None or gap or len(rows)<=12 else 'REVIEW_ONLY',
        promotion=False)


def assess(s,as_of,phase='test'):
    from ledger import verify
    verify(s)
    require(phase in ('calibration','test'),'PHASE')
    # Never open the sealed prospective holdout before its agreed end.
    if s['mode']=='OBSERVED':
        end=EVAL_END if phase=='test' else int(datetime(2027,1,24,tzinfo=MSK).timestamp()*1000)
        require(end<=as_of<=int(datetime.now().timestamp()*1000),'CLOSED')
    previous={v['market']['asset'] for v in s['snapshots'].values()
              if v['phase']=='training' or (phase=='test' and v['phase']=='calibration')}
    rows=[]
    unknown=Counter()
    for key,c in s['snapshots'].items():
        if c['phase']!=phase or c['cut']>as_of:
            continue
        if key in s['conflicts'] or c['model'] in s['invalid']:
            unknown['CONFLICT']+=1
            continue
        if c['prediction'] is None or not s['frozen'] or c['model']!=s['frozen']:
            unknown['NO_FROZEN_PAIR']+=1
            continue
        labels=s['labels'].get(key,{})
        if len(labels)!=1 or next(iter(labels.values()))['accepted']>as_of:
            unknown['PENDING']+=1
            continue
        label=next(iter(labels.values()))
        p=c['prediction']
        y=label['y']
        profile={k:str(c['regimes'].get(k,'UNKNOWN')) for k in ['liquidity','listing_age','impulse','wave_kind']}
        asset=c['market']['asset']
        x,y1=brier(p['control'],y),brier(p['variant'],y)
        rows.append(dict(id=key,asset=asset,wave=c['wave'],day=str(datetime.fromtimestamp(c['cut']/1000,MSK).date()),
                      cohort='known' if asset in previous else 'new',control=p['control'],variant=p['variant'],
                      err0=x,err1=y1,delta=y1-x,y=y,fallback=p['reason']=='M1_ONLY',**profile))
    for skipped in s['skipped'].values():
        if skipped['phase']==phase and skipped['reason']!='REPEAT_WAVE' and skipped['cut']<=as_of:
            unknown[skipped['reason']]+=1
    return dict(evaluate(rows,len(rows)+sum(unknown.values())),origin=s['mode'],phase=phase,abstentions=unknown,
                promotion_allowed=False,independent=s['mode']=='OBSERVED' and bool(rows))
