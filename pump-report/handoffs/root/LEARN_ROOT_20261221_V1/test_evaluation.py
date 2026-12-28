from test_pipeline import A, T, market, batch, future, change, process_once, chain
from ledger import *
from comparison import *
from tempfile import TemporaryDirectory
import unittest,time


def jan(n):
    return int(datetime(2027,1,n,13,tzinfo=MSK).timestamp()*1000)+1000


def exercise(path):
    d1=market(1)
    d2=market(2)
    d3=market(3,jan(18))
    new=market(4,jan(26))
    old=market(5,jan(26),asset='SAMPLE1')
    missing=market(6,jan(26),missing=True)
    incomplete=market(7,jan(26))
    oversized=change(market(8,jan(26)),prior=dict(bytes=65536,features=12))
    train=batch(T,[d1,d2])
    fit=batch(T+20*MINUTE,y=[future(d1),future(d2,-4)])
    cal=batch(jan(18),[d3])
    hold=batch(jan(26),[new,old,missing,incomplete,oversized])
    result=batch(jan(26)+22*MINUTE,y=[future(new,0),future(old,4),future(missing,-4)])
    start=time.monotonic_ns()
    report0=process_once(path,[train,fit,cal,batch(jan(18)+20*MINUTE,y=[future(d3)]),hold,result])
    run_ns=time.monotonic_ns()-start
    s=load_state(path,A)
    assert report0['current']==report0['frozen'] and report0['versions']==1
    assert len(s['versions'][s['frozen']]['members'])==2
    assert assess(s,jan(26)+MINUTE)['paired']==0
    test=assess(s,EVAL_END)
    assert test['intended']==5 and test['paired']==3 and test['unscored']==2
    assert test['control_only']==1 and test['paired_95'] is None
    assert set(test['breakdown']['cohort'])=={'known','new'}
    assert test['status']=='INCONCLUSIVE' and not test['independent']
    return dict(synthetic_only=True,runtime_ns=run_ns,local_state_bytes=path.stat().st_size,
                calibration=assess(s,EVAL_END,'calibration'),held=test,workflow=report0)


class Tests(unittest.TestCase):
    def test_splits(self):
        with TemporaryDirectory() as tmp:
            exercise(Path(tmp)/'t.json')
            with self.assertRaisesRegex(ValueError,'CLOSED'):
                assess(blank('OBSERVED'),EVAL_END)

    def test_paired_interval(self):
        rows=[dict(asset=str(i),day=str(j),delta=-0.25) for i in range(20) for j in range(20)]
        self.assertEqual(interval(rows),[-0.25,-0.25])
        self.assertIsNone(interval(rows[:300]))
        self.assertEqual(binary(2,1,1)['rate_bounds'],[0.5,0.75])
        self.assertFalse(evaluate([],0)['promotion'])


if __name__=='__main__':
    with TemporaryDirectory() as tmp:
        path=Path(tmp)
        f=exercise(path/'hold.json')
        f['cycle']=chain(path/'base.json')
        (ROOT/'SYNTHETIC.json').write_bytes(packed(f))
        print(f['workflow'],f['runtime_ns'])
    unittest.main()
