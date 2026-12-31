"""Five simultaneous visitors on an ephemeral local port. No network provider."""
from concurrent.futures import ThreadPoolExecutor
from http.client import HTTPConnection
from pathlib import Path
from statistics import median
from tempfile import TemporaryDirectory
from threading import Barrier, Thread
from time import perf_counter
import json
import sys
sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
from agent import Agent,can_speak

def run(app):
    assert can_speak(), 'The local Parlando model is required'
    host,port=app.server_address
    gate=Barrier(5,timeout=15)
    def visitor(i):
        c=HTTPConnection(host,port,timeout=30)
        c.request('GET','/api/health')
        r=c.getresponse()
        cookie=r.getheader('Set-Cookie').split(';')[0]
        assert json.loads(r.read())['voice']
        headers={'X-My-Voice':'1','Content-Type':'application/json','Cookie':cookie}
        request=json.dumps(dict(tone='happy',text='You did that all by yourself.'))
        gate.wait()
        start=perf_counter()
        c.request('POST','/api/speak',request,headers)
        r=c.getresponse()
        data=r.read()
        elapsed=perf_counter()-start
        c.close()
        assert r.status==200 and data.startswith(b'RIFF') and len(data)>1000,r.status
        return cookie,elapsed
    with ThreadPoolExecutor(max_workers=5) as pool:
        rows=list(pool.map(visitor,range(5)))
    assert len({cookie for cookie,t in rows})==5
    durations=sorted(round(t*1000) for cookie,t in rows)
    print('HTTP milliseconds',durations,'median',median(durations),'slowest',max(durations))

if __name__=='__main__':
    with TemporaryDirectory() as folder,Agent(('127.0.0.1',0),data_dir=folder) as http:
        Thread(target=http.serve_forever,daemon=True).start()
        try:
            run(http)
        finally:
            http.shutdown()
