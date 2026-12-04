"""Opt-in per-draft Azure DevOps destination. Reads a trusted publisher-owned manifest,
never a URL/command from a reviewer. One claimed review creates one comment or reply.
See README for environment variables and the manifest format.
"""
import json
import os
import re
import sys
from pathlib import Path
from urllib.parse import quote
from urllib.request import HTTPRedirectHandler, Request, build_opener


def deliver(envelope, manifest, transport):
    response = envelope['response']
    try:
        if response['kind'] != 'review' or response['status'] != 'claimed':
            raise ValueError('This destination accepts claimed PR comments only.')
        if envelope['entryId'] != manifest['entryId'] or response['instance'] != manifest['instance']:
            raise ValueError('Manifest does not match this entry instance.')
        row = manifest['targets'][response['target']]
        if response['target'].split('/')[-1] != response['payload']['itemId']:
            raise ValueError('Unexpected item ID.')
        body = response['payload']['body']
        if not isinstance(body,str) or not body.strip(): raise ValueError('Empty comment.')
        org, project, repo = (quote(manifest[k],safe='') for k in ('organization','project','repository'))
        pr_id = int(manifest['pullRequestId'])
        if pr_id <= 0 or not re.fullmatch('[a-fA-F0-9]{40}',manifest['sourceCommit']): raise ValueError('Invalid PR or source commit.')
        pr = f'https://dev.azure.com/{org}/{project}/_apis/git/repositories/{repo}/pullRequests/{pr_id}'
        remote = transport(pr+'?api-version=7.1',None)
        if remote['status'] != 'active' or remote['lastMergeSourceCommit']['commitId'].lower()!=manifest['sourceCommit'].lower():
            raise ValueError('The PR is no longer active at the reviewed commit. Refresh the evidence.')
        comment = {'content': body, 'commentType': 1, 'parentCommentId': int(row.get('parentCommentId',0))}
        if 'threadId' in row:
            thread = int(row['threadId'])
            if thread <= 0: raise ValueError('Invalid thread ID.')
            path = f'{pr}/threads/{thread}/comments'; payload = comment
        else:
            path = pr+'/threads'; payload = {'comments':[comment], 'status':1}
            if 'filePath' in row:
                line = int(row['line']); file = row['filePath']
                if line<1 or not file.startswith('/'): raise ValueError('Invalid file anchor.')
                pos={'line':line,'offset':1}
                payload['threadContext']={'filePath':file,'rightFileStart':pos,'rightFileEnd':pos}
    except Exception as exc:
        # No POST has been attempted. Do not copy tokens or remote headers to receipts.
        return {'status':'failed','retrySafe':True,'message':f'PR preflight failed: {exc}'}
    try:
        created=transport(path+'?api-version=7.1',payload)
        identifier=created['id']
        return {'status':'succeeded','externalRef':path+'/'+str(identifier),'message':'Azure DevOps acknowledged this comment.'}
    except Exception:
        return {'status':'unknown','message':'The comment request was sent but its outcome was not confirmed. Inspect the PR before retrying.'}


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self,*_): return None


if __name__=='__main__':
    manifest=json.loads(Path(os.environ['ACTIONVIEW_ADO_TARGETS']).read_text(encoding='utf-8'))
    token=os.environ['SYSTEM_ACCESSTOKEN']; opener=build_opener(NoRedirect())
    def transport(url, data):
        req=Request(url,data=None if data is None else json.dumps(data).encode(),headers={'Authorization':'Bearer '+token,'Content-Type':'application/json'})
        with opener.open(req,timeout=30) as r: return json.load(r)
    print(json.dumps(deliver(json.load(sys.stdin),manifest,transport)))
