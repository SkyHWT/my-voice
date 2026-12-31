"""Visitor-scoped, expiring phrases. No input logs, recordings or partial enrollments."""
from contextlib import closing
from pathlib import Path
from threading import Lock
import json
import math
import re
import sqlite3
import time

DAY = 24*60*60
MAX_RECORDS = 40
CUSTOM = re.compile(r'custom-[0-9a-f]{12}')
ASL = Path(__file__).resolve().parent/'public'/'asl'
WORDS = {r['label']: r['word'] for r in json.loads((ASL/'signs.json').read_text(encoding='utf-8'))}
if len(WORDS) != 250 or list(WORDS) != json.loads((ASL/'words.json').read_text(encoding='utf-8')):
    raise RuntimeError('ASL vocabulary does not match the sign model.')

def valid_label(value):
    return isinstance(value,str) and (value in WORDS or bool(CUSTOM.fullmatch(value)))

def valid_vector(v):
    return (type(v) is list and len(v)==128 and
            all(type(x) in (int,float) and -1<=x<=1 for x in v) and
            abs(math.hypot(*v)-1)<.001)

class Memory:
    def __init__(self,directory,clock=time.time):
        path = Path(directory)
        path.mkdir(parents=True,exist_ok=True,mode=0o700)
        self.file = path/'phrases.db'
        self.clock = clock
        self.lock = Lock()
        self.next_check = 0
        with closing(self.connect()) as db, db:
            self.file.chmod(0o600)
            db.execute('CREATE TABLE IF NOT EXISTS memory(visitor TEXT, label TEXT, item TEXT NOT NULL, expires REAL NOT NULL, PRIMARY KEY(visitor,label))')
            db.execute('CREATE INDEX IF NOT EXISTS expiry ON memory(expires)')
        self.purge()

    def connect(self):
        db=sqlite3.connect(self.file,timeout=3)
        db.execute('PRAGMA secure_delete=ON')
        return db

    def purge(self):
        now=self.clock()
        if now<self.next_check:
            return
        with self.lock,closing(self.connect()) as db,db:
            db.execute('DELETE FROM memory WHERE expires<=?',(now,))
            self.next_check=now+30

    def custom_words(self,visitor):
        """Only return this visitor's active user-taught text, never vectors or tones."""
        with self.lock,closing(self.connect()) as db:
            rows=db.execute("SELECT label,item FROM memory WHERE visitor=? AND expires>? AND label LIKE 'custom-%'",
                            (visitor,self.clock()))
            return {label:json.loads(item)['text'] for label,item in rows}

    def apply(self,visitor,method,data=None):
        with self.lock,closing(self.connect()) as db,db:
            now=self.clock()
            db.execute('DELETE FROM memory WHERE expires<=?',(now,))
            if method=='DELETE':
                db.execute('DELETE FROM memory WHERE visitor=? AND label=?',(visitor,data['label']))
            if method=='POST':
                record=dict(data)
                label=record['label']
                previous=db.execute('SELECT item FROM memory WHERE visitor=? AND label=?',(visitor,label)).fetchone()
                if not previous:
                    n=db.execute('SELECT count(*) FROM memory WHERE visitor=?',(visitor,)).fetchone()[0]
                    if n>=MAX_RECORDS:
                        raise OverflowError
                if 'vector' not in record and previous:
                    saved=json.loads(previous[0])
                    if 'vector' in saved:
                        record['vector']=saved['vector']
                if CUSTOM.fullmatch(label) and 'vector' not in record:
                    raise ValueError
                db.execute('INSERT OR REPLACE INTO memory VALUES (?,?,?,?)',
                           (visitor,label,json.dumps(record,allow_nan=False),now+DAY))
            return [dict(json.loads(item),expires=int(expiry)) for item,expiry in db.execute(
                'SELECT item,expires FROM memory WHERE visitor=? ORDER BY expires DESC',(visitor,))]
