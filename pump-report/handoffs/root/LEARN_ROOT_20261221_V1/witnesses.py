"""Independent, local only. An absent observation never certifies a negative."""
from common import *


def grades(zone, feed, as_of, mode='ARTIFICIAL'):
    require(mode=='ARTIFICIAL','NO_APPROVED_REAL_MAP_LABELS')
    result={'TOUCH':None,'OBSERVED_EXPOSURE':None,'FORCED_CLOSE':None,'movement':None,
            'publishable':False,'magnitude_value':None,'size_class':None,'map_zones':[]}
    low,high=map(number,[zone['low'],zone['high']])
    require(0<low<=high and zone['known']<=zone['cut']<zone['expires'] and zone['side'] in ('LONG','SHORT'),
            'UNSEALED_ZONE')
    records={}
    dropped=[]
    for e in feed:
        f=e['fact']
        try:
            require(digest(f)==e['sha256'] and f['origin']==mode and f['provider_class']=='DIRECT_OBSERVATION'
                    and f['receipt'] and f['receipt'] not in zone['input_refs']
                    and f['primary'] and f['primary'] not in zone['input_sources'], 'DEPENDENT')
            require(f['market']==zone['market'] and f['side']==zone['side'] and f['unit']==zone['unit']
                    and f['scope']==zone['scope'] and f['trigger']==zone['trigger']
                    and f['event']<=f['received']<=f['known']<=as_of, 'BINDING')
            p=number(f['price'])
            require(low<=p<=high,'OUTSIDE')
            task=f['kind']
            if task=='OPEN_POSITIONS':
                require(f['event']==zone['cut'] and f['complete'] and f['position_proof'] and
                        f['range']==[zone['low'],zone['high']] and f['calibration_ref'] not in zone['input_refs']
                        and f['calibration_ref'] and f['calibration_ref']!=f['receipt'], 'MASS')
                value=number(f['threshold_exposure'])
                require(value>=0 and f['money']=='USDT','SCALE')
                task='OBSERVED_EXPOSURE'
                v={'exposure':str(value),'large':value>=100000,'very_large':value>=1000000}
            elif task=='MARK_TICK':
                require(zone['cut']<f['event']<zone['expires'] and f['point_proof'],'CONTACT')
                task='TOUCH'
                v={'at':f['event'],'price':str(p)}
            elif task=='NATIVE_LIQUIDATION':
                require(zone['cut']<f['event']<zone['expires'] and f['event_id'] and f['trigger_proof']
                        and f['effect'] in ('PARTIAL','FULL') and number(f['executed_base'])>0,'FORCED')
                task='FORCED_CLOSE'
                v={'at':f['event'],'quantity_base':f['executed_base'],'effect':f['effect'],'event_id':f['event_id']}
            elif task=='NEW_MAP':
                require(zone['cut']<f['event']<zone['expires'] and f['complete'] and
                        all(zone[k]==f[k] for k in ('normalization','model_version','source','range'))
                        and f['event']<f['expires'] and f['known']<f['expires'] and as_of<f['expires'],
                        'UNCOMPARABLE')
                value=number(f['comparable'])
                require(value>=0 and number(zone['comparable'])>0,'INVALID_INTENSITY')
                task='movement'
                v='DISAPPEARED' if not value else 'WEAKENED' if value<number(zone['comparable']) else 'PRESENT'
            else:
                raise ValueError('WRONG_TASK')
            k=(task,f.get('event_id') or f['event'])
            versions=records.setdefault(k,{})
            versions.setdefault(digest(v),dict(value=v,ref=f['receipt'],sha=e['sha256'],known=f['known']))
        except (ValueError,TypeError,KeyError,ArithmeticError) as err:
            dropped.append(str(err))
    for (task,_),versions in sorted(records.items(),key=lambda x:str(x[0])):
        if len(versions)>1:
            dropped.append('CONFLICT')
            continue
        if result[task] is None:
            result[task]=[]
        result[task].extend(versions.values())
    result['rejected']=dropped
    return result


def compare_controls(zone,control):
    require(zone['market']==control['market'] and zone['side']==control['side'] and
            zone['wave']!=control['wave'] and zone['regime']==control['regime'] and
            control['known']<=control['cut'] and zone['known']<=zone['cut'],'CONTROLS')
    def shape(z):
        p,l,h=map(number,[z['p0'],z['low'],z['high']])
        require(0<l<=h and (l>p>0 if z['side']=='SHORT' else p>h), 'SIDE')
        return h-l,min(abs(p-h),abs(p-l)),p
    a,b,p=shape(zone)
    c,d,q=shape(control)
    return a*q==c*p and b*q==d*p
