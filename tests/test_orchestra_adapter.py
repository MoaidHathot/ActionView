import sys
import unittest
from pathlib import Path
sys.path.insert(0,str(Path(__file__).resolve().parents[1]/'samples/workflows'))
from orchestra_adapter import deliver


class OrchestraTests(unittest.TestCase):
    def setUp(self):
        self.manifest={'host':'http://localhost:5000','entryId':'e','instance':'i','targets':{'route':{'orchestration':'parent','step':'choice','runId':'run','pendingCreatedAt':'t'},'issues/a':{'orchestration':'investigate','parameters':{'runId':'trusted-run'}}}}
        self.env={'entryId':'e','response':{'id':'r','instance':'i','status':'claimed','target':'route','kind':'answer','payload':{'answers':{'choice':'Ticket','owner':'reviewer'}}}}

    def test_native_wait_must_match_and_receive_typed_context(self):
        posts=[]
        def send(url,data=None):
            if data is None: return {'createdAt':'t','choices':['Ticket']}
            posts.append(data);return {'accepted':True}
        self.assertEqual(deliver(self.env,self.manifest,send)['status'],'succeeded')
        self.assertEqual(posts[0]['choice'],'Ticket');self.assertIn('reviewer',posts[0]['reply'])
        self.manifest['targets']['route']['pendingCreatedAt']='new';self.assertEqual(deliver(self.env,self.manifest,send)['status'],'failed');self.assertEqual(len(posts),1)

    def test_launch_returns_child_reference_not_success(self):
        self.env['response'].update(kind='review',target='issues/a',payload={'body':'investigate'})
        def send(url,stream=False):
            self.assertTrue(stream);self.assertIn('/investigate/run?',url);return {'executionId':'123'}
        result=deliver(self.env,self.manifest,send);self.assertEqual((result['status'],result['externalRef']),('launched','123'))
        def lost(*a,**kw): raise TimeoutError()
        self.assertEqual(deliver(self.env,self.manifest,lost)['status'],'unknown')


if __name__=='__main__':unittest.main()
