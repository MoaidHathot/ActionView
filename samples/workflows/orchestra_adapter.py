"""Opt-in producer adapter for a native Orchestra wait or a detached investigation.
Destinations come from a trusted manifest; reviewer-provided text is never a command/URL.
"""
import argparse
import json
import os
import sys
from pathlib import Path
from urllib.error import HTTPError
from urllib.parse import quote, urlencode, urlsplit
from urllib.request import HTTPRedirectHandler, Request, build_opener
from producer import request as actionview


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, *_): return None


def transport(url, data=None, *, stream=False):
    req = Request(url, data=None if data is None else json.dumps(data).encode(),
                  headers={'Content-Type':'application/json', 'Accept':'text/event-stream' if stream else 'application/json'})
    with build_opener(NoRedirect()).open(req, timeout=30) as reply:
        if not stream: return json.load(reply)
        # /run is side-effecting despite being GET. Do not reconnect to it to find a lost ID.
        event = ''; consumed = 0
        for raw in reply:
            consumed += len(raw)
            if consumed > 65536: break
            line = raw.decode().strip()
            if line.startswith('event:'): event = line[6:].strip()
            elif event == 'execution-started' and line.startswith('data:'):
                result=json.loads(line[5:]);
                if isinstance(result.get('executionId'),str) and result['executionId']: return result
        raise ValueError('Missing execution-started receipt')


def base_url(config):
    base=config['host'].rstrip('/'); parts=urlsplit(base)
    if parts.scheme!='https' and not (parts.scheme=='http' and parts.hostname in ('localhost','127.0.0.1','::1')):
        raise ValueError('Configure a loopback or HTTPS Orchestra host.')
    return base


def deliver(envelope, manifest, send=transport):
    r=envelope['response']
    try:
        if r['status']!='claimed' or envelope['entryId']!=manifest['entryId'] or r['instance']!=manifest['instance']:
            raise ValueError('Claim or entry instance mismatch.')
        row=manifest['targets'][r['target']]; base=base_url(manifest)
        name=quote(row['orchestration'],safe=''); path=f'{base}/api/orchestrations/{name}'
        if r['kind']=='answer':
            run=quote(row['runId'],safe=''); step=quote(row['step'],safe=''); path+=f'/runs/{run}'
            pending=send(f'{path}/pending/{step}')
            if pending['createdAt']!=row['pendingCreatedAt']: raise ValueError('This wait is no longer current.')
            answers=r['payload']['answers']; choice=answers.get(row.get('choiceField','choice'))
            if pending.get('choices') and choice not in pending['choices']: raise ValueError('Invalid choice for this wait.')
            payload={'reply':json.dumps(answers,ensure_ascii=False),'respondedBy':'ActionView/'+r['id']}
            if choice is not None: payload['choice']=choice
            address=f'{path}/respond?step={step}'
        elif r['kind']=='review':
            params=dict(row.get('parameters',{})); notes=row.get('notesParameter')
            if notes: params[notes]=r['payload']['body']
            if any(not isinstance(v,str) for v in params.values()): raise ValueError('Orchestra parameters must be strings.')
            address=f'{path}/run?'+urlencode({'params':json.dumps(params)})
        else: raise ValueError('Route this clarification to the evidence producer.')
    except Exception as exc:
        return {'status':'failed','retrySafe':True,'message':f'Orchestra preflight failed: {exc}'}
    try:
        if r['kind']=='answer':
            result=send(address,payload)
            if result.get('accepted') is not True: raise ValueError('No acknowledgement')
            return {'status':'succeeded','externalRef':row['runId'],'message':'Orchestra accepted the human response.'}
        result=send(address,stream=True)
        return {'status':'launched','externalRef':result['executionId'],'message':'Investigation launched; awaiting a terminal run record.'}
    except Exception:
        return {'status':'unknown','message':'Orchestra did not confirm the handoff. Inspect run history before taking another action.'}


def reconcile(av, manifest, send=transport):
    """One read-only inspection of Orchestra history. Missing history never authorizes a relaunch."""
    base=base_url(manifest); endpoint='/api/entries/'+quote(manifest['entryId'],safe='')+'/workflow'
    query='?'+urlencode({'instance':manifest['instance']})
    for r in actionview(av,endpoint+query)['responses']:
        if r['kind']!='review' or r['status'] not in ('launched','unknown') or not r.get('externalRef'): continue
        row=manifest['targets'].get(r['target']); ref=r['externalRef']
        if not row: continue
        try: record=send(base+'/api/history/'+quote(row['orchestration'],safe='')+'/'+quote(ref,safe=''))
        except HTTPError as exc:
            if exc.code==404: continue
            raise
        if record.get('runId')!=ref or record.get('orchestrationName')!=row['orchestration'] or record.get('isIncomplete'): continue
        status=record.get('status','').lower()
        if status not in ('succeeded','failed','cancelled'): continue
        actionview(av,endpoint+'/responses/'+r['id']+query,{'status':'succeeded' if status=='succeeded' else 'failed',
                   'externalRef':ref,'message':'Orchestra recorded '+status+'.','retrySafe':False})


if __name__=='__main__':
    config=json.loads(Path(os.environ['ACTIONVIEW_ORCHESTRA_TARGETS']).read_text(encoding='utf-8'))
    parser=argparse.ArgumentParser(description=__doc__);parser.add_argument('--reconcile',metavar='ACTIONVIEW_URL')
    args=parser.parse_args()
    if args.reconcile: reconcile(args.reconcile,config)
    else: print(json.dumps(deliver(json.load(sys.stdin),config)))
