"""Local diagnostics only. No imports from this package in the report or its scheduler."""
from decimal import Decimal as D
from pathlib import Path
from statistics import median
from hashlib import sha256
from math import log, isfinite
import json
from datetime import datetime, timezone, timedelta

HERE = Path(__file__).resolve().parent
PROJECT = HERE.parents[2]
ROOT = PROJECT / '.private/root-learning-20261221-v1'
INPUT = PROJECT.parents[1] / 'outputs/pump-audit-20261221/learning-v1'
MINUTE = 60000
MSK = timezone(timedelta(hours=3))
TARGET = 'PRICE15_OPEN_V1'


def require(ok, why):
    if not ok:
        raise ValueError(why)


def packed(obj):
    return json.dumps(obj, sort_keys=True, ensure_ascii=False, allow_nan=False,
                      separators=(',', ':')).encode()


def digest(obj):
    return sha256(packed(obj)).hexdigest()


def read(path, pin):
    raw = path.read_bytes()
    require(sha256(raw).hexdigest() == pin, 'SOURCE_DIGEST')
    return json.loads(raw)


RULES = read(HERE / 'REGISTER.json', '49d8719d9ec20a6f10f59f4e176f766512153678f346f207f296594a967dfd36')


def number(v):
    d = D(str(v))
    require(d.is_finite() and (not d or abs(d.adjusted()) < 50), 'INVALID_VALUE')
    return d


def bars(rows, start, n):
    """Same minute only once. Never pad a fragment or patch a changed candle."""
    data = {}
    for row in rows:
        t, o, h, l, c, v = row
        require(type(t) is int and t % MINUTE == 0 and start <= t < start + n*MINUTE, 'PERIOD')
        o, h, l, c = map(number, [o, h, l, c])
        require(0 < l <= min(o, c) <= max(o, c) <= h, 'OHLC')
        v = number(v) if v is not None else None
        require(v is None or v >= 0, 'VOLUME')
        candle = (o, h, l, c, v)
        require(t not in data or data[t] == candle, 'MINUTE_CONFLICT')
        data[t] = candle
    require(len(data) == n, 'FRAGMENT')
    return [data[t] for t in sorted(data)]


def factors(rows, cut):
    a = bars(rows, cut // MINUTE * MINUTE - 75*MINUTE, 75)
    chunks = [a[i:i+5] for i in range(0, 60, 5)]
    r = median(max(z[1] for z in g)-min(z[2] for z in g) for g in chunks)
    c = [z[3] for z in a[-16:]]
    d = c[-1]-c[0]
    require(d and r > 0, 'NO_DIRECTION_OR_SCALE')
    x = None
    if all(z[4] is not None for z in a):
        base = 3*median(sum(z[4] for z in g) for g in chunks)
        vol = sum(z[4] for z in a[-15:])
        if min(base, vol) > 0:
            eff = abs(d)/sum(abs(b-a) for a, b in zip(c,c[1:]))
            x = log(float(vol/base))*(1-float(eff))
    require(isfinite(float(abs(d)/r)) and (x is None or isfinite(x)), 'NONFINITE')
    return dict(direction=1 if d > 0 else -1, r=str(r), x=[float(abs(d)/r), x])


def period(cut):
    start = -(-cut // MINUTE)*MINUTE
    return start, start + 15*MINUTE


def outcome(capsule, rows):
    start, end = period(capsule['cut'])
    seq = bars(rows, start, 15)
    change = capsule['direction']*(seq[-1][3]-seq[0][0])
    r = number(capsule['r'])
    require(r > 0, 'NO_SCALE')
    return dict(y=2 if change >= r else 0 if change <= -r else 1,
                gap=str(seq[0][0]-number(capsule['p0'])), start=start, end=end,
                prices=digest([[str(z.normalize()) for z in item[:4]] for item in seq]))


def fold(cut):
    first, last = cut//MINUTE*MINUTE - 75*MINUTE, period(cut)[1]
    for name in ('training', 'calibration', 'test'):
        days = RULES['design'][name].split('/')
        lo, hi = [int(datetime.fromisoformat(day).replace(tzinfo=MSK).timestamp()*1000) for day in days]
        if lo <= first and last <= hi + 86400000:
            return name
    return 'excluded'
