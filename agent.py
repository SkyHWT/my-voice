"""Self-contained My Voice HTTP agent. Serve only public files and narrow APIs."""
import argparse
import signal
import iris
import listen
import gzip
from hashlib import sha256
from functools import lru_cache
import hmac
import json
import mimetypes
import os
import re
import secrets
from helper import Helper, Resting
from memory import DAY, CUSTOM, WORDS, Memory, valid_label, valid_vector
from suggest import Suggestions, OpenRouter, PATHS, TONES, Spent
import threading
import time
import unicodedata
from collections import Counter
from html import escape
from http.cookies import SimpleCookie
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import unquote

try:
    import voice
    from voice import valid_delivery
except ImportError:
    voice = None
    def valid_delivery(options): return not options

ROOT = Path(__file__).resolve().parent
STATIC = ROOT / 'public'
TYPES = {'.mjs':'text/javascript', '.js':'text/javascript', '.wasm':'application/wasm',
         '.task':'application/octet-stream', '.onnx':'application/octet-stream',
         '.md':'text/plain; charset=utf-8', '.woff2':'font/woff2'}
VOICE_WAIT = 2 # seconds
# The agent's page files, served only with its connector.
HELPING = ('helper.mjs','helper.css')
# Conversation Mode's files, served only with a Deepgram connector.
LISTENING = ('conversation.mjs','talks.mjs','conversation.css','listening.mjs','listen-worklet.js')
LIMITS = {'speak': (24,120), 'memory': (60,600), 'suggest': (6,30), 'invite': (6,60), 'listen': (40,160),
          'agent': (12,40)}
POLICY = ("default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self'; "
          "img-src 'self' data:; media-src 'self' blob:; worker-src 'self' blob:; "
          "frame-ancestors 'none'; base-uri 'none'; object-src 'none'; form-action 'none'")

# Our own Markdown files, shown as pages that are easy to read on a phone.
ARTICLES = {'/results': ROOT/'RESULTS.md', '/credits': STATIC/'credits.md'}
ARTICLE = '''<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<title>{title}</title>
<link rel="icon" href="/art/voice.svg"><link rel="stylesheet" href="/style.css">
</head>
<body class="article">
<header><a href="/"><img src="/art/voice.svg" width="40" height="40" alt="">My Voice</a></header>
<main>
{body}
</main>
</body>
</html>
'''
LINK = re.compile(r'\[([^\]]+)\]\(((?:https:/)?/[^\s()]+)\)|(https://[^\s<]*[^\s<.,;:)])')

def article(text):
    """Headings, lists, tables, bold and slanted words, links. The rest stays plain, escaped text."""
    def inline(line):
        line = re.sub(r'\*\*(.+?)\*\*',r'<strong>\1</strong>',escape(line))
        line = re.sub(r'\*([^\s*](?:[^*]*[^\s*])?)\*',r'<em>\1</em>',line)
        return LINK.sub(lambda m:f'<a href="{m[2] or m[3]}">{m[1] or m[3]}</a>',line)
    body = []
    for block in re.split(r'\n\s*\n',text.strip()):
        heading = re.fullmatch('(#{1,3}) (.+)',block)
        items = [re.fullmatch(r'(-|\d+\.) (.+)',line) for line in block.split('\n')]
        rows = [[cell.strip() for cell in line[1:-1].split('|')] for line in block.split('\n') if re.fullmatch(r'\|.+\|',line)]
        if heading:
            tag, value = f'h{len(heading[1])}', inline(heading[2])
        elif all(items):
            tag, value = 'ul' if items[0][1]=='-' else 'ol', ''.join(f'<li>{inline(m[2])}</li>' for m in items)
        elif len(rows)>2 and len(rows)==len(items) and all(re.fullmatch('-+',cell) for cell in rows[1]):
            top, *rest = [rows[0],*rows[2:]]
            tag, value = 'table', '<tr>'+''.join(f'<th scope="col">{inline(cell)}</th>' if cell else '<td></td>' for cell in top)+'</tr>'
            value += ''.join(f'<tr><th scope="row">{inline(first)}</th>'+''.join(f'<td>{inline(cell)}</td>' for cell in cells)+'</tr>'
                             for first,*cells in rest)
        else:
            tag, value = 'p', inline(block.replace('\n',' '))
        body.append(f'<{tag}>{value}</{tag}>')
    title = re.match('#* ?(.*)',text.strip())[1]
    return ARTICLE.format(title=escape(title if 'My Voice' in title else title+' · My Voice'),body='\n'.join(body))

class Rejected(Exception):
    def __init__(self, code, message):
        self.code, self.message = code, message

# Only public immutable assets are shared. Never cache speech or visitor data.
COMPRESSIBLE = {'.js','.mjs','.css','.wasm','.onnx','.task','.json'}
_compression_lock = threading.Lock()

# Room for every public file. With less than one visit needs, each copy would be
# dropped just before the next visitor asks for it.
@lru_cache(maxsize=64)
def compressed_asset(path,stamp):
    return gzip.compress(path.read_bytes(),compresslevel=4,mtime=0)

def accepts_gzip(header):
    for chunk in header.lower().split(','):
        parts=[p.strip() for p in chunk.split(';')]
        if parts[0]=='gzip':
            try:
                return all(0<float(p[2:])<=1 for p in parts[1:] if p.startswith('q='))
            except ValueError:
                return False
    return False

def valid_text(value, limit=240):
    # Text from a web page, Word or a calendar holds special spaces and invisible marks.
    return (type(value) is str and 0 < len(value) <= limit and value.strip()
            and all(ch.isprintable() or ch in '\n\t' or unicodedata.category(ch) in ('Zs','Zl','Zp','Cf')
                    for ch in value))

def require(condition):
    if not condition:
        raise Rejected(400, 'Check your input and try again.')

def writing_request(data, memory, visitor):
    """Validate before calling a provider. Keep literal text, including spaces between signs."""
    require(set(data) in ({'parts','history'},{'parts','history','cue'}))
    parts,history=data['parts'],data['history']
    require(type(parts) is list and 1<=len(parts)<=17)
    require(type(history) is list and len(history)<=3 and all(map(valid_text,history)))
    require('cue' not in data or data['cue'] in TONES)
    resolved=[]
    actual=[]
    taught=None
    gestures=0
    for part in parts:
        require(type(part) is dict)
        if set(part)=={'text'}:
            text=part['text']
            require(type(text) is str and 1<=len(text)<=240)
            actual.append(text)
            resolved.append({'text':text})
            continue
        require(set(part)=={'choices'})
        gestures+=1
        options=part['choices']
        require(gestures<=8 and type(options) is list and 1<=len(options)<=4)
        seen=set()
        choices=[]
        for item in options:
            require(type(item) is dict and set(item)=={'label','score'})
            label,score=item['label'],item['score']
            require(valid_label(label) and label not in seen)
            require(type(score) in (float,int) and 0<=score<=1 and score==round(score,2))
            seen.add(label)
            if CUSTOM.fullmatch(label):
                if taught is None:
                    taught=memory.custom_words(visitor)
                require(label in taught)
                word=taught[label]
            else:
                word=WORDS[label]
            choices.append({'label':word,'score':score})
        resolved.append({'choices':choices})
        actual.append(choices[0]['label'])
    require(valid_text(''.join(actual)))
    return resolved,history,data.get('cue')

class Quotas:
    def __init__(self):
        self.lock = threading.Lock()
        self.counts = Counter()
        self.minute = None

    def check(self, name, visitor):
        with self.lock:
            tick = int(time.monotonic()//60)
            if tick != self.minute:
                self.minute = tick
                self.counts.clear()
            user, site = LIMITS[name]
            if self.counts[name,visitor] >= user:
                raise Rejected(429, 'Your limit was reached. Try again in a minute.')
            if self.counts[name] >= site:
                raise Rejected(429, 'The site is busy. Try again in a minute.')
            self.counts[name,visitor] += 1
            self.counts[name] += 1

class Invite:
    """Whole sentences cost money and need the provider's approval before a public
    release. Until then they open only with a private link, /#invite=CODE. The code
    is made once and kept in the data folder. Delete the file and restart to replace
    it. That also closes every browser the old link had opened."""
    CODE = re.compile('[A-Za-z0-9_-]{20,64}')

    def __init__(self, folder):
        self.file = Path(folder)/'invite'
        try:
            with open(self.file,'x',opener=lambda path,flags: os.open(path,flags,0o600)) as out:
                out.write(secrets.token_urlsafe(24)+'\n')
        except FileExistsError:
            pass
        self.code = self.file.read_text().strip()
        if not self.CODE.fullmatch(self.code):
            raise ValueError('Check the invite file.')
        self.cookie = hmac.new(self.code.encode(),b'my-voice-invite','sha256').hexdigest()

    def opens(self, code):
        return type(code) is str and bool(self.CODE.fullmatch(code)) and hmac.compare_digest(code,self.code)

    def holds(self, cookie):
        return bool(re.fullmatch('[0-9a-f]{64}',cookie)) and hmac.compare_digest(cookie,self.cookie)

def can_speak():
    return voice is not None and voice.available()

class Agent(ThreadingHTTPServer):
    daemon_threads = True
    request_queue_size = 48

    def __init__(self, address=('127.0.0.1',8080), *, data_dir=None, connector=None, iris_gateway=None, iris_live=False, iris_public=False, iris_daily=iris.DAILY, listen_gateway=None):
        folder = Path(data_dir or Path.home()/'.local/share/my-voice-hackmas')
        if folder.resolve().is_relative_to(STATIC.resolve()):
            raise ValueError('Keep private data outside the public folder.')
        self.memory = Memory(folder)
        self.iris = iris.Iris(iris_gateway, self.memory.file.parent, live=iris_live, daily=iris_daily) if iris_gateway else None
        self.invite = Invite(self.memory.file.parent) if self.iris and not iris_public else None
        self.connector = connector
        self.listener = listen.Listener(listen_gateway, self.memory.file.parent) if listen_gateway else None
        self.suggestions = Suggestions(connector)
        self.helper = Helper(connector, self.memory) if connector else None
        self.quotas = Quotas()
        self.voice_slots = threading.BoundedSemaphore(5)
        super().__init__(address, Handler)

    def shutdown(self):
        if self.iris:
            self.iris.shutdown()
        super().shutdown()

    def server_close(self):
        if self.iris:
            self.iris.shutdown()
        super().server_close()

    def service_actions(self):
        try:
            self.memory.purge()
        except Exception:
            # Every read and mutation independently purges expired rows.
            pass

    def handle_error(self, request, client_address):
        # Don't print visitor addresses, prompts, request data or model exceptions.
        pass

class Handler(BaseHTTPRequestHandler):
    timeout = 16
    server_version = 'MyVoice'
    sys_version = ''
    def log_message(self,*args):
        pass

    def reply(self, code, value, kind='application/json', cache=False, vary=False, encoded=False):
        if not isinstance(value,bytes):
            value = json.dumps(value, ensure_ascii=False, allow_nan=False).encode()
        self.send_response(code)
        self.send_header('Content-Type',kind)
        self.send_header('Content-Length',str(len(value)))
        if kind=='audio/wav' and isinstance(getattr(value,'timing',None),dict):
            self.send_header('X-Word-Times',json.dumps(value.timing,separators=(',',':'),allow_nan=False))
        if vary:
            self.send_header('Vary','Accept-Encoding')
        if encoded:
            self.send_header('Content-Encoding','gzip')
        self.send_header('Permissions-Policy','camera=(self), microphone=('+('self' if self.server.listener else '')+'), geolocation=()')
        self.send_header('Content-Security-Policy',POLICY)
        self.send_header('Referrer-Policy','no-referrer')
        self.send_header('X-Content-Type-Options','nosniff')
        self.send_header('Cross-Origin-Resource-Policy','same-origin')
        self.send_header('Cache-Control','public, max-age=86400' if cache else 'no-store')
        if getattr(self,'memory_scope',None):
            self.send_header('X-My-Voice-Scope',self.memory_scope)
        if getattr(self,'new_cookie',False):
            secure = '' if self.local else '; Secure'
            lifetime = DAY * (400 if getattr(self,'keep_device',False) else 1)
            self.send_header('Set-Cookie', f'mv={self.visitor}; Path=/; Max-Age={lifetime}; HttpOnly; SameSite=Lax{secure}')
        if getattr(self,'invited',False):
            secure = '' if self.local else '; Secure'
            self.send_header('Set-Cookie', f'mv_invite={self.server.invite.cookie}; Path=/; Max-Age={7*DAY}; HttpOnly; SameSite=Lax{secure}')
        if code==429:
            self.send_header('Retry-After','60')
        self.end_headers()
        if self.command!='HEAD':
            self.wfile.write(value)

    def identity(self, navigation=False):
        host = self.headers.get('Host','')
        self.local = bool(re.fullmatch(r'(?:127\.0\.0\.1|localhost|\[::1\])(?::[0-9]+)?',host))
        origin = self.headers.get('Origin')
        if not navigation and (len(self.headers.get_all('Host',[]))!=1 or
            self.headers.get('Sec-Fetch-Site','none') not in ('none','same-origin') or
            origin and origin not in (['https://'+host]+(['http://'+host] if self.local else []))):
            raise Rejected(403,'Open My Voice directly to try again.')
        cookies = SimpleCookie(self.headers.get('Cookie',''))
        value = cookies['mv'].value if 'mv' in cookies else ''
        self.new_cookie = not re.fullmatch('[0-9a-f]{48}',value)
        self.visitor = secrets.token_hex(24) if self.new_cookie else value
        # Whole sentences, if this visitor may use them.
        invite = self.server.invite
        allowed = not invite or 'mv_invite' in cookies and invite.holds(cookies['mv_invite'].value)
        self.sentences = self.server.iris if allowed else None

    def body(self):
        require(self.headers.get('X-My-Voice')=='1')
        require(self.headers.get_content_type()=='application/json')
        size = self.headers.get_all('Content-Length',[])
        require(not self.headers.get('Transfer-Encoding') and len(size)==1 and re.fullmatch('[0-9]{1,7}',size[0]))
        n = int(size[0])
        if n > 24576:
            raise Rejected(413,'Please send a shorter message.')
        try:
            data = json.loads(self.rfile.read(n).decode('utf-8'))
        except (ValueError, RecursionError):
            raise Rejected(400,'Invalid message.') from None
        require(type(data) is dict)
        return data

    def caption(self):
        """One spoken turn in, its words out. The audio only ever lives in this call."""
        require(self.headers.get('X-My-Voice')=='1' and self.headers.get('X-Listen-Consent')==listen.CONSENT)
        require(self.headers.get_content_type()=='audio/wav')
        size = self.headers.get_all('Content-Length',[])
        require(not self.headers.get('Transfer-Encoding') and len(size)==1 and re.fullmatch('[0-9]{1,7}',size[0]))
        if int(size[0]) > listen.LARGEST:
            raise Rejected(413,'Please send a shorter recording.')
        audio = self.rfile.read(int(size[0]))
        self.server.quotas.check('listen',self.visitor)
        try:
            return self.reply(200,self.server.listener.caption(audio))
        except listen.Error as error:
            raise Rejected(error.code,error.message) from None

    def help(self):
        """The agent's visit: read it, start one, take the next step, or forget it."""
        helper=self.server.helper
        if self.command=='GET':
            self.server.quotas.check('memory',self.visitor)
            visit=helper.load(self.visitor)
            return self.reply(200,dict(visit=visit and helper.view(visit)))
        data=self.body()
        # Only a plan and a next step ask the model.
        self.server.quotas.check('agent' if set(data)&{'goal','turns'} else 'memory',self.visitor)
        if self.command=='DELETE':
            require(not data)
            helper.forget(self.visitor)
            return self.reply(200,dict(visit=None))
        self.new_cookie=True
        try:
            if set(data)=={'goal'}:
                require(valid_text(data['goal']))
                return self.reply(200,helper.start(self.visitor,data['goal']))
            if set(data)=={'done'}:
                done=data['done']
                require(type(done) is list and len(done)<=4 and all(type(i) is int for i in done))
                return self.reply(200,helper.tick(self.visitor,done))
            if set(data)=={'question','answer'}:
                require(valid_text(data['question']) and valid_text(data['answer'],120))
                return self.reply(200,helper.tell(self.visitor,data['question'],data['answer']))
            require(set(data)=={'turns'})
            turns=data['turns']
            require(type(turns) is list and 1<=len(turns)<=8)
            for turn in turns:
                require(type(turn) is dict and set(turn)=={'who','text'} and turn['who'] in ('partner','you')
                        and valid_text(turn['text'],600))
            return self.reply(200,helper.next(self.visitor,turns))
        except LookupError:
            raise Rejected(409,'Tell your agent what you need first.') from None
        except Resting:
            raise Rejected(503,'Your agent can’t answer right now. Sign or type as usual.') from None
        except Spent:
            raise Rejected(503,'The free AI models have reached today’s limit and are back at midnight UTC. Signing, typing and captions still work.') from None

    def static(self):
        path = unquote(self.path.split('?',1)[0])
        if path in ARTICLES and ARTICLES[path].is_file():
            return self.reply(200,article(ARTICLES[path].read_text(encoding='utf-8')).encode(),'text/html; charset=utf-8')
        if path in ('/', '/index.html'):
            self.identity(navigation=True)
            path = '/index.html'
        if path=='/RESULTS.md':
            p = ROOT/'RESULTS.md'
            if not p.is_file():
                return self.reply(200,b'Try both recorded signs and the out-of-list check. Each prediction runs in your browser. Full test notes are pending.',TYPES['.md'])
        else:
            p = STATIC / path.lstrip('/')
            if not p.resolve().is_relative_to(STATIC) or any(x.startswith('.') for x in p.relative_to(STATIC).parts):
                raise Rejected(404,'Not found.')
        asset = p.name.casefold()
        if asset in LISTENING and not self.server.listener or asset in HELPING and not self.server.helper:
            raise Rejected(404,'Not found.')
        if asset in ('iris.mjs','iris.css','iris-live.mjs','iris-word.mjs'):
            self.identity(navigation=True)
            if not self.sentences or (asset=='iris-live.mjs' and not self.sentences.calls):
                raise Rejected(404,'Not found.')
        if not p.is_file() or p.is_symlink():
            raise Rejected(404,'Not found.')
        kind = TYPES.get(p.suffix,mimetypes.guess_type(p)[0] or 'application/octet-stream')
        stat = p.stat()
        vary = p.suffix in COMPRESSIBLE and stat.st_size>1024
        encoded = vary and accepts_gzip(self.headers.get('Accept-Encoding',''))
        if encoded:
            with _compression_lock:
                body = compressed_asset(p,stat.st_mtime_ns)
        else:
            body = p.read_bytes()
        self.reply(200,body,kind,cache=p.suffix in ('.wasm','.onnx','.task','.woff2','.jpg'),vary=vary,encoded=encoded)

    def dispatch(self):
        if self.command in ('GET','HEAD') and not self.path.startswith('/api/'):
            return self.static()
        self.identity()
        if self.command=='GET' and self.path=='/api/health':
            # The private link keeps the page its contest judges were sent, without writing help.
            writing=self.server.connector is not None and not (self.server.invite and self.sentences)
            return self.reply(200,dict(voice=can_speak(), connector=writing, agent=writing and self.server.listener is not None,
                                       iris=self.sentences is not None, listen=self.server.listener is not None,
                                       iris_live=bool(self.sentences and self.sentences.calls)))
        if self.command=='POST' and self.path=='/api/invite' and self.server.invite:
            data=self.body()
            require(set(data)=={'code'})
            self.server.quotas.check('invite',self.visitor)
            if not self.server.invite.opens(data['code']):
                raise Rejected(403,'This link no longer works.')
            self.invited=True
            return self.reply(200,dict(iris=True))
        if self.command=='POST' and self.sentences and self.path in self.sentences.routes:
            return self.sentences.dispatch(self)
        if self.command=='POST' and self.path=='/api/listen' and self.server.listener:
            return self.caption()
        if self.path=='/api/agent' and self.server.helper and self.command in ('GET','POST','DELETE'):
            return self.help()
        if self.command=='POST' and self.path=='/api/suggest':
            args=writing_request(self.body(),self.server.memory,self.visitor)
            self.server.quotas.check('suggest',self.visitor)
            return self.reply(200,self.server.suggestions.get(*args))
        if self.path=='/api/memory' and self.command in ('GET','POST','DELETE'):
            # Browser storage needs a namespace, never the HttpOnly credential.
            # Reject a stale tab before it can write into a different visit.
            self.memory_scope=sha256(('local-phrases:'+self.visitor).encode()).hexdigest()
            if self.headers.get('X-My-Voice-Scope',self.memory_scope)!=self.memory_scope:
                raise Rejected(409,'Visitor changed. Reopen My phrases.')
            # Only opt-in browsers renew their identity beyond a day. SQLite
            # still expires every server-side record after exactly one day.
            self.keep_device = self.headers.get('X-My-Voice-Keep')=='1'
            if self.keep_device:
                self.new_cookie=True
            self.server.quotas.check('memory',self.visitor)
            data = None
            if self.command!='GET':
                data = self.body()
                require(valid_label(data.get('label')))
                if self.command=='DELETE':
                    require(set(data)=={'label'})
                else:
                    require(data.pop('confirmed',False) is True)
                    fields = {'label','text','tone'}
                    if 'vector' in data:
                        fields.add('vector')
                        require(valid_vector(data['vector']))
                    require(set(data)==fields and valid_text(data['text']) and data['tone'] in TONES)
                    self.new_cookie = True
            try:
                items=self.server.memory.apply(self.visitor,self.command,data)
            except ValueError:
                raise Rejected(400,'Record your gesture again.') from None
            except OverflowError:
                raise Rejected(409,'Your phrase list is full. Delete one before adding another.') from None
            return self.reply(200,dict(items=items))
        if self.command=='POST' and self.path=='/api/speak':
            data = self.body()
            require({'text','tone'}<=set(data))
            text,tone = data.pop('text'),data.pop('tone')
            require(valid_text(text) and tone in TONES)
            require(valid_delivery({key:value for key,value in data.items() if key!='keyword'}))
            if 'keyword' in data:
                words=re.findall(r"[A-Za-z0-9]+(?:['’][A-Za-z0-9]+)*",text)
                require(type(data['keyword']) is int and 0<=data['keyword']<len(words))
            self.server.quotas.check('speak',self.visitor)
            # Most lines take a fraction of a second. A short wait keeps the same voice.
            if not can_speak() or not self.server.voice_slots.acquire(timeout=VOICE_WAIT):
                raise Rejected(503,'Use the device voice for now.')
            try:
                audio = voice.synthesize(text,tone,**data)
            except ValueError:
                raise Rejected(422,'Write dates, fractions and signs in words, or use the device voice.') from None
            except RuntimeError:
                raise Rejected(503,'Use the device voice for this line.') from None
            finally:
                self.server.voice_slots.release()
            return self.reply(200,audio,'audio/wav')
        raise Rejected(404,'Not found.')

    def handle_route(self):
        self.close_connection=True
        try:
            self.dispatch()
        except Rejected as error:
            self.reply(error.code,dict(error=error.message))
        except (BrokenPipeError,ConnectionResetError,TimeoutError):
            pass
        except Exception:
            self.reply(500,dict(error='Please try again.'))

    do_GET = do_HEAD = do_POST = do_DELETE = handle_route

if __name__=='__main__':
    cli=argparse.ArgumentParser()
    cli.add_argument('--host',default='127.0.0.1')
    cli.add_argument('--port',type=int,default=8080)
    cli.add_argument('--data-dir',type=Path)
    cli.add_argument('--openrouter-id',help='Explicitly enable the managed Sprites 2 connector')
    cli.add_argument('--endpoint',choices=PATHS,default=PATHS[0])
    cli.add_argument('--iris-gateway',help='Managed IRIS gateway URL')
    cli.add_argument('--iris-model',choices=iris.MODELS,default=iris.MODELS[0])
    cli.add_argument('--iris-live',action='store_true',help='Also translate in real time. Costs twice as much per second')
    cli.add_argument('--iris-public',action='store_true',
                     help="Offer whole sentences to every visitor, not only through the private link. Get Sign-Speak's written approval first")
    cli.add_argument('--iris-daily',type=int,default=iris.DAILY,metavar='SECONDS',
                     help='Video seconds sent to IRIS per UTC day, 30 to 1800')
    cli.add_argument('--deepgram-gateway',help='Managed Deepgram gateway URL. Turns on Conversation Mode')
    args=cli.parse_args()
    if (args.iris_live or args.iris_public) and not args.iris_gateway:
        cli.error('--iris-live and --iris-public need --iris-gateway.')
    if not 30<=args.iris_daily<=iris.DAILY:
        cli.error('--iris-daily is 30 to 1800 seconds.')
    try:
        iris_gateway=iris.Gateway(args.iris_gateway,args.iris_model) if args.iris_gateway else None
    except ValueError:
        cli.error('Check the managed IRIS gateway.')
    try:
        listen_gateway=listen.Gateway(args.deepgram_gateway) if args.deepgram_gateway else None
    except ValueError:
        cli.error('Check the managed Deepgram gateway.')
    gateway=OpenRouter(args.openrouter_id,args.endpoint) if args.openrouter_id else None
    with Agent((args.host,args.port),data_dir=args.data_dir,connector=gateway,
               iris_gateway=iris_gateway,iris_live=args.iris_live,iris_public=args.iris_public,iris_daily=args.iris_daily,
               listen_gateway=listen_gateway) as app:
        def terminate(signum, frame):
            raise SystemExit(0)
        signal.signal(signal.SIGTERM, terminate)
        print('My Voice is ready on port',app.server_port,flush=True)
        if app.invite:
            print('Whole sentences open only with /#invite= and the code in',app.invite.file,flush=True)
        app.serve_forever()
