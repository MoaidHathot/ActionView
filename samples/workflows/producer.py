"""One pass of a cooperative producer, using only the Python standard library.

Default destination is a local SQLite pilot ledger (no posting or job execution).
An operator-supplied adapter can instead consume ONE immutable response on stdin.
It must use the response UUID for destination idempotency/reconciliation; see README.
"""
import argparse
import json
import sqlite3
import subprocess
import sys
from contextlib import closing
from urllib.error import HTTPError
from urllib.parse import quote
from urllib.request import Request, urlopen


def request(base, path, body=None):
    req = Request(base.rstrip('/') + path, data=None if body is None else json.dumps(body).encode(),
                  headers={'Content-Type': 'application/json'})
    with urlopen(req, timeout=15) as result:
        return json.load(result)


def consume(base, entry_id, handle, instance=None, kinds=None):
    path = '/api/entries/' + quote(entry_id, safe='') + '/workflow'
    state = request(base, path + ('?instance=' + quote(instance,safe='') if instance else ''))
    for candidate in state['responses']:
        if candidate['status'] != 'queued' or (kinds and candidate['kind'] not in kinds):
            continue
        report_path = path + '/responses/' + candidate['id'] + ('?instance=' + quote(candidate['instance'],safe='') if candidate.get('instance') else '')
        try:
            item = request(base, report_path, {'status': 'claimed'})
        except HTTPError as exc:
            if exc.code == 409:  # another consumer won, source expired, or user withdrew
                continue
            raise
        try:
            report = handle(entry_id, item)
            if report.get('status') not in ('succeeded', 'launched', 'failed', 'unknown'):
                raise ValueError('Adapter did not acknowledge a known outcome')
        except Exception as exc:
            report = {'status': 'unknown', 'message': f'Cannot confirm destination outcome: {exc}'}
        # If acknowledgement fails, never call handle() again for this claim.
        request(base, report_path, report)


def pilot(db, entry_id, item):
    key = item['id']
    with closing(sqlite3.connect(db)) as conn, conn:
        conn.execute('CREATE TABLE IF NOT EXISTS effects (response_id TEXT PRIMARY KEY, entry_id TEXT, target TEXT, payload TEXT)')
        conn.execute('INSERT OR IGNORE INTO effects VALUES (?,?,?,?)',
                     (key, entry_id, item['target'], json.dumps(item['payload'])))
    if item['kind'] == 'clarification':
        return {'status': 'succeeded', 'message': 'Pilot evidence: the wrapper caps retries at three attempts. See RetryPolicy.cs:12.'}
    launched = entry_id == 'pilot-diagnosis' and item['kind'] == 'review'
    return {'status': 'launched' if launched else 'succeeded', 'externalRef': 'pilot/' + key,
            'message': 'Investigation handed off to the pilot runner.' if launched else 'Recorded in the local pilot destination.'}


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--url', required=True, help='ActionView server URL')
    parser.add_argument('--entry', required=True)
    parser.add_argument('--instance', help='Exact receivedAt, including for a displaced archived instance')
    parser.add_argument('--kind', choices=['review','answer','clarification'], action='append', help='Claim only this response kind (repeatable)')
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument('--pilot-db', help='Local demonstration destination')
    mode.add_argument('--adapter', help='Path to an executable producer adapter. No shell is used.')
    args = parser.parse_args()

    def handle(entry_id, item):
        if args.pilot_db:
            return pilot(args.pilot_db, entry_id, item)
        command = [sys.executable,args.adapter] if args.adapter.endswith('.py') else [args.adapter]
        proc = subprocess.run(command, input=json.dumps({'entryId': entry_id, 'response': item}),
                              capture_output=True, text=True, timeout=120, check=True)
        return json.loads(proc.stdout)

    consume(args.url, args.entry, handle, args.instance, args.kind)
