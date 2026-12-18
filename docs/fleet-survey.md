# Fleet survey

Where the 50 tasks in `docs/fleet-tasks.md` came from. Three read-only agents surveyed the
code, one per area, each told to cite line numbers and to group its 25 candidates so that
no two change the same file. Of the 75 candidates, 46 became tasks. The Day 21 reviews'
open findings took the other 4 slots. A specification review by another model then
checked the 50.

## Day 21 review findings: 4 tasks

The findings left standing in the reviews of the agent policy (#111), the company brain
(#112) and the agentic workflow (#116), each already a brief.

| Task                                                 | From | The finding                                                                           |
| ---------------------------------------------------- | ---- | ------------------------------------------------------------------------------------- |
| Deny the other env files to the three CLIs           | #111 | `.env.production` and other `.env.*` names aren't denied; OpenCode can edit env files |
| Write OpenCode's commands before removing stale ones | #111 | `sync-commands.mjs` empties the folder before writing                                 |
| Report the brain notes due for review                | #112 | Nothing reports a note past 90 days                                                   |
| Check the gate commands in the pull request template | #116 | Checks isn't compared with CI, and it already lacks the site's build                  |

## The survey: 75 candidates, 46 kept

A candidate is kept when it fixes a real defect or covers a branch that users or the
gate depend on, and shares no file with another task. It is dropped when it is test-only
on a path already covered indirectly, prose only, or weaker than the area's other
candidates. It is set aside when it changes authentication or access, which is a
decision for the user, not a fleet task.

### Libraries, routes and workflows

| #   | Candidate                                                       | Changes                                                      | Outcome                                           |
| --- | --------------------------------------------------------------- | ------------------------------------------------------------ | ------------------------------------------------- |
| 1   | Test readBody's size cap                                        | `src/lib/http.test.ts`                                       | Kept                                              |
| 2   | Cap the body of POST /api/requests                              | `src/app/api/requests/route.ts`, `types.ts`, `route.test.ts` | Kept                                              |
| 3   | Fix listRequests' doc and test openRequestsOlderThan            | `src/lib/requests.ts`, `requests.test.ts`                    | Dropped: covered through the reminders tests      |
| 4   | Test the inbox's name normalization and non-uuid ids            | `src/lib/inbox.test.ts`                                      | Dropped: test-only, low risk                      |
| 5   | Enforce and word the prompt note's 500-character limit          | `src/lib/prompts.ts`, `prompts.test.ts`                      | Kept                                              |
| 6   | Turn malformed Voyage answers into an EmbeddingError            | `src/lib/embeddings.ts`, `embeddings.test.ts`                | Kept                                              |
| 7   | Match robots.txt user agents by whole product token             | `src/lib/robots.ts`, `robots.test.ts`                        | Kept                                              |
| 8   | Refuse NAT64 addresses and a malformed redirect in fetchPage    | `src/lib/web.ts`, `web.test.ts`                              | Kept                                              |
| 9   | Stop scraping when a next link redirects to a page already read | `src/lib/scrape.ts`, `scrape.test.ts`                        | Kept                                              |
| 10  | Ignore inherited names in extract's confidence list             | `src/lib/extract.ts`, `extract.test.ts`                      | Kept                                              |
| 11  | Treat a blank letter or email subject as missing in toRequest   | `src/lib/documents.ts`, `documents.test.ts`                  | Kept                                              |
| 12  | Cap the caller's words that a voice call sends to intake        | `src/lib/voice.ts`, `voice.test.ts`                          | Kept                                              |
| 13  | Test /api/voice's size, budget and missing-secret refusals      | `src/app/api/voice/route.test.ts`                            | Dropped: test-only, same guard as intake's        |
| 14  | Test /api/documents' size refusals                              | `src/app/api/documents/route.test.ts`                        | Dropped: test-only; candidate 25 covers the route |
| 15  | Count wrong keys against the hourly budget on /api/chat         | `src/app/api/chat/route.ts`, `route.test.ts`                 | Set aside: an access change                       |
| 16  | Count wrong keys against the hourly budget on /api/generate     | `src/app/api/generate/route.ts`, `route.test.ts`             | Set aside: an access change                       |
| 17  | Run the proxy on pages that only start like api or ingest       | `src/proxy.ts`, `proxy.test.ts`                              | Kept                                              |
| 18  | Test trace error truncation, context limits and traceTotals     | `src/lib/tracing.test.ts`                                    | Dropped: test-only, low risk                      |
| 19  | Escape the exchange in memory extraction                        | `src/lib/memory.ts`, `memory.test.ts`                        | Kept                                              |
| 20  | Accept the same path spellings in every knowledge tool          | `src/lib/knowledge-tools.ts`, `knowledge-tools.test.ts`      | Kept                                              |
| 21  | Test config's Inngest dev-mode switch and fix two stale docs    | `src/lib/config.ts`, `config.test.ts`                        | Kept                                              |
| 22  | Catch inherited names in the chat's unknown-tool guard          | `src/lib/chat.ts`, `chat.test.ts`                            | Kept                                              |
| 23  | Test notifiedSince's window and link matching                   | `src/lib/notify.test.ts`                                     | Dropped: covered through reminders and watch      |
| 24  | Test the access key helpers, blocked storage included           | `src/lib/access-key.test.ts`                                 | Dropped: test-only, low risk                      |
| 25  | Test /api/documents' refusals on the production build           | `e2e/documents-api.test.ts`                                  | Kept                                              |

### CLIs, docs, the site and the eval sets

| #   | Candidate                                                               | Changes                                                                | Outcome                                                                           |
| --- | ----------------------------------------------------------------------- | ---------------------------------------------------------------------- | --------------------------------------------------------------------------------- |
| 1   | Parse pnpm scrape's lone URL                                            | `cli/scrape.ts`, `scripts/scrape-cli.test.ts`                          | Kept                                                                              |
| 2   | Refuse a directory or an extra argument in pnpm extract and pnpm video  | `cli/extract.ts`, `cli/video.ts`, `scripts/file-cli-args.test.ts`      | Kept                                                                              |
| 3   | Refuse unknown flags in pnpm compare:retrieval                          | `cli/compare-retrieval.ts`, `scripts/compare-retrieval-cli.test.ts`    | Kept                                                                              |
| 4   | Print the usage for pnpm explain --help                                 | `cli/explain.ts`, `scripts/explain-cli.test.ts`                        | Kept                                                                              |
| 5   | Name pnpm eval when its key is missing                                  | `cli/eval.ts`, `scripts/eval-cli.test.ts`                              | Kept                                                                              |
| 6   | Fix cli/chat.ts's header: providers and tools                           | `cli/chat.ts`, `scripts/chat-cli-header.test.ts`                       | Dropped: a comment only                                                           |
| 7   | Refuse arguments in pnpm knowledge:index                                | `cli/knowledge-index.ts`, `scripts/knowledge-index-cli.test.ts`        | Kept                                                                              |
| 8   | Test that a Session sends its tools and passes tool calls on            | `src/lib/session.test.ts`                                              | Dropped: test-only, low risk                                                      |
| 9   | Test formatEntry and /investigate's untested branches                   | `src/lib/chat-commands.test.ts`                                        | Dropped: test-only, low risk                                                      |
| 10  | Say "1 answer" in the chat eval's last line                             | `src/lib/eval.ts`, `eval.test.ts`                                      | Kept                                                                              |
| 11  | Don't invent a token ratio in the retrieval comparison                  | `src/lib/compare-retrieval.ts`, `compare-retrieval.test.ts`            | Kept                                                                              |
| 12  | Keep the extraction eval's percentage from contradicting its verdict    | `src/lib/extract-eval.ts`, `extract-eval.test.ts`                      | Kept                                                                              |
| 13  | Replace the site's boilerplate README                                   | `site/README.md`, `scripts/site-readme.test.ts`                        | Kept                                                                              |
| 14  | Test the site's rules from site/AGENTS.md                               | `scripts/site-rules.test.ts`                                           | Kept                                                                              |
| 15  | Give the site's page Open Graph and Twitter metadata                    | `site/src/app/page.tsx`, `scripts/site-metadata.test.ts`               | Dropped: imports a page into the scripts project, which needs its JSX and aliases |
| 16  | Stop the site loading the Geist Mono font                               | `site/src/app/layout.tsx`, `globals.css`, `scripts/site-fonts.test.ts` | Dropped: weaker than the area's others                                            |
| 17  | Test the MCP entry points' environment checks                           | `scripts/mcp-entry.test.ts`                                            | Dropped: setup errors, rarely hit                                                 |
| 18  | Check the golden set's figures against the knowledge base               | `scripts/golden-facts.test.ts`                                         | Kept                                                                              |
| 19  | Check the extraction eval's expected values against its documents       | `scripts/expected-documents.test.ts`                                   | Kept                                                                              |
| 20  | Test that the numbers in docs/retrieval-comparison.md add up            | `scripts/retrieval-comparison-doc.test.ts`                             | Dropped: a saved report, regenerated by `--save`                                  |
| 21  | Test the cost arithmetic in docs/design/brief-a.md                      | `scripts/brief-a-numbers.test.ts`                                      | Dropped: a pitch, correct today                                                   |
| 22  | Test the input and attempt limits in docs/architecture.md               | `scripts/architecture-inputs.test.ts`                                  | Dropped: weaker than candidate 23 on the same page                                |
| 23  | Name every terminal command and keyed route in the architecture diagram | `docs/architecture.md`, `scripts/architecture-entry-points.test.ts`    | Kept                                                                              |
| 24  | Check that AGENTS.md states each CLI's limits as the code sets them     | `scripts/cli-bounds.test.ts`                                           | Kept                                                                              |
| 25  | Format pnpm explain's refusal cost like the other CLIs                  | `cli/explain.ts`, `scripts/explain-format.test.ts`                     | Set aside: shares `cli/explain.ts` with candidate 4                               |

### Pages and components

| #   | Candidate                                                                      | Changes                                                                                      | Outcome                                              |
| --- | ------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------- | ---------------------------------------------------- |
| 1   | Keep the intake form filled in when a request can't be saved                   | `src/app/requests/new/actions.ts`, `request-form.tsx`, `request-form.test.tsx`               | Kept                                                 |
| 2   | Test RecordingQuestion's error path                                            | `src/app/requests/[id]/recordings.test.tsx`                                                  | Dropped: test-only, low risk                         |
| 3   | Move the request page's recordings into a tested component                     | `src/app/requests/[id]/page.tsx`, `recordings-section.tsx`, `recordings-section.test.tsx`    | Kept                                                 |
| 4   | Require the access key to approve or reject an inbox document                  | `src/app/admin/inbox/actions.ts`, `actions.test.ts`, `review-buttons.tsx`                    | Set aside: an access change                          |
| 5   | Test RemindersButton's key flow                                                | `src/app/admin/inbox/review-buttons.test.tsx`                                                | Dropped: test-only, low risk                         |
| 6   | Name each inbox row's review buttons by its document                           | `src/app/admin/inbox/inbox-table.tsx`, `inbox-table.test.tsx`                                | Kept                                                 |
| 7   | Test that AutoRefresh refreshes only while documents are read                  | `src/app/admin/inbox/auto-refresh.test.tsx`                                                  | Dropped: test-only, low risk                         |
| 8   | Show empty states and failed calls' errors on /admin/traces                    | `src/app/admin/traces/traces-view.tsx`, `traces-view.test.tsx`                               | Kept                                                 |
| 9   | Give each prompt version's Text disclosure its own name                        | `src/app/admin/prompts/prompts-view.tsx`, `prompts-view.test.tsx`                            | Dropped: weaker than the area's others               |
| 10  | Keep protocol-relative links and h1 out of chat Markdown                       | `src/components/markdown.tsx`, `markdown.test.tsx`                                           | Kept                                                 |
| 11  | Say when CodeBlock's copy fails                                                | `src/components/code-block.tsx`, `code-block.test.tsx`                                       | Kept                                                 |
| 12  | Make the Check badge's confidence readable without hovering                    | `src/components/document-fields.tsx`, `document-fields.test.tsx`                             | Kept                                                 |
| 13  | Fix the heading level of RequestsEmpty in the admin overview                   | `src/components/requests-table.tsx`, `src/app/admin/overview.tsx`, `requests-table.test.tsx` | Dropped: weaker than the area's others               |
| 14  | Respect reduced motion in the tool-call spinner                                | `src/components/tool-call.tsx`, `tool-call.test.tsx`                                         | Dropped: a one-class change, too small for a session |
| 15  | Make the chat's thinking dot motion-safe and its key field id unique           | `src/components/chat.tsx`, `chat.test.tsx`                                                   | Kept                                                 |
| 16  | Name the generator's examples group and test its failure messages              | `src/components/generator.tsx`, `generator.test.tsx`                                         | Kept                                                 |
| 17  | Show a generated line chart's single point                                     | `src/components/generated-ui.tsx`, `generated-ui.test.tsx`                                   | Kept                                                 |
| 18  | Test the voice line's limit and unreachable-server messages                    | `src/components/voice-line.test.tsx`                                                         | Dropped: test-only, low risk                         |
| 19  | Show progress on a request's status buttons                                    | `src/app/requests/[id]/status-buttons.tsx`, `status-buttons.test.tsx`                        | Kept                                                 |
| 20  | Mark the current section in the site header                                    | `src/components/site-header.tsx`, `header-link.tsx`, `site-header.test.tsx`                  | Kept                                                 |
| 21  | Use aria-current="true" for the open conversation, and say when there are none | `src/components/conversations.tsx`, `conversations.test.tsx`                                 | Kept                                                 |
| 22  | Add a colocated test for KeyedFileUpload                                       | `src/components/keyed-file-upload.test.tsx`                                                  | Dropped: covered through DocumentUpload              |
| 23  | Check metadata on every page in the e2e test                                   | `e2e/metadata.test.ts`                                                                       | Dropped: test-only, low risk                         |
| 24  | Match admin sections on whole path segments                                    | `src/app/admin/admin-nav.tsx`, `admin-nav.test.tsx`                                          | Kept                                                 |
| 25  | Show each policy's owner on small screens                                      | `src/app/policies/page.tsx`, `page.test.tsx`                                                 | Kept                                                 |

## The specification review

A read-only Claude Sonnet agent checked the 50 tasks against the code for 4 problems:
two tasks that change the same file (hidden overlaps included), wrong claims, criteria an
agent can't check, and tasks too large for one session. It found 23, all fixed in
`docs/fleet-tasks.md`:

- **Same file, 1.** "Keep the intake form filled in when a request can't be saved" needs
  `src/app/requests/new/actions.test.ts` to test the action, so that file joined its list.
- **Wrong claims, 8.** `knowledge.ts` doesn't catch `EmbeddingError`; the proxy's
  `/ingest/:path*` entry must keep matching `/ingest`, so the task now covers only the
  page pattern; a scrape line number was off; "floor the share" would break a passing
  test, so only a failed run rounds down; the documents write numbers as `$2,592.00`, so
  values are compared by digits; AGENTS.md's video "90 at most" is a frame cap, not
  `--every`'s; the eval's bad-option check needs a fake key to get past the new key check;
  and the site header's `usePathname` needs a Suspense boundary under `cacheComponents`.
- **Uncheckable criteria, 14.** Each criterion without an assertion got one, named in its
  task's Test, including 2 whose tests would have passed before the fix (the extract and
  video directory check, and the chat's thinking dot).
- **Too large, 0.** The largest tasks are about 60 to 80 changed lines.
