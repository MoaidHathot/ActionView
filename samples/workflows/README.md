# Interactive workflow pilots

Start an ActionView server on a test data directory. Publish `pr-review.json` and/or `failure-triage.json` with `actionview add --file FILE --wait --strict` using the same config. The JSON is also accepted by `POST /api/entries`. These samples do not install watchers or modify your Orchestra configuration.

**PR:** edit two comments and mark them ready, skip a third, and ask for evidence on the fourth. Close the page, reopen the copied item link, and use **Post 2 comments** to preview the exact drafts. The final confirmation creates a handoff, not a claim that comments have been published.

**Diagnosis:** answer the routing question (select **Create ticket** to reveal the required owner). Stage the failures to investigate and confirm. A launch is not a resolution.

Run the local producer after a question or submission (replace the base URL with your own):

```sh
python producer.py --url http://localhost:5180 --entry pilot-pr-482 --pilot-db pilot.sqlite
python producer.py --url http://localhost:5180 --entry pilot-diagnosis --pilot-db pilot.sqlite
```

The pilot posts selected comments to a **local SQLite destination** keyed by response UUID. It answers clarification requests and returns a detached launch receipt for diagnosis review items. To simulate a child completing, POST `{"status":"succeeded","message":"Verified by the child","externalRef":"run/123"}` to `/api/entries/pilot-diagnosis/workflow/responses/{responseId}`. Re-running the consumer does not repost work.

For real integrations, supply `--adapter PATH` instead of `--pilot-db`. The executable gets one `{entryId,response}` JSON object on stdin after an atomic claim. It returns one JSON report on stdout. Map the stable target to a producer-owned destination; for a selected PR draft post **only that draft**. A broad PowerReview session submit is not a per-draft API. For a detached Orchestra run return `launched` and its actual execution reference; report completion from the child. Timeouts, crashes or malformed adapter replies are ambiguous, never automatic retries. See the [contract](../../skills/actionview/references/interactive-workflows.md).

`ado_comment_adapter.py` is an opt-in real Azure DevOps destination for **review** responses. Set `SYSTEM_ACCESSTOKEN` to an OAuth token authorized for the target PR; set `ACTIONVIEW_ADO_TARGETS` to a trusted publisher-owned JSON file. The publisher binds its known draft UUIDs to exact files/threads, the delivered `receivedAt` instance and reviewed commit. Example manifest shape:

```json
{"organization":"acme","project":"product","repository":"backend","pullRequestId":482,
 "entryId":"pilot-pr-482","instance":"<receivedAt from the delivered entry>","sourceCommit":"<40 hex digits>",
 "targets":{"drafts/draft-timeout":{"filePath":"/Cache.cs","line":18},"drafts/draft-retry":{"threadId":123,"parentCommentId":1}}}
```

Pass the adapter path to `producer.py --adapter ado_comment_adapter.py --kind review`. It checks the current PR head before posting, sends **one** thread/comment per claimed response, and returns the destination ID. Route clarifications to your evidence producer separately. It does not mark drafts submitted inside PowerReview; a PowerReview-integrated producer should reconcile its own ledger against these receipts, rather than running session-wide submit afterward.

`orchestra_adapter.py` bridges a typed answer to an existing native Orchestra pending step, or a selected failure to a detached investigation. Set `ACTIONVIEW_ORCHESTRA_TARGETS` to a trusted manifest, for example:

```json
{"host":"http://localhost:5000","entryId":"pilot-diagnosis","instance":"<receivedAt>","targets":{
  "route":{"orchestration":"triage-parent","runId":"<run-id>","step":"choose-route","pendingCreatedAt":"<createdAt from the native pending record>"},
  "failures/run-a":{"orchestration":"investigate-tracker","parameters":{"runId":"<source run>"},"notesParameter":"reviewerNotes"}
}}
```

Run the consumer with `--adapter orchestra_adapter.py --kind answer --kind review`. The adapter verifies the native wait before responding, and a launch becomes `launched` **only** after Orchestra emits `execution-started` with an execution ID. Run `python orchestra_adapter.py --reconcile ACTIONVIEW_URL` to read terminal child history and finish known receipts; missing history never retries an investigation. Supply the actual host, orchestration names and parameters from your installation.

To run the acceptance test: build the frontend in `src/client` (`npm ci`, `npm run build`), then `dotnet build src/ActionView.slnx -c Release`. Install Python Playwright and Chrome; run `python -B tests/workflow_e2e.py` from the repo. Use `ACTIONVIEW_TEST_BROWSER=chromium` with a Playwright Chromium installation as an alternative. The test starts its own server and destination under a temporary directory.
