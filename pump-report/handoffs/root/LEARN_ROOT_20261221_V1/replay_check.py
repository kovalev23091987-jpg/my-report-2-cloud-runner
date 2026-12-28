"""Reproducible dry run through the same file entry point. Local artificial material only."""
from common import *
from ledger import process,load_state,report
from test_pipeline import market,batch,future,A,T
from test_evaluation import exercise
from tempfile import TemporaryDirectory
import subprocess,sys,time


def run():
    work=ROOT/'verified'/A
    work.mkdir(parents=True,exist_ok=True)
    state=work/'state.json'
    decisions=[market(i) for i in [1,2,3]]
    when=period(T)[1]+7
    labels=[future(d,j) for d,j in zip(decisions,[4,-4,1])]
    one=[batch(T,decisions),batch(when,y=labels[:2])]
    two=[batch(when+500,y=[labels[2],future(decisions[0],-4)])]
    profile=[]
    def replay(name,batches,now,apply=True):
        manifest=work/(name+'.json')
        data=packed(dict(batches=batches,as_of=now))
        if manifest.exists():
            require(manifest.read_bytes()==data, 'BATCH_CHANGED')
        else:
            manifest.write_bytes(data)
        t=time.monotonic_ns()
        out=json.loads(subprocess.check_output([sys.executable,'-B',str(HERE/'ledger.py'),A,
              str(manifest),sha256(data).hexdigest()]+(['--apply-local'] if apply else []),timeout=30))
        profile.append(dict(name=name,elapsed_ns=time.monotonic_ns()-t,sha=sha256(data).hexdigest(),result=out))
        return out
    require(not state.exists(), 'NEW_DEMO_ONLY')
    check=replay('A',one,when,False)
    require(check=={'status':'OFF'} and not state.exists(),'DISABLED')
    a=replay('A',one,when)
    require(a==replay('A',one,when),'DUPLICATE')
    b=replay('B',two,when+500)
    s=load_state(state,A)
    require(a['pending']==1 and b['pending']==0 and b['conflicts']==1 and
            len(s['versions'])==2 and a['current'] in s['invalid'] and
            b['current'] not in s['invalid'],'CYCLE')
    with TemporaryDirectory() as tmp:
        path=Path(tmp)/'dry.json'
        rebuilt=process(path,A,one+two,when+500,enabled=True)
        require(rebuilt==b and path.read_bytes()==state.read_bytes(),'NOT_IDENTICAL')
        held=exercise(Path(tmp)/'evaluation.json')
    counts=[len(packed(c)) for c in s['snapshots'].values()]
    result={'input_versions':'ARTIFICIAL_ONLY','status':'OFFLINE_VERIFIED','replay_exact_bytes':True,
        'measurements':profile,'max_single_projection_bytes':max(counts),'features_added_if_space':6,
        'ledger_file_bytes':state.stat().st_size,'cases':len(counts),'test_split':held,
        'disabled_extra_production_bytes':0,'actual_live_io':0,'worker_time':None}
    (ROOT/'CLI_FINAL.json').write_bytes(packed(result))
    print(report(s),max(counts),result['ledger_file_bytes'])


if __name__=='__main__':
    run()
