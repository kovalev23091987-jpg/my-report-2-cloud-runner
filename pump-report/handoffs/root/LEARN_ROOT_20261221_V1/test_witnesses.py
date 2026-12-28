import unittest
from witnesses import *
from test_pipeline import envelope

zone=dict(market='SIM-USDT/R1',side='SHORT',unit='USDT_PER_BASE',scope='SCOPE',
          trigger='MARK',low='110',high='115',p0='100',known=99,cut=100,expires=200,
          input_refs=['IN'],input_sources=['MODEL'],normalization='VALUE',model_version='1',
          source='MAP',range=['110','115'],comparable='500',wave='A',regime='TEST')


def fact(kind,**extra):
    f=dict(market=zone['market'],side='SHORT',unit=zone['unit'],scope=zone['scope'],trigger='MARK',
           price='112',kind=kind,origin='ARTIFICIAL',provider_class='DIRECT_OBSERVATION',
           event=110,received=111,known=112,primary='SIM_DIRECT',receipt='OUT_'+kind,complete=True)
    f.update(extra)
    return envelope(f)


class Evidence(unittest.TestCase):
    def test_isolation(self):
        mark=fact('MARK_TICK',point_proof='TICK')
        event=fact('NATIVE_LIQUIDATION',executed_base='1',trigger_proof='EXECUTION',event_id='E1',effect='PARTIAL')
        mass=fact('OPEN_POSITIONS',range=zone['range'],event=100,position_proof='POS',calibration_ref='CAL',
                  threshold_exposure='100000',money='USDT')
        touch=grades(zone,[mark],140)
        self.assertTrue(touch['TOUCH'])
        self.assertIsNone(touch['FORCED_CLOSE'])
        self.assertIsNone(touch['OBSERVED_EXPOSURE'])
        result=grades(zone,[event,event,mass],140)
        self.assertEqual(len(result['FORCED_CLOSE']),1)
        self.assertTrue(result['OBSERVED_EXPOSURE'][0]['value']['large'])
        self.assertFalse(result['publishable'])
        self.assertIsNone(result['TOUCH'])
        self.assertIsNone(grades(zone,[event],111)['FORCED_CLOSE'])
        other=envelope(dict(event['fact'],executed_base='3'))
        self.assertIsNone(grades(zone,[event,other],130)['FORCED_CLOSE'])
        bad=[dict(primary='MODEL'),dict(receipt='IN'),dict(side='LONG'),dict(provider_class='PREDICTION'),
             dict(known=300),dict(market='OTHER'),dict(kind='HOURLY_TOTAL'),dict(trigger='LAST')]
        out=grades(zone,[envelope(dict(event['fact'],**e)) for e in bad],130)
        self.assertEqual(len(out['rejected']),len(bad))
        self.assertIsNone(out['FORCED_CLOSE'])

    def test_decline(self):
        z={k:zone[k] for k in ('source','range','normalization','model_version')}
        def get(value,**overrides):
            f=fact('NEW_MAP',**dict(z,**overrides),comparable=value,expires=190)
            return grades(zone,[f],170)
        for v,r in [('0','DISAPPEARED'),('10','WEAKENED'),('600','PRESENT')]:
            x=get(v)
            self.assertEqual(x['movement'][0]['value'],r)
            self.assertIsNone(x['FORCED_CLOSE'])
        self.assertIsNone(get('0',complete=False)['movement'])
        self.assertIsNone(get('0',source='OTHER')['movement'])
        self.assertIsNone(get('0',normalization='OTHER')['movement'])
        self.assertTrue(compare_controls(zone,dict(zone,wave='B',p0='200',low='220',high='230')))
        self.assertFalse(compare_controls(zone,dict(zone,wave='B',high='116')))
