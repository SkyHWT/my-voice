"""Local-only My Voice receiver. The LAN listener accepts one RTMP publisher."""
import argparse
import ipaddress
import shutil
import socket
import subprocess
import threading
import time
import webbrowser
import agent

def addresses():
    result=[]
    for value in socket.gethostbyname_ex(socket.gethostname())[2]:
        if lan(value) and value not in result:
            result.append(value)
    return sorted(result,key=lambda ip:not ip.startswith('192.168.'))

def lan(value):
    address=ipaddress.ip_address(value)
    return any(address in ipaddress.ip_network(net) for net in ('10.0.0.0/8','172.16.0.0/12','192.168.0.0/16'))

def frames(pipe):
    buf=bytearray()
    while chunk:=pipe.read1(65536):
        buf.extend(chunk)
        while True:
            start=buf.find(b'\xff\xd8')
            if start<0:
                del buf[:-1]
                break
            del buf[:start]
            end=buf.find(b'\xff\xd9',2)
            if end<0: break
            yield bytes(buf[:end+2])
            del buf[:end+2]
        if len(buf)>4_000_000:
            raise ValueError('Unexpected frame size')

class Receiver:
    def __init__(self,host,port=1935):
        self.url=f'rtmp://{host}:{port}/live/myvoice'
        self.pull=None
        self.cv=threading.Condition()
        self.seq=0
        self.image=None
        self.when=0
        self.quit=threading.Event()
        self.proc=None
        self.worker=threading.Thread(target=self.run,daemon=True)
    def start(self):
        if not shutil.which('ffmpeg'):
            raise RuntimeError('FFmpeg is missing from PATH.')
        self.worker.start()
    def run(self):
        while not self.quit.is_set():
            cmd=['ffmpeg','-hide_banner','-nostdin','-loglevel','error','-protocol_whitelist','rtmp,tcp',
                 '-listen','1','-analyzeduration','300000','-probesize','256000','-f','flv','-i',self.url,
                 '-map','0:v:0','-an','-sn','-dn','-vf','fps=24,scale=960:-2','-q:v','5',
                 '-threads','2','-c:v','mjpeg','-f','image2pipe','pipe:1']
            if self.pull:
                cmd=['ffmpeg','-hide_banner','-nostdin','-loglevel','error','-rtsp_transport','tcp',
                     '-timeout','5000000','-analyzeduration','300000','-probesize','256000','-i',self.pull]+cmd[cmd.index('-map'):]
            with subprocess.Popen(cmd,stdout=subprocess.PIPE) as proc:
                self.proc=proc
                if self.quit.is_set():
                    proc.terminate()
                    break
                try:
                    for frame in frames(proc.stdout):
                        with self.cv:
                            if self.image is None: print('Receiving video',flush=True)
                            self.image=frame
                            self.when=time.monotonic()
                            self.seq+=1
                            self.cv.notify_all()
                finally:
                    if proc.poll() is None:proc.terminate()
                    with self.cv:
                        self.image=None
                        self.cv.notify_all()
            if not self.quit.wait(.65): print('Waiting for a new stream',flush=True)
    def latest(self,after):
        with self.cv:
            self.cv.wait_for(lambda: self.seq!=after and self.image is not None,timeout=.45)
            if not self.image or self.seq==after or time.monotonic()-self.when>1.5:return self.seq,None
            return self.seq,self.image
    def close(self):
        self.quit.set()
        if self.proc and self.proc.poll() is None:self.proc.terminate()
        if self.worker.is_alive():self.worker.join(3)

class LocalHandler(agent.Handler):
    def dispatch(self):
        if not self.path.startswith('/wireless/'):return super().dispatch()
        self.identity()
        if (self.command!='GET' or not self.local or self.headers.get('X-My-Voice')!='1'
                or self.headers.get('Host')!=f'127.0.0.1:{self.server.server_port}'):
            return self.reply(403,{'error':'Local My Voice only'})
        receiver=self.server.receiver
        if self.path=='/wireless/status':
            return self.reply(200,dict(url=receiver.url,live=bool(receiver.image and time.monotonic()-receiver.when<1.5)))
        tail=self.path.removeprefix('/wireless/frame/')
        if not tail.isdecimal() or len(tail)>15:return self.reply(404,{})
        seq,image=receiver.latest(int(tail))
        if not image:return self.reply(204,b'','image/jpeg')
        self.frame_number=seq
        return self.reply(200,image,'image/jpeg')
    def end_headers(self):
        if hasattr(self,'frame_number'):self.send_header('X-Frame',str(self.frame_number))
        super().end_headers()

def serve(receiver,port=8766,**kwargs):
    server=agent.Agent(('127.0.0.1',port),**kwargs)
    server.receiver=receiver
    server.RequestHandlerClass=LocalHandler
    return server

def main():
    parser=argparse.ArgumentParser()
    parser.add_argument('--ip')
    parser.add_argument('--mediamtx',action='store_true')
    parser.add_argument('--no-browser',action='store_true')
    args=parser.parse_args()
    ip=args.ip
    if not ip:
        choices=addresses()
        for i,v in enumerate(choices,1):print(i,v)
        if not choices:raise SystemExit('No LAN address. Connect to private Wi-Fi first.')
        if len(choices)>1:
            j=int(input('Choose the Wi-Fi adapter number: '))
            if not 1<=j<=len(choices):raise SystemExit('Invalid adapter.')
            ip=choices[j-1]
        else:ip=choices[0]
    if not lan(ip):raise SystemExit('Use a private LAN IPv4 address.')
    receiver=Receiver(ip)
    if args.mediamtx:
        receiver.pull='rtsp://127.0.0.1:8554/live/myvoice'
    else:
        with socket.socket() as probe:probe.bind((ip,1935))
    with serve(receiver) as app:
        print('Use trusted Wi-Fi only. RTMP is unencrypted. Stop with Ctrl+C.')
        print('Quik custom RTMP:',receiver.url,flush=True)
        print('My Voice: http://127.0.0.1:8766/',flush=True)
        receiver.start()
        try:
            if not args.no_browser:webbrowser.open('http://127.0.0.1:8766/')
            app.serve_forever()
        except KeyboardInterrupt:pass
        finally:receiver.close()
if __name__=='__main__':main()
