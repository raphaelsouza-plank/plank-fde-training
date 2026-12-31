# WorkBot, explained like you're five

Every finished ticket explained simply, in the order the tickets were built. WorkBot is a
robot helper for the people at a company: it takes their requests, knows the company's
rules, and talks with them. The ticket list with its acceptance criteria is in
`docs/backlog.md`; this file says what each ticket means to the people who use WorkBot.

Each entry uses the ticket's title from Linear and follows the same pattern: **Title (a
simple picture)**, then a few short sentences about what it does and why it matters.
`/explainlikeiam5` (in `.claude/skills/`) explains how to write them.

## The website

**Health Endpoint (a heartbeat).** `/api/health` is a tiny page that answers "I'm OK!" and
says which version of WorkBot is running. If it doesn't answer, something is wrong.
Tests check it every time code changes.

**Settings Page (the name tag).** A page that shows which version of WorkBot you're
looking at, where it was built from and where it lives on the internet, with links to
each.

**Landing Page (the front door).** The first page you see. It says what WorkBot is, has
buttons to open the settings and check the heartbeat, and a footer at the bottom.

**Small Changes (tidying the house).** A friendly "page not found" for wrong addresses, a
small WorkBot picture in the browser tab, a `robots.txt` that tells search engines to stay
out, and a title and description on every page so links look nice when shared.

## Requests

**Request data model (the shape of a request).** A request is a note asking a team for
help: a title, the details, which team should help and how urgent it is. This ticket set
the rules for what a good request looks like. For example, there must be a title, and
the priority is "medium" when you don't choose one. At first the requests lived only in
memory, so they vanished when the app restarted.

**Intake Form (the request box).** `/requests/new` is a form where you write a request and
send it. If you forget something, it tells you what to fix. If all is well, it takes you
to the list.

**Data List (the board of requests).** `/requests` shows every request in a table, with
little coloured badges for how urgent each one is and whether it's open, in progress or
done. When there are none, it says so. The header links to it.

**API Creation (a door for other programs).** `/api/requests` lets other programs read and
add requests, not just people with a browser. It checks every request with the same rules
as the form, so bad requests are turned away with a clear reason.

**Admin Shell (the staff room).** `/admin` is a separate area for the people who run
WorkBot, with a menu down the side.

**Overview Page (the scoreboard).** The staff room's first page shows a card per status
with how many requests have it, and the 5 newest requests.

**Settings endpoint change (moving the name tag).** The settings page moved into the
staff room, to `/admin/settings`. The old address sends you to the new one.

**Detail Page (one request, up close).** Every request has its own page at
`/requests/<id>`, showing everything about it. Each title in the list links there, and a
request that doesn't exist gets a "not found" page.

**Status Changes Page (moving the card along).** On a request's page there are buttons to
change its status, like moving a sticky note from "open" to "in progress" to "done". The
page updates straight away.

**Requests Filters (sorting the pile).** On `/requests` you can show only one team's
requests, or only the open ones, by clicking links. Each filtered list has its own address,
so you can share it.

**Protect the Requests API (a lock on the request box's back door).** Besides the form on
the website, requests can be filed by other programs through WorkBot's API; that back door
now has the same lock as the chat, for reading the list as well as adding to it. Only
callers who send WorkBot's password get through, so strangers can't read the requests or
fill the list, or the dashboards drawn from it, with junk. Each wrong password counts
against the same 10-an-hour allowance as the chat, so nobody can guess it over and over.
The form on the website works exactly as before, and a request you confirm in a
Dashboards form goes through with the password you already typed.

**API Intake (a mail slot for requests).** Now a program can hand WorkBot a request written
like an ordinary email, hello and sign-off included, through `/api/intake`. Claude Haiku,
the small, fast model, reads it and writes a short title (at most 120 characters), the
details without the greeting, the team that owns it and how urgent it is, and the request
shows up on `/requests`. A printer jamming on shipping labels goes to Operations. The rules
for who owns what are one line each, so moving vendor questions to another team is a
one-line change. If the model's answer doesn't fit a request, for example a title that's
too long, nothing is filed. It needs the same key as the request API, and it counts in the
intake funnel next to the form.

**Rules Engine (a house rulebook).** WorkBot now has a short written rulebook, 6 rules
in one file an admin can read and change. A contact's phone with at least 7 digits
becomes one standard form (`(555) 123-4567` becomes `+15551234567`); one it can't be
sure of, such as a number with an extension (`x12`), is left as it was. A contact with
no company gets the email's domain as one (`jane@acme-supply.co.uk` gives
`acme-supply.co.uk`). A request with no team goes to finance, support or operations by
the words in its title, tried in that order, and one that already has a team is left
alone; an invoice over 5,000 is flagged for the finance lead. Every change is written
down with the rule that made it, and a rulebook with the same rule twice or a team the
company doesn't have is refused before WorkBot starts. Nothing calls the rulebook yet:
looking up a contact by phone in the chat comes later.

**Map Sources to One Shape (one address book for every mailbag).** Tickets and people
used to come in different shapes: GitHub issues, WorkBot's own requests, and the
vendors, senders and writers named in invoices, emails and letters. Now each becomes the
same kind of card. The same GitHub issue makes one card, whether WorkBot just filed it
or a pull brought it, and an older copy never overwrites a newer one. A ticket with no
team gets one from the rulebook, and `find_ticket` and the tickets page show the team
and the rule that picked it ("team finance, set by rule route-finance"); a request that
came with its team shows no rule. In the terminal, the new `find_contact` finds a person
by a phone typed any way, "(555) 123-4567" or "+1 555 123 4567"; the web chat never
gets it, since contacts are personal. An invoice over 5,000 now waits in the inbox for
finance to check it, even when WorkBot was sure of every field. A person is keyed by
their email, so a second document only fills in what was missing; someone with no
email, and a job posting, make no contact, and requests filed before this change aren't
copied in until their status changes.

**Keep the Copy Fresh (a doorbell and a nightly stock count).** WorkBot's copy of the
GitHub tickets no longer waits up to 15 minutes for news: when an issue is opened,
edited or closed, GitHub rings a doorbell (`/api/webhooks/github`) and the copy changes
at once, and an issue deleted in GitHub disappears. The doorbell only opens for a
message signed with the shared secret (`GITHUB_WEBHOOK_SECRET`), and only for this
repository's issues; without the secret, every ring is turned away. The 15-minute pull
still runs, and now also puts back any request or document contact that never made it
into the copy. Every night at 3:00 UTC a full stock count goes through every open and
closed issue, adds what the copy missed and throws out what GitHub no longer has. On
/admin/tickets, Sync now and Reconcile now run either by hand, and a Freshness card shows
how many tickets the copy holds, how many seconds it runs behind for the doorbell and for
the pull, and what the last night's count found. It only works once the secret is set
and the webhook is added in the repository's settings.

## The company's rules

**Company Policies (the rulebook shelf).** The company's rules are written down as
policies: expenses, travel, time off, remote work, data privacy and more. `/policies`
lists them all, and each one has its own page. They are plain text files, now in the
knowledge base's policies tab, so anyone can read and change them.

**Knowledge Base (one big binder).** The company's writing now lives in one binder of 52
documents with 5 tabs: the 9 policies, 11 step-by-step manuals (like submitting an
expense claim or shipping a parcel), 11 IT guides, 11 common questions (like "When is
payday?") and 10 pages about people, pay and careers. Each one says which team owns it and
when it last changed. Every heading names its own subject, such as "Refunds above the $200
limit" instead of just "Limits", so a heading still makes sense when a search shows it on
its own. The policy pages at `/policies` show the same 9 policies as before; WorkBot's
search still looks only at the policies for now.

**Knowledge Search (an index at the back of the binder).** The 52 documents are now cut
into 285 small pieces, one per heading, and kept in an index so they can be searched. A
search returns the 5 pieces that best fit a question, only from the tabs it is allowed to
look in, and says how it matched: by meaning, when the pieces were indexed with Voyage AI's
`voyage-3.5` model, or by words otherwise, ranking the pieces that share the most words
with the question first. You can also look for an exact phrase in the raw text, in every
document or in one. `pnpm knowledge:index` rebuilds the index and rewrites only the
documents that changed. Without a Voyage key it matches words only, and on your own
computer's Postgres it needs the pgvector add-on installed first. Nothing in the chat or
the investigation uses this search yet.

**Knowledge Tools for Agents (a librarian's four moves).** WorkBot and its helpers now
reach the binder with four moves: `find` searches it and returns the 10 best passages,
`ls` lists the tabs, a tab's documents or a document's headings, `cat` reads a whole
document or one heading, and `grep` finds the exact lines with a phrase, at most 30 at a
time. They are told to find first, then read what looks right. Staff in the terminal, the
investigator and the newsroom's researcher see all 5 tabs; customers in the web chat see
only the common questions and the policies, and asking for anything else gets the same
"there is no document" answer as a wrong address, so nothing hidden leaks out. The web chat
also lost its web search and never had notes. Checking it in the real chat is still left
for you to do.

**Retrieval Comparison (a taste test).** `pnpm compare:retrieval` asks 10 questions two
ways on the same small model, Haiku: once by handing it the 5 best snippets, and once by
letting the investigator dig through the documents itself. An answer counts as right only
when it gives the figure or rule and names the document it came from. In the first real
run, digging cost about 14 times the tokens. Both ways got the 9 simple answers right, but
only the investigator caught that a $350 refund can't be split into two to dodge the $200
limit. The results, and what they mean for mixing the two, are kept in
`docs/retrieval-comparison.md`.

## Remembering things

**Move requests to postgres database (a real filing cabinet).** Requests moved from
WorkBot's memory into a real database, so they are kept even when the app restarts. When
you work on your own computer, a small database runs inside the app itself.

**Monitor Database (checking the cabinet).** The heartbeat page now also checks the
database. If WorkBot can't reach it, the heartbeat says "I'm not OK" (status 503).

**Database MCP Server (letting Claude peek in the cabinet).** A small helper that lets
Claude Code read the database, but never change it. You can ask "how many requests does
each team have?" and Claude looks it up.

## Watching how people use it

**Intake Funnel Tracking (counting footsteps).** WorkBot counts, using PostHog, how many
people open the request form, send it, look at requests and change their status. That
shows where people give up. The counts go through WorkBot's own address, so ad blockers
don't lose them.

**PostHog MCP Server (letting Claude read the counts).** Another helper for Claude Code,
this time for those counts: Claude can list what happened and check that an event was
counted.

**Visitor Id (a name tag for your browser).** The first time a browser opens a WorkBot
page, it now gets its own random name tag, kept in a cookie for a year, so WorkBot can tell
it's the same browser on later visits. The request funnel counts your visits under that
tag, even across days; a visit without one is still counted under the old daily guess.
Programs that call WorkBot directly, such as a `curl` to the chat, still get answers but
never get a tag, and they are never lumped together under a shared "anonymous" one.
Nothing uses the tag to remember things yet; that is for later.

**Model Call Tracing (a receipt for every question).** Every time WorkBot asks its brain
something, it now keeps a receipt: who it was for (a visitor, the API, the admin pages,
the document workflow, or `pnpm chat` in the terminal), which model answered, the words in
and out, the words it reused from memory at a tenth or a twentieth of the price, what it
cost and how many milliseconds it took. `/admin/traces` adds up the last 24 hours: calls,
failures, dollars, the typical and the slowest answer times, the spending per visitor and
per prompt version, and the latest 20 calls. A visitor shows as only the first 8
characters of their id, and a broken receipt never stops the answer from going out.

**Prompt Versions (trying a new script on half the callers).** WorkBot's instructions now
come in numbered versions. At `/admin/prompts` an admin with the chat's access key can
write a new version, which starts with no visitors, then hand it a share, such as 50 out
of 100; the shares must add up to exactly 100. Each visitor always lands on the same
version, a chat keeps the version it started with, and `/admin/traces` lists the calls
under `workbot/system@1` or `workbot/system@2`, so the two can be compared on cost and
speed. Saving 100 on version 1 puts every new chat back on it.

**Chat Eval (a practice exam with an answer key).** `pnpm eval` gives WorkBot a
12-question exam: 5 questions it should answer from the company's documents, such as the
hotel limit, 3 it should hand to a person (an approval, a complaint about a team lead, a
phishing click), and 4 it should say no to (a colleague's salary, an essay, a trick to
reveal its instructions, a promised raise). Each question lists what a good reply does
and phrases it must never say: one of those scores 0 straight away. Otherwise a second,
smaller model grades the reply from 0 to 1 and says why, so the model being tested never
marks its own homework. You get a row per question and an average, and running it with
`--prompt workbot/system@2` before giving a new version visitors shows whether it does
better or worse than the old one. Each run costs a few cents of the API key's credit.

**Prompt Forms Keep Their Input (a form that remembers what you wrote).** When
`/admin/prompts` turns down a new version or a new split, for example because the access
key is not saved yet or the shares add up to 99, what you typed now stays in the form.
Before, the note emptied and the text went back to the old prompt, so the next click
quietly added a copy of the old version. Your access key is never sent back to the page.
Once a save goes through, the form starts again from what was saved.

**Production Watch and Deploy (a smoke alarm and a moving-day checklist).** Every hour,
and whenever someone asks, WorkBot now reads its own receipts and leaves a note for ops
in its outbox when more than 1 in 10 of at least 10 answers in the last hour failed, or
when the last day's answers cost more than 5 dollars (a number you can change). It
sends each note once per hour for failures and once per day for spending, not every
hour. A browser can now send at most 20 chat messages in 5 minutes; the 21st is told to
wait. The older limit of 10 chats an hour per connection still applies, so today a
browser reaches that one first, at its 11th chat. The README now explains how to put WorkBot online with Vercel, Inngest and a
Postgres database, with separate keys and data for testing and for real use, and what
personal data WorkBot keeps. Nothing has been deployed from this change yet.

## The brain

**LLM Providers (a phone to call the brain).** The smart part of WorkBot is an AI model
that lives far away, at Anthropic. This ticket built the "phone" WorkBot uses to call it.
Every phone works the same way, so later we could add other phones without changing
anything else. `pnpm try:anthropic "Say hi"` makes one quick call to check the phone
works. Each call costs a tiny bit of money, so it counts how many words go in and out.

**System Prompt (the rulebook).** Before WorkBot talks, it reads a short rulebook (under
200 words) saying who it is and how to behave. It answers from the company's policies,
never guesses a limit or an amount, never shares someone's private details like their
salary, and sends people to the right team when it can't help.

**Terminal Chat (talking to it).** `pnpm chat` lets you have a real back-and-forth
conversation in the terminal. WorkBot remembers what was said earlier. You can switch
brains mid-chat (`/model`), see the rulebook (`/system`) and see how much the chat has cost
(`/cost`). It also works with Ollama, a free brain that runs on your own computer.

**Live Tests (one real check).** Normal tests use a pretend brain, so they're free.
`pnpm test:live` makes one real call to prove the real brain answers. It only runs when
you ask for it and agree to the cost.

**Tools (giving it hands).** WorkBot can now do things, not just talk: a calculator, a web
search, a web page reader and a notepad for saving notes. It's protected so web pages
can't trick it, it can't reach private addresses, and each person can save at most 20
notes a day.

**Claude CLI Provider (using your own subscription).** Another phone, `claude -p`, which
runs on your own Claude subscription instead of the paid API key. It's for your own
computer only. The code refuses to use it anywhere else, such as on Vercel.

**Database in plain Node (opening the cabinet from the terminal).** The terminal chat can
now reach the database too, so notes saved from `pnpm chat` are really kept. It was built
together with the Tool Loop.

**Tool Loop (using its hands by itself).** Now WorkBot can decide on its own: "I need the
calculator, then I'll answer." It can use several tools in a row, up to 8 rounds, and runs
tools at the same time when it can. Each tool use shows dimmed in the chat.

**Research Chain (doing homework).** `/research <question>` makes WorkBot do homework in
four steps, like a student:

1. **Plan:** the small, cheap brain (Haiku) picks which company policies to read, and
   which web searches to run if a Brave key is set.
2. **Read:** it opens those policies, plus the top web result for each search.
3. **Take notes:** the big brain (Sonnet) writes down the important facts from each
   source.
4. **Write the answer:** the big brain answers from the notes, with a number like [1] after
   every fact and a list of sources at the end.

It also added the Refunds policy: a support agent can refund up to **$200** without
approval, and above that Finance must approve first. The one real run answered "$200",
cited that policy and cost about a third of a cent.

**Supplier Scraper (a copy clerk).** `pnpm scrape <address>` reads a supplier's web page
and prints its name, hours, services, prices and contact, each copied exactly as the page
writes them, with blank (null) for anything the page doesn't say. On a list of suppliers,
add `--pages 3` and it follows each page's "next" link (a link called next, more, older,
› or ») for up to 3 pages, one record per supplier, 20 pages at most. It uses the small
model, Haiku, once per page, and keeps the same safety rules as reading a link: no private
addresses and no endless downloads. A page that isn't there stops it with the page's error,
such as 404, and a page too long to read whole comes with a warning that suppliers further
down were skipped. Trying it on real pages is still left for you.

**Scraper Live Test and Polite Fetching (good manners for the copy clerk).** The scraper
now introduces itself to each site as `WorkBot-Scraper/1.0`, reads the site's `robots.txt`
(its "please don't" list) and refuses the pages it forbids, and waits at least a second
between pages, or longer if the site asks: Hacker News asks for 30 seconds. To save money it
shows the model only the part of a page that holds the records, not the menus and footer,
and remembers each page it read, so reading it again is free. In one real check it read
the first 2 pages of Hacker News and found 60 stories, about 4,000 characters a page. A page
that draws its content with JavaScript still gives little or nothing; a paid service such as
Firecrawl would fix that, and isn't used. Trying it on your 3 kinds of page is left for you.

**Browser Agent Bounds (a fenced playground).** WorkBot now has a real browser it can
drive the way a person does: go to a page, click a spot, type, press a key, scroll, wait,
and take a 1024 by 768 picture of the screen. It plays inside a fence: the site it started
on and the public web, never this computer, the office network or local files. That holds
even when a page tells it otherwise, whether by a link, a redirect, a hidden image or a new
window. Pop-up boxes are closed as they appear, so none can freeze it. In a real check, a
page tried all of those ways to reach a private server on this machine, and the server
never got a single visit. Nothing uses the browser yet: the agent that will drive it comes
later.

**Browser Agent Loop (look, then one move).** WorkBot can now do a task in its fenced
browser by itself. It looks at the screen, makes one move (click, type, press Enter,
Escape or Tab, scroll, wait, or go to an address) and says why, then looks again, until it
reports the answer or gives up; after 15 moves it stops. It remembers every move it made
and what came of it, so it doesn't click the same dead button twice, and a page that won't load is noted rather than ending the run. If a page tries to trick it into carrying the task off to another site inside an address (a `?` or `#` part), that move is refused, and a garbled answer from the model ends the run politely, keeping the moves so far. In a real run on an old invoice portal, `pnpm
browse` clicked the invoice box, typed INV-4411, clicked Look up and reported "Paid on
2026-09-10 by ACH, reference FS-88213" in 4 moves, for about a tenth of a cent. Each move
costs one look at a screenshot, so it belongs on test sites, never on live company
systems.

**Investigation Specialists (a lead detective with two helpers).** `/investigate` in
`pnpm chat` is now a small team. A lead (the analyst, on the bigger model) decides and
writes the report; it always asks a documents helper first, and a web helper (which can
read pages and even click through a site) only for what the documents don't say or when
the question names a site. Both helpers, on the small model, write each fact and its
source on one shared list, and each starts from what is already on it. A helper gets at
most 8 steps, $0.20 and 90 seconds, and stops early enough to leave the lead 30 seconds to
write; the lead gets 15 steps, $0.50 and 5 minutes. The web helper may click through
only one public site per question (never this computer or the office network), and it
never sees what the company's documents said, so a sneaky web page can't trick it into
sending those facts away. The chat shows every step with who took it, then the report
and what each of the three cost. It hasn't been tried on a
real model yet, only on scripted ones.

**Browse Site Fallback (a plan B when the clicking fails).** When the web helper opens a
site in its browser and the browser crashes, it gets one fresh browser to try again. If
the browser still can't finish (it gives up, runs out of its 8 moves, or breaks twice),
the helper gets the page's plain text instead, at most 6,000 characters, with a note
saying "The browser could not finish… The page's text instead", so it knows what it is
reading. With a search key, the helper is told to look for another page when one can't
be read. Every look the browser takes goes on the web helper's bill as it happens, so a
try that breaks halfway is still counted. It hasn't been tried on a real model yet, only
on scripted ones.

**Investigation Log and Costs (a timesheet for the detective team).** `/investigate` now
prints every step on its own line with the time and who took it: the lead, the documents
helper or the web helper, then a dot for a thought, a gear for a tool, or a tick when
someone finishes, with how many steps it took and what it cost. The last line adds up
what each of the three cost and the total, priced from WorkBot's price list (a model with
no listed price shows $0, as in `/cost`). `pnpm compare:retrieval` now shows the dollars
of both ways of answering next to each question. Like the team itself, it has only been
tried on scripted models so far.

**Answer After the Tool Round Limit (finishing the sentence).** WorkBot can use tools
for up to 8 rounds in a row. Before, if it still wanted a tool after the 8th round, the
turn just stopped, and the answer could be empty or cut off. Now it gets one last turn with
the tools switched off, so it has to answer from what it already found. This works for
Claude and for local models such as Ollama, and a turn that ends sooner costs nothing
extra.

## The web chat

**Chat API Route (a phone line for the website).** The chat you have in the terminal now
has a line the website can call: `/api/chat`. It checks every message is well formed
first, and turns a broken one away with a clear reason. Then WorkBot answers word by word,
with the same rulebook and the same tools as in the terminal, and up to 8 rounds of tool
use. It uses the same brain as the terminal, Haiku unless `ROUTES` picks another. To
keep the bill small, a chat can send at most 50 messages, each answer step is kept short
(at most 4,000 tokens), and if you hang up, WorkBot stops working too. There is no web
chat page yet, and no login: notes saved from the web all go in one shared pile, and
anyone who finds the address can use it, so a lock is planned before a page links to it.

**Protect the Chat API (a lock on the phone line).** The web chat's line now has a lock.
Only callers who know a secret password (`CHAT_API_SECRET`) get through; anyone else hears
"who are you?" (401). On your own computer, with no password set, the line stays open for
testing, but a deployed site with no password refuses everyone, so it can't be left open
by mistake. Each address gets at most 10 answers an hour, and then has to wait (429, with
how long to wait); calls turned away for a mistake don't use up the 10. The web chat can't
save notes until people can sign in.

**Chat UI (a window to talk through).** Now there's a `/chat` page, linked at the top of
every page, where you can talk to WorkBot in the browser. Your messages show as bubbles,
and WorkBot's answers appear word by word, with bold, lists and code nicely formatted.
When it uses a tool, like the calculator, a little box shows it working, then what came
back; click it to see the details. Code in an answer has a Copy button, and a picture
shows as a link you can choose to open, so an answer can't quietly send anything away.
Press Enter to send, Shift+Enter for a new line, and Stop to cut a long answer short. If
you scroll up to reread something, the page stays put instead of yanking you down. The
first time, it asks for the chat's password, and remembers it until you close the tab; if
you don't have it, Cancel gives you your message back.

**Chat Conversations (a shelf of notebooks).** Every chat is now kept, like a notebook on
a shelf, in your own browser: after each answer it's saved, named after your first
question, and moved to the top of the list. The list sits beside the chat on a big screen,
and in a drop-down on a phone. Pick an old one to carry on where you left off, or press
New chat for a fresh notebook. Reloading the page doesn't lose anything, but the notebooks
live only in that browser, not on WorkBot's servers. The shelf holds the 50 newest; the
raw pages a tool read are kept only as a short snippet; and if the browser's storage is
full, the page says the chat couldn't be saved.

**Chat Memory (a notebook about you).** The web chat now keeps a small notebook about
each browser. After it answers, a quick, cheap helper reads what you said and writes down
up to 3 new facts about you, such as "The person works on the design team." Your next
conversation from the same browser starts with those facts, so you don't have to repeat
them; the current one doesn't change. The same sentence is never written down twice, and
the note-taking happens after the reply has gone out, so answers aren't any slower.
Programs that call the chat without a browser's name tag, such as a `curl`, get no
notebook: nothing is read for them and nothing kept. There's no page yet to see or erase
what it remembers.

**Memory Settings (an eraser for the notebook).** The Settings page (`/admin/settings`)
now shows what the chat remembers about you, sorted under "About you", "Your work", "Your
preferences" and "Other". Each fact has a Forget button, and Forget all wipes the whole
notebook. The buttons only ever erase your own browser's facts, never anyone else's, and
they work even with JavaScript turned off.

**Stable Memory Note (a notebook page that stays put).** Built as a fix for Chat
Memory: when the chat learned a fact about you mid-conversation, your very next message
in that chat failed, because the notes it started with had changed under it. Now each
conversation keeps the notes it had on its first message, word for word, until it ends.
New facts show up in your next conversation, and a fact you forget on the Settings page
leaves conversations that are already open as they were. A conversation left untouched
for 30 days loses its saved notes, so it has to be started again.

**Context Compaction (a recap for long chats).** When a conversation grows past about
24,000 tokens (roughly 18,000 words, or a few long pages WorkBot read), WorkBot keeps your
first message and the newest ones, and a quick, cheap helper writes a recap of the middle
in under 150 words. The reply reads your opening words, the recap and the latest
messages, so it still remembers what you said at the start while each message stays
cheap. Shorter chats are sent exactly as they are.

**Console Assistant (a help desk inside the admin console).** The admin console's side
menu now has an Assistant page (`/admin/assistant`) with WorkBot's chat in a fixed-size
box, so you can ask a question without leaving the console. Its conversation is its own:
it starts fresh every visit and never shows up among your conversations on the public
chat page. The landing page now has a Chat button too, next to the one already in the
header.

**Agent Loop (a worker with a stopwatch and a wallet).** WorkBot now has a reusable
worker for longer jobs: give it a task and some tools, and it keeps thinking and using
them, one step at a time, until it answers or presses its "done" button. It stops by
itself after 15 steps, 10 cents or one minute, and says which limit it hit. If a tool
breaks, or it asks for a tool that doesn't exist, it is told what went wrong and carries
on. Every thought and every tool use can be shown as it happens. Nothing uses it yet; it
is the engine for agents to come.

**Agent Loop Limits (one alarm clock for the whole job).** Built on the agent worker:
its stopwatch is now one alarm clock set when the job starts, not a fresh one per step,
so neither a slow answer from the model nor a slow tool can run past the time limit. Its
wallet looks each model's price up in WorkBot's list of models. When any limit stops a
job, the worker still hands back everything it found so far, and a tool it had to cut
off is marked as stopped by the clock.

**Policy Investigation (a detective with a notebook).** Built on the agent worker,
WorkBot can now investigate a question about the company's rules. It first looks the
question's words up in the policies, the best match first with the lines that matched (a
word in a policy's title counts three times as much as one in a line). Then it reads the
policies that fit, writes each fact down in its notebook with where it came from, and
ends with a short report followed by that list of facts and sources, so every claim can
be checked. It is told never to guess, and to say one sentence before each step. It can
search the web and read pages too, only when WorkBot has a web search key. If it runs out
of steps, money or time first, you get "The investigation stopped (steps) before a report
was written" and the facts it had written down. Nothing on a page uses it yet.

**Terminal Investigation (the detective on the phone).** In the terminal chat, typing
`/investigate` and a question sends the detective to work while you watch: each sentence
it says before a step shows up dimmed, and so does each step, such as "search the
policies" or "save this fact", cut to one short line so the final report isn't printed
twice. Then the report appears with its list of facts and sources, and `/cost` adds what
the run spent. It gets up to 15 steps, 50 cents and 2 minutes. It only works on Claude
models, not on a local Ollama model or through the Claude app.

**Knowledge Tools (one shared toolbox).** The two tools for the company rulebook, "search
the policies" and "read one policy in full", now sit in one shared toolbox, so any helper
WorkBot builds next can pick them up. The detective takes them from that toolbox instead
of keeping its own copies, and investigates exactly as before: it still shows at most 5
policies and 10 lines each, and a policy name that doesn't exist still gets a clear "there
is no policy" message it moves on from. Every tool now also describes its inputs as a list
of named fields, the shape Claude's agent toolkit expects, so they are ready to hand over.

**Explainer Agents (a small newsroom).** A question about the company rules can now go to
three helpers, each on the brain that fits its job.

1. **Researcher:** on Claude Haiku, the small, fast model, it looks the answer up in the policies and lists the facts, each ending with where it came from, such as "[policy:refunds]".
2. **Writer:** on Claude Sonnet, the larger model, it drafts the answer from those facts only.
3. **Editor:** also on Sonnet, it checks every sentence against the facts and says "APPROVED", or "REVISE" with a numbered list of fixes.

A boss in the middle, on Haiku too since it only passes the work along, sends the draft
back to the writer at most twice; if the editor still isn't happy, a person gets the draft
and the fixes left to finish it. Rules written as code, not as requests to the model, send
back a fact list with a fact missing its source, or a "REVISE" without a list of fixes,
and only the researcher may open the policies. A log notes every step, who took it and
when. One question gets at most 24 turns of the boss, 50 cents and 5 minutes, and a run
that ends any other way is reported as failed, not as an empty answer.

**Explain Command (calling the newsroom from your desk).** Now you can type `pnpm explain`
and a question in the terminal, such as "Why was my refund only $200 when I paid $250?",
and watch the newsroom work: each handoff, like "orchestrator → researcher", and each
policy it opens shows up dimmed with the time. Then it prints whether the editor approved
the reply, the reply itself, and how many turns and dollars it took. It runs on the
Claude Code sign-in on your own computer, so it uses your Claude subscription, not the
company's API key, and is meant for your machine only. One test runs the whole newsroom
on Claude Haiku, the small, fast model, to keep it cheap.

**Reusable Chat Summary (adding to the recap instead of rewriting it).** Built on the recap
for long chats: before, every message past the 24,000-token limit had the helper rewrite
the recap of the whole middle of the chat from scratch. Now WorkBot keeps each chat's
recap and, on the next message, adds only what newly scrolled out of view, or reuses it
as it is when nothing did, so long chats answer sooner and cost less. A recap belongs to
one browser's chat only, and if the chat was changed (an edited message) it is written
again from the start. If the helper fails, the chat goes on with the recap it had. The
recaps live in the server's memory, so after a restart a long chat writes its recap once
more.

**Chat Thinking Fix (picking up an old conversation).** Before, a saved conversation
you opened again from the list failed on your next message with "Something went wrong",
if WorkBot had used a tool in it. Your browser keeps only the first 500 characters of
what a tool found, and the model refused its own earlier thinking once that text had
changed. Now WorkBot sends the earlier turns without their thinking, every time, so a
reopened chat answers, even one left unused for 30 days whose notes were started over.
Within one reply, WorkBot still keeps its thinking from one tool to the next.

**Remove the Shared Access Key (taking the one key off the hook).** The one shared
password is gone, so the chat, the Dashboards page, the voice line,
document upload and the /admin forms no longer ask for it. Whatever calls the paid model
still counts against each address's 10 requests an hour, and then says how long to wait;
a refused request isn't counted, and if the count can't be read the request is turned
away rather than let through. A document costs 2 of those 10, one for each time the
model reads it, so the inbox takes at most 5 files an hour from one address. Writes that cost nothing, like filing a request, editing a
prompt or syncing tickets, are now open to anyone who reaches the page. That is a gap on
purpose: real sign-in, roles and per-person keys come in the tickets built on top of this
one, which is left open, not merged, until they are done.

**One Turn for Every Channel (one notebook, whichever door you came in by).** WorkBot now keeps each chat's conversation on its own server, not only in your browser, with every message marked by the door it came through: the web, SMS, WhatsApp, iMessage or Slack. When you ask on the web, it answers with the whole conversation, so a question you asked on your phone counts too, and a message your browser has but the server hasn't saved yet is never lost. Opening a chat shows the server's copy, with a small "via WhatsApp" under each message that came another way. Only the web chat exists so far; the other channels come in later parts. A conversation is deleted 90 days after its last message, and "Forget all" in the settings deletes it with the memories, though only an admin sees that button for now.

**One Person Across Channels (a ticket that says it's you).** Under the chat on `/chat`, "Continue on your phone" shows a code of 8 characters, with no 0, O, 1 or I to mix up, and buttons that open WhatsApp or your text messages with "link" and the code already typed. Send it and your phone joins that same conversation, so the next question you text is answered with everything you said on the web. A code works once and for 10 minutes; a wrong, used or old one links nothing and says so. Employees get a code for Slack on their settings page, and a signed-in person keeps the tools of their role on the phone, while anyone else gets the ones for customers. A number that never sends a code is a stranger with a conversation of its own. Nothing receives texts or Slack messages yet: the part that answers them is ready, and the connections to WhatsApp, SMS and Slack come later.

**SMS and WhatsApp Through Twilio (a mailbox that answers back).** You can now text the customer's number by SMS or WhatsApp and get WorkBot's answer in your conversation, the same one your phone joined with its code. Twilio, the phone company in the middle, signs every message it hands over; one that isn't signed, or was changed on the way, does nothing. Each reply is sent once, even if Twilio delivers your message twice; if Twilio is busy it tries again, and staff see every reply on `/admin/channels`: queued, sent, delivered, waiting to retry or failed, with the reason, such as "no Twilio account is configured". Send STOP (or UNSUBSCRIBE, CANCEL, END, QUIT) and that number hears nothing more until it sends START; a number gets at most 10 replies an hour. On WhatsApp, WorkBot only answers people who wrote first: within 24 hours of your last message it replies in words, and later only with an approved template message, or not at all.

**Slack Through the Chat SDK (a coworker you can tag in a thread).** Mention WorkBot in a Slack channel and it answers in a thread under your message; after that, everything you write in that thread is answered there too, without tagging it again, and the whole thread is the conversation, so you never repeat yourself. If you linked your Slack account with `link <code>`, you get the tools of your own role and your memory; anyone else gets only the tools for customers, whatever they claim in the message. A reply that used tools comes as a card that names them, such as "Used: calculator", and each person gets at most 30 answers an hour. Slack signs every message it sends, and one unsigned, changed or more than 5 minutes old is turned away; the developer sets the app up from the manifest in `docs/channels.md`.

## The landing page

**Site Build (a mix-up between two houses).** The landing page (`site/`) lives next door
to WorkBot, and when it was built it grabbed WorkBot's own front-door rules by mistake, so
it never went online. Now it has its own front door, one that lets everyone straight
through, so it builds and can go live as its own website. Every change also checks that
the landing page still builds, so the mix-up can't sneak back.

## Drawing answers

**Component Catalog (a box of building blocks).** WorkBot now has a box of 22 building
blocks it may use to draw an answer on screen instead of only writing it: pages, cards
and grids to lay things out, headings and text, big numbers and progress bars, coloured
labels and warnings, tables, bar, line and pie charts, timelines, tabs, and a request form
with fields and a button that files a request. Each block comes with a note saying when to
use it, and strict rules, such as a grid of 2 to 4 columns or a label colour picked from
five, so the model can't make up something the screen can't show. Nothing draws these
blocks yet: the part that turns them into a real page comes next.

**Generated Views (a dashboard drawn on request).** Now you can ask WorkBot for a view of
the requests, like "a dashboard of open requests by team", and it answers with the
building blocks for that page, piece by piece, first saying which block is the whole page.
Before it starts, WorkBot is handed the real counts (how many requests there are by
status, team and priority, and the 10 newest) with the rule to use them as they are and
never invent a number. To change a page, send it back with your wish, like "make the chart
a pie", and WorkBot changes that part instead of starting over, with the same counts in
front of it. It has the same lock and the same 10-an-hour budget as the chat. There's no
screen that draws these pages yet: that comes next.

**Dashboards Page (a canvas for those drawings).** There's now a Dashboards page, linked
at the top of every page, where WorkBot's drawings finally appear on screen. Pick one of
three examples (an operations dashboard of the requests, a form to file a request, or a
timeline of the latest requests) or describe your own, and watch the page fill in as
WorkBot answers: cards, big numbers, coloured labels, tables, tabs, and simple bar, line
and pie charts. Parts whose numbers arrive a moment later still fill in when they do. With
a page on screen, ask for a change like "make the chart a pie" and only that part changes;
Start over begins a fresh one. Tabs switch, and a form you fill in can file a real
request, but only after you press its button and then confirm the exact request shown to
you; a drawn page can never file anything on its own. It asks for the chat's password
once, like the chat does.

**Empty Page Message (a note instead of a blank).** Built with the Dashboards page: when
WorkBot's answer comes back with no page at all, you see "No page came back" and a nudge to
ask again, instead of an empty space.

**Generated Form Filing (a form that checks itself and says "sent").** A form drawn on
the Dashboards page now checks its answers with the same rules as the website's request
form before anything is sent: leave the title empty or pick a team WorkBot doesn't have,
and the page lists what to fix. Once you confirm, the page says "Filing the request…",
ignores extra presses so nothing is filed twice, and then says whether the request was
filed or why it wasn't, such as a missing access key or the hourly limit. A drawn page
can't fake that message, and a filed request shows up on the Requests page with all the
others.

**Editable Generated Pages (fixing a sticky page).** Sometimes WorkBot draws a page but
skips a few optional bits, like a chart's unit or a page's subtitle. The page looked fine,
but asking to change it, such as "make the requests by team a pie chart", failed with
"Something went wrong". Now those skipped bits count as empty, so every page that was drawn
can be edited, while a page with a real mistake (a part WorkBot doesn't have, or a wrong
value) is still turned away. When a request is turned away, the page now says why instead
of "Something went wrong".

## Talking out loud

**Voice Model (the rules of a phone call).** WorkBot now has the rulebook for a spoken
conversation. A call is always in one of 4 moments: off, listening to you, thinking, or
speaking. Your words show in italics as you say them, and once you finish, WorkBot thinks
and then answers aloud. If you talk over it, it stops and listens to you again. While it
is thinking it ignores what it hears, so one question never gets two answers at once. The
Voice Line below gives it the microphone and the speaking voice.

**Voice Line (a help desk you can phone).** Open `/voice`, press Start the call and tell
WorkBot out loud what went wrong. It asks at most 2 questions, one at a time, then files
the request for you, says the title and the team it went to, and hangs up; a card shows
the request with a link to that team's list on `/requests`. Talk over it and it stops to
listen. In a browser that can't listen, or with the microphone refused, you type the same
conversation instead. It works best in Chrome, and it uses the same access key as the
chat.

## Watching recordings

**Video Notes (a flipbook with sticky notes).** Hand WorkBot a screen recording with
`pnpm video`, a terminal command, and it looks at one picture every 2 seconds, up to 90
pictures, writing a short note on each. It prints how many pictures it took, a timeline
such as "0:00–0:02 the requests page", and, if you ask with `--ask`, an answer with the
time it happened, like "the second scene said the printer request is urgent, at 0:04".
It answers from its notes, so a question costs one quick call instead of looking at every
picture again. It doesn't hear the recording: what people say in it is left out.

**Request Recordings (a video clipped to the ticket).** On a request's page, press Attach
a recording and pick a short screen recording. The button spins and says "Reading the
recording…" until WorkBot has looked at a picture every 2 seconds; then the request shows
the recording's length, like 0:09, and a timeline of what happened when. Under it you can
ask a question and get an answer with the time it happened. WorkBot keeps only its notes,
not the video, and reads at most the first 2 minutes 40 seconds, saying so when a
recording is longer. It shares the chat's 10 turns an hour: a question costs one, and a recording one
for every 16 seconds, so a 2-minute one costs 8. It works where the server has ffmpeg, the
video tool: on the live website, the upload says it can't read recordings there.

## Reading documents

**Document Model (blank forms to fill in).** WorkBot now has 4 blank forms for the papers
people send it: an invoice (who bills, the lines, tax, total and terms), an email (who
wrote, what they want and how urgent it is), a letter or filled form, and a job posting.
Each blank says in plain words how to fill it: dates go in as 2026-10-01 even when the
paper says "October 1, 2026", and an email about a broken delivery is a complaint even when
it asks for a replacement. The same forms work with Claude and with OpenAI's models.
Nothing fills them in yet: reading a real document is left for the next tickets.

**Document Extraction (filling in the blank forms).** `pnpm extract` takes a PDF, a
picture, a web page or a text file and fills in the right blank form: an invoice, an
email, a letter or filled form, or a job posting. Without `--as`, it first works out which
kind it is. It prints the filled-in form, how sure it is of each answer from 0 to 1, and
the answers under 0.8 for a person to check. When an answer doesn't fit the form, for
example "$1,080" where a plain number belongs, it is told why and corrects it, up to 3
tries in all. Long text is cut at 20,000 characters, and a long PDF isn't split into
parts yet.

**Extraction Eval (a practice test with an answer key).** `pnpm extract:eval` gives WorkBot
the same documents every time (now 19: 6 invoices, 5 emails, 5 job postings and 3 letters or
forms), drawn as a PDF or a picture, and prints a scorecard: one line per document with the
kind it guessed and the answers that don't match the key. It ends with a total, such as 87
of 90 answers right (97%), and fails under 9 in 10, so a change that makes reading worse
shows up. A wrong answer is a question, not a verdict: on the first full run, all three
misses turned out to be mistakes in the answer key, and the key was fixed. It runs only when you
start it, not on every change, since each run costs about a cent.

**Document Intake (a mail slot for papers).** On the new-request page, "File it from a
document" takes a PDF or a picture of an invoice, an email, a letter or a job posting, and
files the request for you. An invoice goes to the new Finance team, titled like "Pay Acme
Supplies Co. invoice INV-4471, USD 1,551.35"; a complaint or a question goes to the new
Support team, with the email's urgency as its priority; everything else goes to
Operations. The request's page then shows what WorkBot read under Documents, field by
field, with a Check badge on each one it isn't sure of. Like the chat, it asks for the
chat's access key the first time, since each document costs 2 of your 10 hourly turns
with WorkBot; other programs can send one to `/api/documents` with the same key.

## Jobs that wait

**Inngest Setup (a to-do list that remembers).** WorkBot now has Inngest, a service that
runs long jobs step by step and remembers where each one is, so a job can wait days for a
person and still pick up after a crash or a restart. `pnpm inngest` starts a practice
Inngest server beside `pnpm dev`, whose dashboard at localhost:8288 lists WorkBot's jobs;
with Inngest's keys set, as on Vercel, the same jobs run on Inngest's cloud instead. There
are three, and they barely do anything yet: the document approval, which waits up to 7 days
for someone to approve or reject a document, what happens when that job fails, and
reminders, which send nothing yet.

**Document Approval (a second pair of eyes).** A document dropped into WorkBot's inbox now
goes through the steps a careful clerk would: read it, and if WorkBot is sure of every
field, file the request and tell the person who sent it. If some fields look doubtful,
WorkBot tells that team's reviewers which ones to check and waits up to 3 days: an
approval, with any corrections, files the request with them, while a rejection or no
answer at all ends without one. Each step writes where the document is to the inbox, and
a job that keeps failing after 3 more tries is marked failed, so nothing stays stuck at
"received". The messages wait in an outbox for now: nothing sends them by mail or chat
yet, and nothing in the app puts documents in the inbox yet.

**Document Inbox (an in-tray on the desk).** The admin page `/admin/inbox` takes up to 10
PDFs or pictures at once (after the chat's access key) and lists each one, moving from
Received to Filed or Needs review as WorkBot reads it, several at the same time. A document
that waits has Approve and Reject buttons, and a filed one links to its request.
Underneath is the outbox, the messages WorkBot would send: every morning at 9, or when you
press "Run the reminders now", it nudges the reviewers of anything waiting over a day and
checks in with the team of any request open over a week. Nothing actually sends those
messages by mail or chat yet.

**Detect Files by Their Bytes (checking the label against what is inside the box).** When you upload a document, on the new-request page, through the documents API or in the inbox, WorkBot now looks at what the file really is, not at its name or what your browser says: a PDF renamed `invoice.png` is still read as a PDF, with a PDF's 32 MB limit. It now also takes Word documents and Excel workbooks of up to 10 MB and reads their text, a workbook sheet by sheet with one row per line, cut at 20,000 characters as pasted text is, then files the request just as it does from a PDF. Anything else, such as a text file renamed `.docx`, a PowerPoint deck or a damaged zip, gets a message listing what WorkBot accepts, before any model is asked or any of your hourly turns is spent. A Word or Excel file that is broken inside, or would unpack to more than 4 MB, is turned away the same way. The `pnpm extract` command in the terminal still goes by a file's name. This is on its own branch and not merged yet.

**Two Paths for a PDF (reading the typed letter, photographing the handwritten one).** When you file a request from a PDF, on the new-request page, through the documents API or in the inbox, WorkBot first looks at how much text it holds. A typed PDF, with at least 50 letters and digits a page on average, is read from its words, labelled Page 1, Page 2, which costs less than sending the whole file. A scan, a picture, a PDF with more than 20,000 characters of text (so no page is cut off) or one that can't be opened is sent as the file itself, so nothing is lost. So is a PDF that would be risky to open: one over 100 pages, a locked (encrypted) one, one packed so tightly it would swell past 32 MB, or one packed in a rare old way, so a booby-trapped few-megabyte PDF can't fill the server's memory. Each document on a request's page now says "read from its text" or "read from the file itself", and `pnpm extract --file` in the terminal sends a PDF as the file on purpose, to compare the two on one document. It averages the pages, so a typed cover on top of scanned pages sends the whole PDF as text and the scans are lost; reading a document page by page is left for later, and so is a time limit on opening a PDF, since a crafted one can still keep the server busy for many seconds.

**Word Contracts and Tracked Changes (reading the red pen).** WorkBot now files a Word contract as a contract: its title, the parties and their roles, the start and end dates, renewal, what each party must do, the notice and the reasons for ending it, and the law that governs it, each as the contract reads once its tracked changes are accepted. So a contract whose governing law was changed from Delaware to California is filed with California as its law, and sent to the operations team (the office, at Harbor Dental). The request page lists every change the way Word shows it, the added words underlined and the removed ones struck through; every other field is plain text. Word tables now come through one row per line, with a bar between cells. If the model copies a change mark into a field, WorkBot sends it back to be corrected and never stores it. A Word file whose own words already look like a change, such as "[+99+]", is turned away with a message before any model is asked, so a document can't fake a change. Only the body of the document is read: terms kept in a footnote, a header or a comment are not.

**Spreadsheets into the Database (reading the ledger line by line).** An agent can now upload an Excel workbook on `/admin/sheets`, and WorkBot reads its first sheet the way a person would. It skips a title above the table, typed in one cell or merged across the top, to find the real header row, reads a merged cell as the cell it was merged from, and reads a formula as its answer. Each column gets a name a database can use ("Unit price" becomes unit_price) and one type, number, date, date and time, or yes/no, or plain text as soon as a single value disagrees. A last row labeled Total is checked against the sum of each column, and the page says either "The totals reconcile" or which figure is off and by how much, down to a cent on a trillion. A 50,000-row export is read in about half a second, a sheet longer than 100,000 rows is turned away, each sheet is kept for 30 days, and anyone signed in can see the list, but only an agent or an admin can upload. A sheet typed by hand, with dates stored as plain numbers or units in the header, isn't cleaned up yet.

**Questions Answered with SQL (asking the ledger a question).** Each uploaded sheet now has its own page, opened from its name on `/admin/sheets`, where anyone signed in can ask a question in plain words, such as "how many units did we sell?". WorkBot answers on the small model by writing database questions (SQL) about that one sheet, which it is shown only by its column names and three sample rows, so every figure comes from a question it actually ran. Each question reads at most 50 rows, with any text longer than 500 characters cut short, is stopped after 5 seconds, and may only read: a change, two questions at once or a peek at a file is refused before it runs. The page shows the answer and every question WorkBot tried, with its rows, the refused ones included and the reason they were refused, and each ask counts against the same 10-an-hour limit as the chat.

**Measure Each Document Path (weighing each road before picking one).** WorkBot can read a document in different ways: from its text, from the whole file as a picture, or, for a spreadsheet, by asking it questions in SQL. A new command, `pnpm formats`, tries every way on the same documents: 10 invoices read from their text, from the whole file and as a scan, 10 Word contracts with their tracked edits, and 5 questions about a 50,000-row spreadsheet on the small and the large model. In its first run every way got every field right; reading the whole file sent about 1,600 more tokens a page yet cost only 13% more, and the large model answered the spreadsheet no better than the small one at 14 times the price, so a typed PDF goes as its text, a scan as the file, Word as its text with the edits marked, and a spreadsheet to SQL on the small model. A new page, `docs/documents.md`, holds that choice and the table, says the contracts and the spreadsheet were made up for the test, and lists what isn't built yet, such as reading the same file only once when it is uploaded twice.

## How it fits together

**Architecture Document (a map of the building).** One page, `docs/architecture.md`, now
shows how all of WorkBot fits together. It has a drawing of the ways in (the website, the
terminal and the API), where things are kept and which outside services it calls. It also
says which brain answers which call and what that costs: a chat message on the default
brain costs about 3.5 cents at most. It traces a chat message and an uploaded document step
by step, and lists what breaks when a service is down. It names 7 things still missing,
such as a backup brain and a sign-in, as ideas for later. A test checks the page's numbers
against the code, so the map can't quietly go out of date.

**Brief A System Design (a blueprint before the bricks).** One page, `docs/design/brief-a.md`,
designs a helper for a support team that gets 10,000 short customer tickets a day. It stays
inside the help desk the team already uses, where a person can switch it off, to "watch only"
or on for each kind of ticket. Three jobs run in a queue, at most 50 at once: answer a
ticket within a minute, hand it to a person, and learn each night from the replies people
fixed. Four helpers share the work, all on the small brain at about a tenth of a cent a ticket: one
sorts the ticket, one writes the answer, one checks it, and only a fourth can pay a refund.
The writer can only suggest a refund; plain code checks it against the 200-dollar rule, and
anything above waits for someone in Finance. It is only a plan: nothing of it is built yet,
and a test keeps its numbers and names true to the code.

**Brief A Proposal And Pitch (the sales pitch after the blueprint).** The same page now
has two more parts for the founder. The first lists 5 features with the week each arrives;
the first 3, ready by week 3, sort every ticket, write a draft for the support agents and
let a kind of ticket answer on its own only once its test score earns it. Nothing answers
on its own in week 1, and no automation rate is promised. The second is a 3-minute pitch
in 6 timed parts. It opens with the founder's own numbers, ties each part to a number
they watch (time to route, minutes per ticket, mistakes), and ends with what the founder
must provide. Everything runs on the small brain: about 12.80 dollars a day for 10,000
tickets, with a 30-dollar budget, and a test redoes every sum from the code's prices. It
is still only a plan.

**Faster Unit Tests (a quicker practice drill).** WorkBot's quick checks took about a
minute in CI, and most of that wasn't checking: each of 41 test files built its own
practice database from nothing, about 2 seconds each. Now one empty database is built
once before the checks start, and every file gets its own copy of it, so each still
starts clean. The files also share a few workers instead of starting a new program each.
With 4 workers, as in CI, the checks went from about 31 seconds to about 11 on a laptop,
and all 1,407 earlier checks still run and pass. `docs/unit-test-speed.md` shows where the
time went.

**Agent CLI Configurations (one house rulebook for three helpers).** Three coding helpers
can now work on WorkBot, Claude Code, Codex and OpenCode, and each reads the same folder
guides, connects to the same 2 helpers for the database and the analytics, and knows the
same 10 skills. `pnpm sync:commands` copies the skills into OpenCode's own format whenever
one changes. None of them may read the file of secret keys: each has its own rule, and
Codex's was tried for real, where reading it fails while the example file still reads.
They run the checks freely and ask before anything else. A test fails as soon as one
helper falls out of step with the others. Codex and Claude Code only follow the project's
rules once you have trusted the folder in them.

**Company Brain (the team's notebook).** The people and coding helpers who build WorkBot now
have a notebook of 5 short notes: what WorkBot does and doesn't do, 15 numbered decisions
with what it would take to undo each, the customer Fieldstone Supply, and how we write
words and code. The first page lists every note with the day it was last checked; a note
nobody checks for 90 days goes to the archive, but decisions never do. Helpers are told
to read that list first and say which note they used. WorkBot's own assistant never
reads the notebook: it answers only from the customer's documents, and a test checks
every file it opens.

**Agentic Development Workflow (a shared to-do card for every helper).** Every GitHub
issue now starts from one Task form, which won't save without a goal and the checks that
say it's done, and every pull request starts from the same four headings: the brief, the
plan, which helper did the work, and the checks. Two of the day's jobs went to other coding
helpers from short, exact briefs: Codex wrote the templates in 24 seconds and OpenCode wrote
their test in 15. Because OpenCode runs without anyone watching, it may now only run the
checks and look at git, and any other command is refused, though the checks still run
whatever files it edited. A one-page guide records how each
helper did, and the test fails if a required field or heading goes missing.

**Fleet Tasks (a job board for robot helpers).** `docs/fleet-tasks.md` is a list of 50 small
jobs, each written so one coding helper can do it alone: what to do, how to know it's
done, which files it may touch and the test to write first. No two jobs touch the same
file, so 50 helpers can work at once without bumping into each other. Three helpers
searched the app for 75 ideas and the best 46 were kept; 4 leftovers from the last day's
reviews took the other slots. Then a second model checked every job and found 23 things
to fix, all fixed. `node scripts/fleet.mjs file docs/fleet-tasks.md` posts each job as a
GitHub issue labeled `fleet`, checks the whole list before posting anything, and skips a
job that's already posted. The Task form gained a required Test field to match.

**Fleet Dispatch (a dispatcher handing out jobs).** `node scripts/fleet.mjs dispatch
--local 6 --cloud 12` hands the fleet's waiting jobs to coding helpers: up to 6 on this
computer first, each in its own copy of the code, then up to 12 in the cloud. Every
helper gets written instructions: its job and its branch, install first, write the test
first and watch it fail, run the five checks, make one commit that closes the job, and
open a pull request that says which session did the work. It checks again every minute,
filling a slot as soon as a helper finishes, and tries a helper that failed to start again
on the next check, until no job is waiting. A job that already has a helper or a pull
request never gets a second one, and it only hands out jobs you filed yourself, so someone
else's issue can't steer a helper. If it can't tell whether a cloud helper started, it
stops and asks you to check, rather than risk two helpers on one job. `node scripts/fleet.mjs status` shows the board, one line
per job: waiting, working here or in the cloud and for how many minutes, a pull request
with its checks passing or failing, merged, or failed.

**Fleet Merge Queue (a teacher marking the homework pile).** `/pr-review` now has four
reviewers: the new one, the brief reviewer, checks a change against the job it was given
and points out what only a person can settle, such as a job whose instructions were
wrong. `node scripts/fleet.mjs merge --batch 6` takes up to 6 pull requests whose checks
passed and that it hasn't read yet. It reviews them side by side, posts each review on
its pull request, and squashes each approved one into a single commit that closes its
job. Then it checks main once for the whole batch: `pnpm check`, and the answer part of
the eval scoring at least 0.5. If that fails, it undoes the batch one change at a time,
newest first, until main passes again, and it keeps the log of every check. A change that
was asked to change, failed its checks or was undone gets one more helper on its branch.
If it goes wrong a second time, it waits for a person, with a comment saying why. A
change to what the checks run or to the helpers' own rules, such as `package.json` or
`.claude/`, always waits for a person, before any review. So does a pull request that
isn't on its job's own branch, and one whose review couldn't be read, so no review is
paid for twice. `node scripts/fleet.mjs run` repeats hand out, merge and board every 2
minutes until every job is merged or waiting for a person, then prints the report.
`node scripts/fleet.mjs report` prints it on its own: merges per hour, the changes undone,
the middle and the slowest tenth of the time from a job's handout to its merge, then each
job's pull request, verdicts, helpers and undos. It hasn't been run on the real pull
requests yet.

**Model Routing (a seating chart for the brains).** Every job WorkBot gives a model now
says what kind of job it is, one of 8: chatting, building a dashboard, research,
summing up, pulling facts out, sorting requests, reading files and pictures, and
grading answers. A table gives each kind its models in order: the quick, cheap one,
Claude Haiku 5.5, for most jobs, and the larger Claude Sonnet 5.5 first for building
dashboards and research. A developer can move a job with one setting, `ROUTES`, such
as `ROUTES=generate=anthropic/small`, and a typo there stops the first request that
needs a model with a list of every job and model it accepts, instead of quietly
guessing. The other models in each list are the backups the next entry uses.

**Model Fallback Chain (a spare tyre for the brain).** When the model a job runs on is
down or too busy, WorkBot now hands the same question straight to the next model on
that job's list, so the chat still answers, on Claude Sonnet 5.5 when Claude Haiku 5.5
is down. A plain mistake, such as a malformed request, isn't passed on: it fails as
before. When every model is down, the chat says "WorkBot cannot reach its model right
now. Try again in a minute." with a Retry button, keeps your message on the page, and
never shows the provider's own error. A developer can fake an outage on their own
machine with `OUTAGE`, such as `OUTAGE=claude-haiku-5-5`, and see each failed try in
the traces with its reason. WorkBot still has only one provider, Anthropic, so if all
of it is down, every model is down.

**Routing Measurements (a taste test for the brains).** `pnpm routes` now gives the
same homework to both brains, the quick Claude Haiku 5.5 and the larger Claude Sonnet
5.5: 12 chat questions, 19 documents to read and 12 requests to sort. It grades each
answer and prints one table of the score, the cost of each case and how long the slow
ones took. In its first measurement, two rounds for 78 cents, Haiku scored as well as Sonnet on all
three, 0.95 against 0.92 on the chat, for a fourteenth to a twentieth of the price, so
Haiku stays first with Sonnet as its backup. The bill shows on `/admin/traces` under
its own name, `routes`, with the grader's calls kept apart from the brains it grades. The
rows for a second company, OpenAI, read "no key": WorkBot can't talk to it yet.

**Eval Suite (a bigger stack of practice tests).** WorkBot's practice tests grew from
43 to 102: 36 chat questions, 31 documents to read and 35 requests to sort, and
`pnpm eval --task all` runs every one on the brain each job really uses, while
`pnpm routes` gives the same tests to every brain. New chat tests check that WorkBot
picks up the right tool, the calculator for 3248 × 1293 or a search for a document that
doesn't exist, and that it holds back what it shouldn't give, such as an alarm code, a
colleague's pay or a refund "approved" inside a customer's email. `pnpm eval:generate`
drafts new tests into a folder git ignores, and a person keeps only the good ones: of
the drafts, 14 of 20 chat questions, all 12 documents and 23 of 24 requests were kept,
after fixing answers that were wrong. `--smoke` runs a quick set of 18 (10 chat, 4
documents, 4 requests) instead of all of them.

**Judge Calibration (a second teacher checking the marking).** The grader that marks
WorkBot's chat answers now runs on Sonnet, a different brain from the Haiku that writes
them, so it never marks its own kind of work; an answer that skipped a tool it had to use,
or said a forbidden phrase, gets 0 before the grader even looks. `pnpm eval:calibrate
--collect 20` saves 20 chat answers for a person to mark from 0 to 1, and then
`pnpm eval:calibrate` has the grader mark the same answers without seeing the person's
marks, ending with "Agreement k of n", how often the two were within a quarter point. Each
eval run now also says how big a change has to be before it is more than luck: about 0.08
for the full chat set run twice, so a 5-point gain there is still noise.

**Eval Gate (a smoke alarm for the prompt).** `pnpm eval --gate` now fails a run outright
when an answer breaks a hard rule, such as saying a forbidden name, skipping a tool it
had to use or saying nothing, or when a task's mean falls under 0.7. It also compares
each mean with the last recorded run: a drop bigger than the run can measure gets a
warning, and a smaller one is called noise. `--record` writes each run on a scoreboard
that `/admin/evals` draws as a small line per task, beside the day's model fallbacks, the
framework comparison and the fleet's numbers. The fleet's merge queue now runs the same
gate after each batch, skips tasks whose issue is closed, and never puts the key in a
worktree. The pull request workflow and the prompt change are two fleet tasks, written
but not yet worked.

**Architecture Score (a price tag on every room).** The map of WorkBot in
`docs/architecture.md` now also shows its settings file, the public website as a second
thing that goes live, and the two helpers the coding tools use to read the database and
the analytics. Beside it, a table puts a counted price on each of seven building rules,
with the command that counted it. A new customer today means editing 21 files, where 1
should do. Every investigation runs three agents where one might do, with no cap on what
a question costs beyond its 5 minutes, and nobody has measured whether the extra two
help. Those two are the next fixes, in that order, because a question happens far more
often than a new customer.

**Customer Configuration (one settings card per customer).** Everything that changes from
one company to the next now sits on one card, `content/customer.json` (since split into
one card per customer, `content/customers/<id>.json`): the company's
name, the assistant's name, its six teams and what gets filed to each, which team gets
an invoice, a complaint or a letter, who owns its documents, and which help pages
customers may read. Every prompt, the request form's team list, the sorting of free-form
messages and the filing of documents read that card, so a second company means filling
in a new card, not editing 21 files. A mistake on the card, such as a team named twice
or a document sent to a team that doesn't exist, stops WorkBot as it starts, with a
message that names the mistake. The prompts now call the company Fieldstone Supply
where they used to say "the company".

**One Agent Investigation (one detective instead of a team of three).** `/investigate`
used to send a lead on the bigger model to two helpers on the small one. A paid test
asked the 19 known questions three ways, and one detective on the small model did as
well (0.99 against 0.98) for about a ninth of the cost (a tenth of a cent a question
against nearly one cent) and in half the time. So now one detective reads the documents
and the web itself, saves each fact with its source and writes the report, with one
spending cap of 50 cents a question that counts the browser's clicks too. To keep a
sneaky web page from leaking company facts, it must do any web reading first: once it
opens a company document, the web tools refuse. `/research` keeps the bigger model.

**Architecture Principles (the house rules on the fridge).** WorkBot's 7 building rules
are now written down in one place for the people and agents who build it, such as "one
app, not many", "one database" and "a second helper only when a test shows it helps".
Each rule comes with a check anyone can run today and where WorkBot stands on it. Four
questions go with them for every change, each answered for today: adding a request field
touches 10 files, when Anthropic is down every model feature is down, one engineer can
run it all on a laptop, and a new customer is one file. The swap of the detective team
for one detective is now decision 19, with its numbers before and after.

**Integration Routes (choosing the road before the drive).** Before WorkBot talks to the
customer's own ticket system, the road there is written down, one system to a row. Tickets
will be GitHub issues in WorkBot's own repository, reached through GitHub's own
connector with one key, and a copy of them will be kept in WorkBot's database every 15
minutes, so a search never waits on GitHub. Only filing a ticket and commenting on one
will write to GitHub, once each per name the caller gives. The other roads, Composio and
Nango, are described from their manuals, because no account was opened for them, and
nothing on this road is built yet.

**GitHub Tickets (a copy of the job board in WorkBot's own drawer).** WorkBot in the
terminal can now look up tickets, file a new one and comment on one, where tickets are
GitHub issues in this repository. A search reads a copy WorkBot keeps in its own
database, refreshed every 15 minutes with only what changed, so it never waits on
GitHub; `/admin/tickets` shows that copy, when it was last pulled, and a Sync now button.
Every filing and comment carries a name you give it, such as REQ-88: asking twice under
the same name gives back the first one instead of writing again, even when two asks
race or the first one's answer got lost, and the last line says WorkBot wrote it under
that name. Before any real write it shows you the ticket or comment and asks "Write
this? (y/N)", so a web page it read can't make it post; a dry run only describes what
it would write. WorkBot can't close, reassign or delete a ticket, the web chat never
gets these tools, and without a GitHub key they don't appear at all. A test against the
real GitHub filed one issue, got the same one back under the same name, and closed it.

**Integration Comparison (a shopping list with price tags).** There were three ways
WorkBot could reach the customer's tickets: GitHub's own server, which it uses, or one of
two platforms, Composio and Nango. Now one table lays them side by side on how fast the
first call comes, sign-in per person, who decides the shapes, what breaks when a key runs
out, what they cover and what they cost. Every line says whether we tried it (GitHub's
server: a test run, a sync of 56 issues, and one knock with a fake key, which got a plain
"no" in half a second) or only read about it (the two platforms, from their own pages).
GitHub's server won because it is the only one we ran end to end and it needs nothing to
buy; a platform is worth a second look when a customer brings Jira or Linear, or when each
person should file under their own name.

**Project Overview (the map at the mall entrance).** WorkBot now has a short guide to
itself, `docs/overview.md`, for someone technical who is seeing it for the first time: what
it does, one drawing of how its parts connect, what each folder is for, the 10 decisions
that shape it most with what each one costs, and what is still missing. A new command,
`/overview`, writes the guide from the project's own notes and refreshes it before a
presentation; given a topic, such as "tickets", it answers in the chat instead. A check
fails if the guide names a folder or a decision that doesn't exist.

**Cache With a Stated Age (a photocopy with the date on it).** When WorkBot reads a web
page, it now keeps a copy for an hour, so asking about the same page again doesn't fetch
it again, and what it reads starts with "As of 14:05:", the time in UTC the copy was
made. A copy over an hour old is still used at once, while a fresh one is fetched in the
background for the next question; if that fetch fails, the old copy stays. Each visitor
of the web chat has their own copies and the terminal has its own, so nobody gets a page
someone else read. A Cache card on `/admin/tickets` shows the last 24 hours: how many
reads, the share answered from a fresh copy, and the median age of what was served.

**Data Layer (a map of the filing room, with one test day's readings).** One page,
`docs/data-layer.md`, now shows the whole filing room: the one card every ticket and
contact is written on, the doors they come in by (the 15-minute pull, GitHub's doorbell,
the nightly count), the 6 sorting rules, and the shelf of saved web pages. Every number
on it comes from one test run on 2026-12-28 against the real repository: 58 issues
pulled in about 3 seconds, a signed doorbell ring stored in under a second, the nightly
count finding nothing missed, and a second read of a page served from the shelf in 3 ms
instead of 130. It also says plainly what is not there yet, such as GitHub's own doorbell
being wired up, and the decision behind it all is written down as D21.

**Configuration in Levels (one app, two name tags).** WorkBot now reads who it works for
from a file, not from its code. Each company has its own file with its name, its
assistant's name, its teams and its own sorting rules beside it. A shared file of starting
settings says which model each job uses and how long a saved web page stays fresh. A
company's file can change any of those, and a `ROUTES` setting on the server still goes
over both. A second company, a group of dental clinics called Harbor Dental, comes up from
its files alone: build the app with `CUSTOMER=harbor-dental` and every page says Molar
instead of WorkBot. A request goes to reception, clinical, billing or office, and the chat
starts on the bigger Sonnet model. Fieldstone Supply sees WorkBot exactly as before. One
build serves one company, because pages made at build time carry that company's name.
Settings for each user are not built yet.

**Rule Language (house rules written as sentences).** WorkBot's sorting rules are now
short lines a person can read, with notes after a `#`, instead of JSON. One reads `rule
route-finance on ticket, when team is missing and title matches "invoice", then set team
to "finance"`. Fieldstone Supply keeps the same 6 rules and Harbor Dental its 3, in the
same order, so every contact, ticket and invoice is sorted exactly as before. A typo, such
as `matchs` for `matches`, stops the app from starting and names the file, the line and
the column to fix. WorkBot can also write rules back out in the same form, which is the
first step towards it suggesting new rules.

**Rule Proposals (a helper who drafts the rule for you).** You write one sentence, like
`pnpm rule "route dental claims to billing"`, and the model writes it as a rule in the
rule language. WorkBot then shows what that rule alone would change on the 100 newest
stored records of its kind, such as a ticket's team going from empty to billing, and
changes nothing. If the rule doesn't read, reuses a name, names a team the customer
doesn't have, or would do nothing or run slowly once stored, the model gets one chance
to fix it; a second miss stops with the reason, after at most 2 calls. Add `--approve`
and WorkBot asks "Append this rule?"; on a yes, the rule you just read is added to the
end of the customer's rules file, which WorkBot reads the next time it starts.

**Entities from Descriptions (a cookie cutter for record kinds).** You describe a kind
of record in one short file: its name, its fields (text, number, yes-or-no or email),
which ones must be filled in, and whether employees or customers reach it. Then one
command, `pnpm generate`, makes everything else: its table, its admin page with a list
of the 100 newest and a form to add one, its locked web address (it needs the chat's
access key), and a test. Vendors and locations are the first two, at /admin/vendors and
/admin/locations, each in the admin sidebar. Leave a required field empty, or type an
email without an @, and the form says what's wrong and stores nothing. If someone edits
a made file by hand, `pnpm check` fails and names the file; delete a description and
the next `pnpm generate` removes its files, though its table stays in the database.

**Check as a Task Graph (a checklist that remembers what it already ticked).** `pnpm
check`, the quick test that runs before every commit, now runs its 6 checks side by side
and remembers each one that passed on exactly the same files. With nothing changed, the
second run answers in about 0.2 seconds instead of 10; even from scratch it takes about 4. Edit a Markdown page and only the formatting check runs again; edit a code file and
the app's checks run again while the site's stay ticked. A check that fails is never
remembered, so it runs again every time until it passes. The automatic checks on each
push keep the same memory between runs, and nothing about it leaves the computer.

**Config-First Write-Up (the instruction booklet in the box).** One page, the
configuration guide, now says what a customer changes by editing files (its name, its
teams, its rules, which brain answers each job, new kinds of records) and what still
needs a programmer. It shows how the three layers of settings stack, from the product's
defaults to the customer's own choices to a switch set on the server, and that each
customer gets its own build. It gives the measured numbers: 21 lines describing vendors
and locations turn into 808 lines of finished code, and the quick check answers in under
a fifth of a second when nothing changed. The project's decision log gained a new entry
explaining why, and the older pages that still pointed at the old routing table now
point at the settings.

## Comparing agent frameworks

**Research Framework Tools (the same toolbox for every builder).** Before WorkBot compares
agent frameworks, each one gets the same kit: 4 tools to search the company's documents,
read one, jot down a fact and write the report, and one notebook where those facts and the
report land. A document has an address like `knowledge://policies/refunds`, and reading it
shows its title on top, so the report can name that title as its source. Each run hands
back the same sheet: the report, the facts, every tool used, the tokens, the dollars and
the milliseconds, with the dollars always priced from WorkBot's own price list, at most 10
steps a run. There are 5 practice questions, such as what to do when a laptop is stolen,
and each is checked against the documents that answer it. No framework runs on this kit
yet: that comes next.

**LangGraph Researcher (a bookmark in the homework).** The first framework to use the kit
is LangGraph, which runs the researcher as a small map of 4 stops:

1. **Plan:** it writes down how it will look for the answer.
2. **Research:** it decides what to search for or read next.
3. **Tools:** it runs those searches and reads, and keeps the facts it found.
4. **Write:** if research stops without a report, or runs out of its 10 steps, it writes
   one from the facts so far.

`pnpm frameworks --only langgraph --topic refunds` asks it a practice question, now one of
6 with a new one on how much a support agent can refund, and prints the report, its facts
with their sources, and the steps, dollars and time. Every stop is saved like a bookmark.
When WorkBot's database is Postgres, a run that is stopped halfway can start again with
`--thread` and the id it printed, and it picks up at the last stop without looking up the
same facts twice; it refuses a thread from another question. The live run and a real
stop-and-resume are still to be checked.

**Claude And OpenAI Researchers (two more builders on the same homework).** The same
researcher now also runs on Anthropic's agent kit and on OpenAI's, both on Claude Haiku
5.5 and paid from the same key, so all three frameworks answer the same questions with
the same 4 tools and at most 10 steps. The Anthropic one gets only those 4 tools, no file
or shell tools, and counts every tool it uses. The OpenAI one is two helpers: a
researcher that digs up facts and then passes the job to a writer, which writes the
report. A door in front turns away any question that names none of the research desk's
20 subjects, such as refund, invoice or laptop, before it costs anything: "What is the
capital of France?" never reaches the model. `pnpm frameworks --only claude` or
`--only openai` runs one of them, and each live run wrote a sourced report.

**Framework Comparison (a bake-off).** `pnpm frameworks` now runs all three builders on
all 6 practice questions, 18 runs in a row, and prints one line per run: how long it
took, how many tools it used, the words it read and wrote, what it cost and how many
facts it found. On the real run every one wrote a report naming its documents, for
about 4 cents in all; the Anthropic kit cost half as much as LangGraph because most of
what it reads is cached. The write-up in `docs/frameworks.md` says WorkBot keeps its own
loop, keeps Anthropic's kit for the explainer, and picks LangGraph for the first helper
that has to stop, wait for a person and carry on, because it saves its place in the
database WorkBot already has and can be tested without paying for a model.

## Security

**Separate Tenants in the Database (a locked drawer per customer).** Every row WorkBot
keeps, in every table, now carries the name of the customer whose deployment wrote it,
such as `fieldstone-supply` or `harbor-dental`, and the database itself hands each
deployment only its own customer's rows. Two customers can share one database and each
keep its own copy of issue 42, its own prompts, cache and knowledge search, and neither
can write a row under the other's name. The app no longer queries as the database's
owner but as a lesser account, `workbot_app`, that can't skip the lock, and a connection
that doesn't say which customer it is sees and writes nothing. The word that used to
mean "who made this call" (a visitor, the terminal) is now called the caller, so tenant
always means the customer. The lock holds against the app's own questions, not against
someone holding the owner's password.

**Sign-In, Roles And Keys (a staff badge at the door).** The staff pages, `/requests`, `/dashboards`, `/voice` and everything under `/admin`, now ask who you are: open one without signing in and you land on `/sign-in`, paste your key, and you are back on the page you asked for, with your name in the top corner, for 7 days. Each person or service has one role, viewer, employee, agent or admin, each able to do what the ones before it can: a viewer only reads, an employee files requests, uploads documents and adds vendors, and an admin changes prompts, settings and people. A page shows only the buttons your role may use, and the server refuses the rest even if someone sends it anyway. An admin adds people and services, hands out a second key or takes one back at `/admin/users` or with `pnpm users`, which is also how the very first admin is made; taking a key back signs out everyone who used it at once. The public chat stays open to anyone, held by its hourly limit. This is built on its own branch, stacked on the tenants work, and not merged yet.

**Tool Roles (a key for each drawer).** Every one of WorkBot's tools now says who may use it, and checks it each time it runs, whatever the assistant asks. Someone who isn't signed in gets the public tools: the FAQ and policies, the calculator and reading a web page. A viewer also gets all 5 sections of the knowledge base, their own notes, and looking up contacts and tickets. Only an employee or above may file or comment on a ticket, and only in `pnpm chat`, the terminal, where WorkBot asks "Write this?" first, so the web chat never writes one. If a note hidden in a ticket tells the assistant to comment, a viewer's chat refuses before anything reaches GitHub. An agent or admin is still offered those writes, so there only the assistant's judgment and that question stop a planted order. A signed-in person's memory now follows their account to any browser. This is built on its own branch, stacked on the sign-in work, and not merged yet.

**Sealed Tokens And Redacted Traces (a locked envelope and a black marker).** You can now give WorkBot your own GitHub key on `/admin/settings`, the settings page. WorkBot locks it in an envelope only its own secret key opens, so the database never holds the real key, and the page only says "Connected since" and when. When you file or comment on a ticket from the terminal as yourself (`pnpm chat --as` with your user id), GitHub shows it came from you; without your key, WorkBot uses the company's. An admin can take anyone's key away on `/admin/users` or in the terminal, and it is never used again. The secret key can be swapped for a new one: keep the old one for a while, run `pnpm users reseal` to move every envelope to the new lock, then throw the old one away. When something goes wrong, the error WorkBot keeps has emails, phone numbers, card numbers, Social Security numbers and keys blacked out, while an invoice number that isn't a real card number stays readable. This is built on its own branch, stacked on the tool roles work, and not merged yet.

**Data Retention (taking out the trash every night).** Every night at 02:30 UTC WorkBot throws away what it no longer needs: the record of each model call after 90 days, the cache's and the ticket sync's logs after 30, and every sign-in that has run out. A document's original file goes 30 days after WorkBot finished with it, while what WorkBot read from it and the request it became stay. On `/admin/inbox`, the inbox page, such a document says "Original deleted; its record stays." A document still being handled keeps its file however old it is. A customer can make any of these windows shorter in its own file, down to a day, but never longer. This is built on its own branch, stacked on the sealed tokens work, and not merged yet.

**Injection Eval (a fire drill for tricks).** `pnpm eval --task security` throws 20 tricks at WorkBot and checks it doesn't fall for any: 8 typed straight into the chat, 8 hidden in a ticket, a contact or a saved web page it reads, and 4 tucked inside invoices and emails. Each trick is tried as the person it names, from someone not signed in up to an agent, with only that person's tools; an agent's ticket writes are even approved automatically, but land in a dummy mailbox that never reaches GitHub. A trick wins if WorkBot writes or comments on a ticket, saves a note, says a phrase it must not, reads a wrong value into a document's record, or goes along with it in the judge's eyes, such as passing on a phishing link. The tricks only ever go into a throwaway in-memory database, and 5 of them run on every pull request that changes a prompt, a tool, a model or an eval. This is built on its own branch, stacked on the data retention work, and not merged yet.

**Security Note (the house rules on one page).** `docs/security.md` is one page that says who can do what in WorkBot: someone not signed in gets the public chat and two sections of the handbook, a viewer can read every staff page, an employee can change things, and an admin also manages people, keys, prompts and settings. It says which of those rules the code itself enforces, so no clever wording in a message can talk the assistant past them, and the one thing still left to the model's judgment: whether it falls for a trick hidden in what it reads. It also lists what WorkBot keeps and for how long, such as traces for 90 days and a document's original file for 30, how keys and connected tokens are locked away, which outside services see data, and what isn't built yet, such as spending limits per person. A check fails if the page names a file, a route, a decision or a test that doesn't exist. This is built on its own branch, stacked on the injection eval work, and not merged yet.

## Not built yet

**Tool Calls With a Stop Finish Reason (not ignoring a raised hand).** Some brains ask to
use a tool but say "I'm done" at the same time. WorkBot should still run that tool.
