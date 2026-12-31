"""Loopback checks for browser namespaces, stale tabs and unchanged server expiry."""
from http.client import HTTPConnection
import json
from pathlib import Path
import sys
from tempfile import TemporaryDirectory
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import agent
from fake_iris import serving


class Preferences(unittest.TestCase):
    def setUp(self):
        data=self.enterContext(TemporaryDirectory())
        self.server=self.enterContext(serving(agent.Agent(('127.0.0.1',0), data_dir=data)))
        self.now=2000000000
        self.server.memory.clock=lambda:self.now

    def send(self,cookie='',scope='',method='GET',data=None,keep=False,status=200):
        headers={'Content-Type':'application/json','X-My-Voice':'1','Cookie':cookie}
        if scope: headers['X-My-Voice-Scope']=scope
        if keep: headers['X-My-Voice-Keep']='1'
        client=HTTPConnection(*self.server.server_address, timeout=5)
        try:
            client.request(method,'/api/memory',None if data is None else json.dumps(data),headers)
            response=client.getresponse()
            result=json.loads(response.read())
            self.assertEqual(response.status,status)
            self.assertEqual(response.getheader('Cache-Control'),'no-store')
            return result,response.headers
        finally:
            client.close()

    def test_namespace_is_not_a_cookie_and_stale_writes_are_rejected(self):
        _,a=self.send()
        _,b=self.send()
        first=a['X-My-Voice-Scope']
        second=b['X-My-Voice-Scope']
        cookie=b['Set-Cookie'].split(';')[0]
        self.assertNotEqual(first,second)
        self.assertNotIn(cookie[3:],second)
        self.assertRegex(second,r'^[a-f0-9]{64}$')
        self.assertEqual(self.send(cookie)[1]['X-My-Voice-Scope'],second)
        entry=dict(label='hello',text='Just for this visitor.',tone='happy',confirmed=True)
        self.send(cookie,first,'POST',entry,status=409)
        self.assertEqual(self.send(cookie)[0],{'items':[]})
        self.send(cookie,second,'POST',entry)
        self.send(cookie,first,'DELETE',{'label':'hello'},status=409)
        self.assertEqual(len(self.send(cookie)[0]['items']),1)
        self.assertEqual(self.send('mv='+second)[0]['items'],[])

    def test_device_opt_in_renews_only_the_visitor_and_never_the_server_record(self):
        _,h=self.send()
        self.assertIn('Max-Age=86400;',h['Set-Cookie'])
        cookie=h['Set-Cookie'].split(';')[0]
        scope=h['X-My-Voice-Scope']
        entry=dict(label='hello',text='Once a day.',tone='gentle',confirmed=True)
        result,_=self.send(cookie,scope,'POST',entry)
        self.assertEqual(result['items'][0]['expires'],self.now+agent.DAY)
        self.now+=agent.DAY-1
        current,renewed=self.send(cookie,scope,keep=True)
        self.assertEqual(result,current)
        self.assertTrue(renewed['Set-Cookie'].startswith(cookie+';'))
        for token in ('Max-Age=34560000;', 'HttpOnly','SameSite=Lax'):
            self.assertIn(token,renewed['Set-Cookie'])
        self.now+=1
        expired,h=self.send(cookie,scope,keep=True)
        self.assertEqual(expired,{'items':[]})
        self.assertEqual(h['X-My-Voice-Scope'],scope)
