"""Opt-in release acceptance: build client + API/CLI in Release, install Python Playwright, then run this file.
Uses a temporary data directory, ephemeral loopback port and local-only producer destination.
"""
import json
import os
import re
import shutil
import sqlite3
import subprocess
import sys
import tempfile
from contextlib import closing, contextmanager
from pathlib import Path
from threading import Event, Thread

from playwright.sync_api import expect, sync_playwright

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'samples/workflows'))
from producer import consume, pilot

CLI = Path(os.environ.get('ACTIONVIEW_TEST_CLI',ROOT / 'src/ActionView.Cli/bin/Release/net10.0/ActionView.Cli.dll'))
API = Path(os.environ.get('ACTIONVIEW_TEST_API',ROOT / 'src/ActionView.Api/bin/Release/net10.0/ActionView.Api.dll'))


@contextmanager
def server(root):
    cfg = root/'actionview.json'
    cfg.write_text(json.dumps({'dataDirectory':'queue','notifications':{'enabled':False},'watchConfig':False}))
    proc = subprocess.Popen(['dotnet',str(API),'--urls','http://127.0.0.1:0','--config='+str(cfg)], cwd=root,
                            env={**os.environ,'ASPNETCORE_ENVIRONMENT':'Production','DOTNET_ENVIRONMENT':'Production'},
                            stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
    ready, urls, lines = Event(), [], []
    def drain():
        for line in proc.stdout:
            lines.append(line)
            if m := re.search(r'Now listening on: (http://127\.0\.0\.1:\d+)',line):
                urls.append(m[1]); ready.set()
        ready.set()
    thread=Thread(target=drain,daemon=True);thread.start()
    try:
        assert ready.wait(20) and urls,''.join(lines)
        yield urls[0],cfg
    finally:
        proc.terminate();proc.wait(10);thread.join(2)


def run():
    if shutil.which('node'): os.environ.setdefault('PLAYWRIGHT_NODEJS_PATH',shutil.which('node'))
    preferred=Path(os.environ.get('LOCALAPPDATA',''))/'Temp/opencode'
    with tempfile.TemporaryDirectory(prefix='actionview-workflow-',dir=preferred if preferred.is_dir() else None) as td, server(Path(td)) as (url,cfg), sync_playwright() as pw:
        api=pw.request.new_context(base_url=url)
        source=ROOT/'samples/workflows/pr-review.json'; pr=json.loads(source.read_text(encoding='utf-8'))
        def add(*args): return subprocess.run(['dotnet',str(CLI),'add','--config',str(cfg),*args],capture_output=True,text=True,timeout=20)
        key='77018e72-f5a4-4aeb-975c-f2a8eb8036f8'
        args=['--file',str(source),'--wait','--strict','--submission-id',key,'--wait-for-ingest','8']
        initial=add(*args); assert initial.returncode==0,(initial.stderr,initial.stdout)
        receipt=json.loads(initial.stdout); assert receipt['status']=='accepted' and receipt['entryId']==pr['id']
        assert json.loads(add(*args).stdout)==receipt and api.get('/api/submissions/'+key).json()==receipt
        replay=api.put('/api/submissions/'+key,data=source.read_bytes(),headers={'Content-Type':'application/json'})
        assert replay.ok and replay.json()==receipt,replay.text()
        failure=json.loads((ROOT/'samples/workflows/failure-triage.json').read_text(encoding='utf-8')); assert api.post('/api/entries',data=failure).ok
        print('PASS: CLI -> watched inbox -> exact accepted revision, repeat submit is idempotent',flush=True)
        opts={'channel':os.environ.get('ACTIONVIEW_TEST_BROWSER','chrome'),'headless':True}
        b=pw.chromium.launch(**opts); ctx=b.new_context(viewport={'width':1470,'height':920},reduced_motion='reduce')
        ctx.add_init_script("Object.defineProperty(navigator,'clipboard',{value:{writeText:async text=>{window.copiedURL=text;}}});")
        page=ctx.new_page();page.set_default_timeout(9000);errors=[];page.on('pageerror',lambda e: errors.append(str(e)))
        page.goto(url);page.get_by_role('button',name=pr['title'],exact=True).click()
        rows=page.locator('.work-rows'); inspector=page.locator('.work-inspector'); draft=page.get_by_label('Your draft')
        def choose(text): rows.get_by_role('button',name=re.compile(re.escape(text))).click()
        def click(text): inspector.get_by_role('button',name=text,exact=True).click()
        def ready(text):
            draft.fill(text);click('Mark ready');expect(inspector.locator('.work-status')).to_have_text('Ready')
        ready('Set a configurable timeout.');choose('CacheTests.cs:43');draft.fill('Test cancelled reads.');expect(inspector.get_by_role('status')).to_have_text('Saved')
        page.reload();expect(draft).to_have_value('Test cancelled reads.');click('Mark ready')
        choose('Options.cs:11');click('Skip');choose('Retry.cs:82');click('Ask for clarification')
        inspector.get_by_label('What should the producer clarify?').fill('Where is the retry bounded?');click('Send question')
        expect(inspector.locator('.work-status')).to_have_text('Waiting on producer')
        inspector.get_by_title('Copy link to this item').click();link=page.evaluate('window.copiedURL')
        page.close(); db=Path(td)/'destination.db'
        consume(url,pr['id'],lambda e,r:pilot(db,e,r));page=ctx.new_page();page.on('pageerror',lambda e: errors.append(str(e)));page.goto(link)
        expect(page.locator('.work-notes')).to_contain_text('RetryPolicy.cs:12');expect(page.locator('.work-inspector h4')).to_contain_text('Retry.cs:82')
        pr['content'][0]['items'].reverse();pr['content'][0]['items'][0]['detail']='New evidence from the producer'
        before=api.get('/api/entries/'+pr['id']).json()['content'][0]
        assert api.post('/api/entries',data=pr).ok;expect(page.locator('.work-inspector')).to_contain_text('New evidence from the producer')
        state=api.get('/api/entries/'+pr['id']+'/workflow').json()
        assert {k:d['status'] for k,d in state['decisions'].items()}=={'drafts/draft-timeout':'ready','drafts/draft-tests':'ready','drafts/draft-naming':'skipped','drafts/draft-retry':'needsReview'}, (before,api.get('/api/entries/'+pr['id']).json()['content'][0],state)
        page.get_by_role('button',name='Post 2 comments',exact=True).click();preview=page.locator('.work-preview');expect(preview).to_contain_text('Test cancelled reads.');expect(preview).to_contain_text('Set a configurable timeout.')
        if os.environ.get('ACTIONVIEW_TEST_ARTIFACTS'):
            artifacts=Path(os.environ['ACTIONVIEW_TEST_ARTIFACTS']); artifacts.mkdir(parents=True,exist_ok=True)
            page.screenshot(path=str(artifacts/'pr-workbench.png'))
        preview.get_by_role('button',name='Send 2 to producer').click();expect(preview).to_have_count(0)
        consume(url,pr['id'],lambda e,r:pilot(db,e,r));consume(url,pr['id'],lambda e,r:pilot(db,e,r))
        with closing(sqlite3.connect(db)) as conn:
            bodies=[json.loads(row[0])['body'] for row in conn.execute("select payload from effects where target in ('drafts/draft-timeout','drafts/draft-tests')")]
            assert sorted(bodies)==sorted(['Set a configurable timeout.','Test cancelled reads.'])
            assert conn.execute('select count(*) from effects').fetchone()[0]==3 # two posts, one clarification
        print('PASS: edit, autosave, reload, skip, ask, producer reply, reorder, deep link, post exactly two, duplicate consumer pass',flush=True)
        page.goto(url);page.get_by_label('Whose turn').select_option('input');page.get_by_role('button',name=failure['title'],exact=True).click()
        question=page.locator('.work-section').first;question.get_by_label('Route').select_option('Create ticket');question.get_by_label('Ticket owner').fill('on-call');question.get_by_role('button',name='Send answer').click()
        expect(question.locator('.work-status')).to_have_text('Waiting on producer')
        work=page.get_by_role('region',name='Runs to investigate');work.get_by_role('button',name='Mark ready').click();work.get_by_role('button',name='Request 1 investigations').click();work.get_by_role('button',name='Send 1 to producer').click()
        expect(work.locator('.work-preview')).to_have_count(0);consume(url,failure['id'],lambda e,r:pilot(db,e,r))
        path='/api/entries/'+failure['id']+'/workflow';responses=api.get(path).json()['responses']; launched=next(r for r in responses if r['status']=='launched'); answer=next(r for r in responses if r['kind']=='answer');assert answer['payload']['answers']=={'choice':'Create ticket','owner':'on-call'}
        expect(work.locator('.work-receipt')).to_contain_text('Launched');report=path+'/responses/'+launched['id'];assert api.post(report,data={'status':'unknown','message':'Connection lost'}).ok
        expect(work.locator('.work-receipt')).to_contain_text('Outcome unknown');assert api.post(report,data={'status':'claimed'}).status==409
        assert api.post(report,data={'status':'succeeded','message':'Verified completed','externalRef':'pilot/verified'}).ok
        expect(work.locator('.work-receipt')).to_contain_text('Verified completed');print('PASS: typed conditional answer, launched vs completed, unknown cannot replay, destination reconciliation',flush=True)
        batch_entry={'id':'batch-example','title':'Example','type':'test','source':'pilot','actions':[{'label':'Send','effect':'Create one local record','onSuccess':'keep','command':{'type':'http','method':'POST','url':url+'/api/entries','body':{'type':'batch-proof','source':'test','title':'Only once'}}}]}
        assert api.post('/api/entries',data=batch_entry).ok
        batch={'batchId':'17511058-27fd-4f4e-9579-0f56e44c5dea','ids':['batch-example','missing'],'actionLabel':'Send'}
        result=api.post('/api/entries/batch/action',data=batch).json();assert [i['status'] for i in result['items']]==['succeeded','failed'],result
        assert api.post('/api/entries/batch/action',data=batch).json()==result and api.get('/api/batches/'+batch['batchId']).json()==result
        assert len(api.get('/api/entries?type=batch-proof').json())==1;print('PASS: shared action replay returns the same per-item receipt, destination effect occurs once',flush=True)
        # A real click inside an alert nested in a non-default tab in a collapsed section.
        nested={'id':'nested','type':'research','title':'Nested test','source':'test','content':[{'type':'section','title':'Outer','defaultCollapsed':True,'content':[{'type':'tabs','tabs':[{'label':'Other','content':[]},{'label':'Work','content':[{'type':'alert','id':'notice','label':'Inner','body':'Before','editable':True,'actions':[{'label':'Ping local server','effect':'Reads the loopback version endpoint','command':{'type':'http','method':'GET','url':url+'/api/version'}}]}]}]}]}]}
        assert api.post('/api/entries',data=nested).ok;page.goto(url+'/?entry=nested&block=notice');alert=page.locator('.block-alert');expect(alert).to_be_visible();expect(page.get_by_role('tab',name='Work')).to_have_attribute('aria-selected','true')
        with page.expect_response(lambda r:'/blocks/0.0.1.0/actions/0' in r.url) as action:alert.get_by_role('button',name='Ping local server').click()
        assert action.value.status==202;page.locator('.editable-tool[title=Edit]').click();page.locator('.editable-textarea').fill('Human text');page.get_by_role('button',name='Save',exact=True).click();expect(alert).to_contain_text('Human text')
        nested['subtitle']='Republish';assert api.post('/api/entries',data=nested).ok;expect(alert).to_contain_text('Human text')
        page.set_viewport_size({'width':390,'height':800});page.goto(link);expect(page.locator('.work-inspector h4')).to_contain_text('Retry.cs:82');expect(page.get_by_role('button',name='Back to items')).to_be_visible();assert page.evaluate('document.documentElement.scrollWidth <= innerWidth')
        assert not errors,errors;print('PASS: cold nested link opens correct tab; real scoped job + edit; small-screen inspector',flush=True);b.close()


if __name__=='__main__': run()
