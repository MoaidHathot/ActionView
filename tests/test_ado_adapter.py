"""Destination contract tests: fake transport, no credentials or external requests."""
import sys
import unittest
from pathlib import Path
sys.path.insert(0,str(Path(__file__).resolve().parents[1]/'samples/workflows'))
from ado_comment_adapter import deliver


class DestinationTests(unittest.TestCase):
    def setUp(self):
        self.manifest={'entryId':'e','instance':'i','organization':'org','project':'p','repository':'r','pullRequestId':4,'sourceCommit':'a'*40,
                       'targets':{'drafts/first':{'filePath':'/X.cs','line':5}, 'drafts/other':{'threadId':20}}}
        self.envelope={'entryId':'e','response':{'kind':'review','status':'claimed','instance':'i','target':'drafts/first','payload':{'itemId':'first','body':'Edited comment'}}}
        self.calls=[]

    def send(self,url,data):
        self.calls.append((url,data))
        return {'status':'active','lastMergeSourceCommit':{'commitId':'a'*40}} if data is None else {'id':19}

    def test_only_selected_comment_is_sent(self):
        self.assertEqual(deliver(self.envelope,self.manifest,self.send)['status'],'succeeded')
        self.assertEqual(len(self.calls),2); url,body=self.calls[1]
        self.assertTrue(url.endswith('/pullRequests/4/threads?api-version=7.1'))
        self.assertEqual([x['content'] for x in body['comments']],['Edited comment'])
        self.assertEqual(body['threadContext']['rightFileStart']['line'],5)

    def test_old_head_or_instance_never_posts(self):
        self.manifest['sourceCommit']='b'*40
        result=deliver(self.envelope,self.manifest,self.send)
        self.assertTrue(result['retrySafe']);self.assertEqual(len(self.calls),1);self.assertIsNone(self.calls[0][1])
        self.manifest['instance']='another';deliver(self.envelope,self.manifest,self.send);self.assertEqual(len(self.calls),1)

    def test_ambiguous_network_result_is_not_retryable(self):
        def send(url,data):
            if data is not None: raise TimeoutError()
            return self.send(url,data)
        result=deliver(self.envelope,self.manifest,send)
        self.assertEqual(result['status'],'unknown');self.assertFalse(result.get('retrySafe'))


if __name__=='__main__': unittest.main()
