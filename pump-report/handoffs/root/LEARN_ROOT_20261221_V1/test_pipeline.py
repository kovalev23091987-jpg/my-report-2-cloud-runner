"""Fictional contracts, local clock, zero live requests. No copied production identities."""
import unittest
from tempfile import TemporaryDirectory
from unittest.mock import patch
from ledger import *

A='ARTIFICIAL'
T=int(datetime(2027,1,3,11,tzinfo=MSK).timestamp()*1000)+1234


def envelope(f):
    return {'fact':f,'sha256':digest(f)}


def batch(t,d=(),y=()):
    b=dict(schema=RULES['schema'],mode=A,as_of=t,decisions=list(d),answers=list(y))
    return digest(b),b


def market(i,cut=T,asset=None,missing=False):
    base='SAMPLE'+str(i)
    uid='BINGX:USDT_M:'+str(i)+':'+base+'-USDT'
    m=dict(instrument=uid,contract_id=str(i),revision='SIM1',asset=asset or base,base=base,
           quote='USDT',settle='USDT',volume_unit='BASE',asset_proof='SIM')
    end=cut//MINUTE*MINUTE
    rows=[]
    for j in range(75):
        c=100+((j-59)*i+(j%2)*2 if j>=60 else 0)
        rows.append([end+(j-75)*MINUTE,c,c+2,c-2,c,None if missing else 10+j%5])
    return envelope(dict(market=m,origin=A,source='BINGX_NATIVE_1M_CLOSED',wave='w'+str(i),cut=cut,
        rules='sim',target=TARGET,clock_ref='SIMULATED',clock_unit='UTC_MS',event=end,received=end+1,known=end+2,
        complete=True,evidence_ref='SIM-'+str(i),mode='AUTO',eligible=True,rows=rows,expires=cut+8000,
        original_key='pump:analysis:'+digest([i,cut]),prior={'bytes':1220,'features':15},
        regimes={'impulse':'sim','listing':'UNKNOWN'},price=dict(value='107',instrument=uid,proof='sim',
            event=cut-500,received=cut-400,known=cut-100,expires=cut+10000)))


def change(e,**kw):
    d=copy.deepcopy(e['fact'])
    d.update(kw)
    return envelope(d)


def future(e,step=4):
    a,b=period(e['fact']['cut'])
    rows=[[a+i*MINUTE,100,110,90,100+(step if i==14 else 0),None] for i in range(15)]
    return change(e,rows=rows,event=b,received=b+5,known=b+7,evidence_ref='future-'+str(a))


def process_once(path,items,**kwargs):
    return process(path,A,items,items[-1][1]['as_of'] if items else T,enabled=True,**kwargs)


def chain(path):
    d=[market(i) for i in (1,2,3)]
    y=[future(d[i],n) for i,n in enumerate([4,-4,1])]
    t=period(T)[1]+7
    first=[batch(T,d),batch(t,y=y[:2])]
    third=batch(t+2000,y=y[2:])
    conflict=batch(t+2000,y=[y[2],future(d[0],-4)])
    f=process_once(path,first)
    assert f['cases']==3 and f['labels'][TARGET]==2 and f['pending']==1 and f['versions']==1
    assert f==process_once(path,first)
    before=load_state(path,A)
    assert {next(iter(rows.values()))['y'] for rows in before['labels'].values()}=={0,2}
    assert {next(iter(rows.values()))['gap'] for rows in before['labels'].values()}=={'-7'}
    original=path.read_bytes()
    def halt(s):
        raise InterruptedError('AFTER_MODEL_BEFORE_COMMIT')
    try:
        process_once(path,[third],interrupt=halt)
        raise AssertionError('no interruption')
    except InterruptedError:
        assert original==path.read_bytes()
    with patch('fit_bridge.fit',side_effect=RuntimeError('TRAINING_FAILED')):
        try:
            process_once(path,[third])
            raise AssertionError('no failure')
        except RuntimeError as err:
            assert str(err)=='TRAINING_FAILED' and original==path.read_bytes()
    g=process_once(path,[third])
    recovered=load_state(path,A)
    assert g==process_once(path,[third]) and g['versions']==2 and g['labels'][TARGET]==3
    assert recovered['snapshots']==before['snapshots']
    assert g==process_once(path.with_name('full.json'),first+[third])
    assert path.read_bytes()==path.with_name('full.json').read_bytes()
    branch=path.with_name('branch.json')
    h=process_once(branch,first+[conflict])
    after=load_state(branch,A)
    assert h['labels'][TARGET]==2 and h['conflicts']==1 and h['pending']==0 and h['invalidated']==1
    assert after['snapshots']==before['snapshots'] and after['versions'][h['current']]['n']==2
    assert after['versions'][f['current']]==before['versions'][f['current']]
    assert set(after['conflicts']).isdisjoint(after['versions'][h['current']]['members'])
    assert all(not x['labels']['DELTA_OI_OBSERVED'] and not x['labels']['FORCED_CLOSE'] and not x['publishable'] for x in (f,g,h))
    rolled=process(path,A,[],t+3000,enabled=True,rollback=f['current'])
    assert rolled['current']==f['current'] and rolled['versions']==2
    try:
        process(branch,A,[],t+3000,enabled=True,rollback=f['current'])
        raise AssertionError('tainted rollback')
    except ValueError as ex:
        assert str(ex)=='CANNOT_ROLL_BACK'
    return dict(first=f,clean=g,conflicted=h,rollback=rolled,replayed_byte_identical=True,
                restart_and_failed_fit_preserved=True,old_predictions_immutable=True)


class Learning(unittest.TestCase):
    def setUp(self):
        tmp=TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.p=Path(tmp.name)/'state.json'

    def test_chain(self):
        chain(self.p)

    def test_off_rejections_and_time(self):
        d=market(1)
        self.assertEqual(process(self.p,A,[],T),{'status':'OFF'})
        self.assertFalse(self.p.exists())
        for e in [change(d,known=T+1),change(d,expires=T),change(d,origin='MODEL'),
                  change(d,rows=d['fact']['rows'][:-1]),change(d,prior_experiment=True),
                  change(d,market={**d['fact']['market'],'volume_unit':'CONTRACT'})]:
            with self.assertRaises(ValueError):
                process_once(self.p,[batch(T,[e])])
        self.assertFalse(self.p.exists())
        with self.assertRaisesRegex(ValueError,'NO_APPROVED'):
            process(self.p,'OBSERVED',[batch(T,[d])],T,enabled=True)
        a=process_once(self.p,[batch(T,[d])])
        y=future(d)
        t=y['fact']['known']
        for e in [change(y,known=t+1),change(y,origin='MODEL'),change(y,source='OTHER_EXCHANGE'),
                  change(y,rows=y['fact']['rows'][:-1]),change(y,market={**d['fact']['market'],'revision':'2'}),
                  change(y,source='HOURLY_TOTAL'),change(y,target='FORCED_CLOSE'),dict(y,sha256='0'*64)]:
            with self.assertRaises(ValueError):
                process_once(self.p,[batch(t,y=[e])])
        self.assertEqual(report(load_state(self.p,A)),a)
        y2=change(y,rows=y['fact']['rows']+[y['fact']['rows'][2]],evidence_ref='copy')
        b=process_once(self.p,[batch(t,y=[y,y2])])
        self.assertEqual(b['labels'][TARGET],1)
        self.assertEqual(b['versions'],1)
        self.assertEqual(b,process_once(self.p,[batch(T+1,[])]))
        with patch('fit_bridge.fit',side_effect=RuntimeError('UNNECESSARY_RETRAIN')):
            self.assertEqual(process_once(self.p,[batch(t+1,y=[y2])])['current'],b['current'])

    def test_capacity_repeat_and_checksum(self):
        d=market(1)
        x=change(market(2),prior={'features':48,'bytes':1})
        z=change(market(3),prior={'features':0,'bytes':65536})
        a=process_once(self.p,[batch(T,[d,x,z]),batch(T+MINUTE,[change(market(1,T+MINUTE),mode='MANUAL')])])
        self.assertEqual((a['cases'],a['skipped']),(1,3))
        state=json.loads(self.p.read_bytes())
        state['state']['last']=0
        self.p.write_bytes(packed(state))
        with self.assertRaisesRegex(ValueError,'STORE_CHANGED'):
            load_state(self.p,A)

    def test_sealed_prediction(self):
        a,b=market(1),market(2)
        t=T+21*MINUTE
        d=market(3,t)
        init=[batch(T,[a,b]),batch(t-100,y=[future(a),future(b,-4)]),batch(t,[d])]
        result=process_once(self.p,init)
        orig=load_state(self.p,A)['snapshots'][identity(d['fact'])]
        self.assertTrue(orig['prediction']['control'])
        self.assertEqual(result['current'],orig['model'])
        for j in (-4,4):
            path=self.p.with_name(str(j)+'.json')
            process_once(path,init+[batch(t+21*MINUTE,y=[future(d,j)])])
            self.assertEqual(load_state(path,A)['snapshots'][identity(d['fact'])],orig)
        self.assertEqual(fold(TRAIN_END-1),'excluded')
        self.assertEqual(fold(T),'training')

    def test_missing_volume_both_use_m1(self):
        a=market(1)
        d=market(2,T+20*MINUTE,missing=True)
        process_once(self.p,[batch(T,[a]),batch(T+19*MINUTE,y=[future(a)]),batch(T+20*MINUTE,[d])])
        p=load_state(self.p,A)['snapshots'][identity(d['fact'])]['prediction']
        self.assertEqual(p['control'],p['variant'])
        self.assertEqual(p['reason'],'M1_ONLY')


if __name__=='__main__':
    unittest.main()
