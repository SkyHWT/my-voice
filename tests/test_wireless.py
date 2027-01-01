import http.client,subprocess,tempfile,threading,time,unittest,socket,sys
from pathlib import Path
sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
import wireless
class WirelessTests(unittest.TestCase):
    def setUp(self):
        with socket.socket() as s:
            s.bind(('127.0.0.1',0))
            self.rx=wireless.Receiver(*s.getsockname())
        self.tmp=tempfile.TemporaryDirectory()
        self.server=wireless.serve(self.rx,0,data_dir=self.tmp.name)
        threading.Thread(target=self.server.serve_forever,daemon=True).start()
    def tearDown(self):
        self.server.shutdown()
        self.server.server_close()
        self.rx.close()
        self.tmp.cleanup()
    def get(self,path,headers=None):
        c=http.client.HTTPConnection('127.0.0.1',self.server.server_port,timeout=3)
        c.request('GET',path,headers={'X-My-Voice':'1'} if headers is None else headers)
        r=c.getresponse()
        body=r.read()
        c.close()
        return r.status,r.getheader('X-Frame'),body
    def test_access(self):
        for extra in [{},{'Host':'elsewhere','X-My-Voice':'1'},{'X-My-Voice':'1','Sec-Fetch-Site':'cross-site'}]:
            self.assertEqual(self.get('/wireless/status',extra)[0],403)
        self.assertEqual(self.get('/wireless/status')[0],200)
        self.assertEqual(self.get('/wireless/frame/0')[0],204)
    def test_no_stale_frame(self):
        self.rx.image=b'old'
        self.assertIsNone(self.rx.latest(1)[1])
    def test_reconnect(self):
        self.rx.start()
        last=0
        for pattern in ['testsrc2','smptebars']:
            time.sleep(1.2)
            with subprocess.Popen(['ffmpeg','-loglevel','error','-re','-f','lavfi','-i',pattern+'=size=1280x720:rate=30','-t','3','-an','-c:v','libx264','-preset','ultrafast','-tune','zerolatency','-g','30','-f','flv',self.rx.url]) as send:
                try:
                    for i in range(3):
                        for _ in range(9):
                            status,seq,data=self.get('/wireless/frame/'+str(last))
                            if status==200:break
                        self.assertEqual(status,200)
                        self.assertGreater(int(seq),last)
                        self.assertTrue(data.startswith(b'\xff\xd8') and data.endswith(b'\xff\xd9'))
                        last=int(seq)
                    print(pattern,last,len(data))
                    subprocess.run(['ffmpeg','-loglevel','error','-i','pipe:0','-frames:v','1','-f','null','-'],input=data,check=True)
                    self.assertEqual(send.wait(timeout=6),0)
                finally:
                    if send.poll() is None:send.kill()
            time.sleep(.6)
            self.assertIsNone(self.rx.image)
if __name__=='__main__':unittest.main()
