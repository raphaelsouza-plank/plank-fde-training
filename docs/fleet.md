# The fleet's first 50 tasks

All 50 tasks the fleet dispatched are merged, one squash commit each, with no revert. Main
passed `pnpm check` and the answer eval after every batch. The agents were fast and kept to
their briefs. The time went into getting the merge queue right against GitHub's rules and
Claude's usage limit. `node scripts/fleet.mjs report` prints the numbers below. Tasks are named by their GitHub
issue (#117 to #166), and pull requests as "PR #n".

## The numbers

| Measure                               | Value                                                                        |
| ------------------------------------- | ---------------------------------------------------------------------------- |
| Tasks merged                          | 50 of 50 (2 after a person approved them)                                    |
| Reverts                               | 0; 10 checks of main, all passed                                             |
| Merges per hour, as the report counts | 0.7, from the first brief to the last merge                                  |
| Merges per hour, while the queue ran  | about 60 with merges side by side; about 14 once each needed main merged in  |
| Brief to merge, median and p90        | 71h 47m and 74h 11m                                                          |
| Brief to pull request, median and p90 | 4 and 13 minutes (1 to 28)                                                   |
| Verdicts                              | 24 APPROVE and 19 APPROVE WITH SUGGESTIONS on the first review; none against |
| Extra sessions                        | 6, all spent by a bug in the queue, none by a task                           |
| Cost of a review                      | about 0.58 dollars at API prices, down from 0.95 (see "The queue")           |

The brief-to-merge times count the three days the pull requests waited before the merge
queue existed: the agents opened them on December 18, and the queue first ran on December 21. The queue's own rate, about 60 merges an hour, dropped to about 14 once main required a
pull request up to date with it: each merge then waits for its update's CI, one at a time.

## Task shapes that worked

- **One behaviour, one function, one named test.** A guard against a malformed input, a
  limit enforced and tested, an edge case fixed: #124 (malformed Voyage answers), #125
  (robots.txt user agents by whole token), #126 (NAT64 addresses in fetchPage), #128
  (inherited names in extract's confidence list), #135 (inherited names in the chat's tool
  guard). 2 files each, a PR in 3 to 4 minutes, approved on the first review.
- **A terminal command's arguments.** Refuse what it doesn't take, and say what it does:
  #137 (pnpm scrape's lone URL), #138 (pnpm extract and pnpm video), #139 (pnpm
  compare:retrieval), #140 (pnpm explain --help), #142 (pnpm knowledge:index). The brief
  names the command, the bad input and the message, so nothing is left to guess.
- **A test that keeps a document honest.** One test file that checks a doc against the code
  or the data it describes: #147 (the site's rules), #148 (the golden set's figures), #149
  (the extraction eval's expected values), #151 (the CLI limits in AGENTS.md). 1 file each.
  #151's test is why the later trim of AGENTS.md kept those limits.
- **Small accessibility and copy fixes on one component.** #154 (the inbox's review
  buttons), #158 (the Check badge's confidence), #159 (the thinking dot and the key field).
  2 files, 4 minutes.

What they share: the brief's "Changes only" lists 1 to 4 files, and every PR kept to them;
the test is named in the brief; and the change touches nothing another task touches.

## Task shapes that did not

- **Changes to the agents' own rules or CI.** #117 (deny env files to the three CLIs, in
  `.codex/config.toml` and `opencode.jsonc`) and #120 (the pull request template under
  `.github/`) change what the agents may do or what CI runs. The queue never merges those
  on a review alone, so each waited for a person, then `approve`. Keep these out of a
  fleet batch, or file them as a person's tasks from the start.
- **Pages whose look is the task.** #161 (a generated chart's single point, 28 minutes),
  #163 (the current section in the site header, 22), #164 (the open conversation's
  aria-current, 18), #165 (admin sections on whole path segments, 17) and #166 (a policy's
  owner on small screens, 18) took 4 to 7 times the median. The agents had to find the
  component, its states and its styles before the one-line fix. They merged, but a brief
  for a page should name the component file and the state to show.
- **A task an outsider can claim.** A fork's pull request said "Closes #149" and was taken
  for #149's, marking the task failed. The queue now ignores forks, and takes only a task's
  own branch into main.
- **Suggestions that go nowhere.** 24 pull requests merged on APPROVE WITH SUGGESTIONS, and
  their suggestions are only in their review comments. Nothing files them.

## The queue

Most of the day went into the queue, not the tasks. Each of these stopped or slowed a run,
and each has a fix and a test in `scripts/fleet.mjs`:

- **Main's rules changed mid-run** to require pull requests up to date with main. The queue
  now merges main into a behind pull request (`gh pr update-branch`), waits for its CI, and
  merges at the new head, which counts as reviewed only when its first parent is the head
  the review read. Reverts go through a pull request of their own.
- **GitHub's merge state lags** right after a merge, so 6 approved tasks' pull requests (tasks #143 to #148) looked up to date, were refused, and spent their extra sessions. The queue now asks
  the compare API how far behind a head is, and a merge refused as out of date updates and
  tries once more.
- **Claude's 5-hour limit** failed every review in one run, and each failure sent its task
  to a person: 24 before the run ended. A review that hits the limit now stops the queue.
- **An approved head whose merge never happened** isn't taken up again: #149 (PR #183) was
  approved, then the run stopped before its merge, and its head never changed. It needed
  its recorded review cleared by hand. The queue should merge an approved, unmerged head
  without a new review; it doesn't yet.
- **Reviews cost more than the diffs.** A review started with 73k tokens of context on
  Opus, and each of its 4 reviewers with 34k, for pull requests of 10 to 150 lines. Reviews
  now run on Sonnet without MCP servers, and AGENTS.md went from 75 KB to 20 KB.

## The next 50 tasks

- **The same shape:** one behaviour, 1 to 3 files under "Changes only", a named test, and
  no file another task in the batch touches. The first 50 show it merges on the first
  review.
- **No guarded files.** Nothing under `.claude/`, `.codex/`, `.github/`, `opencode.jsonc`,
  `package.json`, the configs or the lockfile: those go to a person's list, not the fleet.
- **Pages with the component named.** A UI task names the component file, the state to
  show and the test that renders it, so the agent doesn't spend 20 minutes finding it.
- **The suggestions as tasks.** File the 24 APPROVE WITH SUGGESTIONS reviews' suggestions
  that hold up as the next tasks: they are already scoped to a file and a line.
- **The queue soon after the agents.** Run `node scripts/fleet.mjs run` as soon as the
  pull requests open, so brief to merge measures the fleet, not the wait for a queue.
- **One fix in the queue first:** merge an approved, unmerged head without a new review.
