# Retrieval comparison

`pnpm compare:retrieval`, run on 2026-12-14: 10 questions over the knowledge base, each answered from the 5 best chunks in one call and by the investigation agent exploring with find, ls, cat and grep, both on `claude-haiku-5-5`. An answer is correct when it states the figure or rule the document gives and cites the document that holds it; the tokens it spends are its price.

| #   | Question                                                                                                                               | Kind        | Top-5 (tokens) | Agent (tokens)  |
| --- | -------------------------------------------------------------------------------------------------------------------------------------- | ----------- | -------------- | --------------- |
| 1   | How much can a support agent refund a customer without anyone's approval?                                                              | one section | correct, 756   | correct, 16,084 |
| 2   | How many days of paid vacation do I get a year?                                                                                        | one section | correct, 825   | correct, 8,694  |
| 3   | What is the hotel limit per night in a high-cost city?                                                                                 | one section | correct, 1,167 | correct, 13,622 |
| 4   | How big is the referral bonus for referring a candidate?                                                                               | one section | correct, 850   | correct, 12,492 |
| 5   | At what time does the courier pick up parcels from the office?                                                                         | one section | correct, 798   | correct, 8,570  |
| 6   | My team wants a $40 a month tool. Can I just buy it and claim it back?                                                                 | spans       | correct, 1,278 | correct, 17,676 |
| 7   | A customer is owed $350. Can I issue two refunds of $175 so I don't need anyone's approval?                                            | spans       | wrong, 1,288   | correct, 11,676 |
| 8   | I want to go to a conference: what does my learning budget give me a year, and how much can the hotel cost per night in a normal city? | spans       | correct, 1,070 | correct, 18,631 |
| 9   | If I put 8% of my salary into my pension, how much does the company add, and when does a change to my contribution start?              | spans       | correct, 805   | correct, 15,295 |
| 10  | My work laptop was stolen. How fast do I have to report it, and which passwords do I change?                                           | spans       | correct, 1,144 | correct, 13,853 |

## Totals

| Approach                 | Correct | Tokens  |
| ------------------------ | ------- | ------- |
| Top-5 chunks, one call   | 9/10    | 9,981   |
| Investigation agent      | 10/10   | 136,593 |
| Hybrid (judged, not run) | 9/10    | 9,981   |

The agent spent 13.7 times the tokens of top-5.

## Questions one approach got wrong

Only the agent got these right; top-5:

- A customer is owed $350. Can I issue two refunds of $175 so I don't need anyone's approval? (spans): WRONG (doesn't state the rule against splitting a refund)

Only top-5 got these right; the agent:

- none

Both got these wrong; top-5:

- none

## The expected trade

- Confirmed: the agent spends 10 to 20 times the tokens (it spent 13.7 times).
- Confirmed: the agent gets right more of the questions that span documents or need a figure the 5 chunks missed (agent 5/5, top-5 4/5).
- Confirmed: top-5 is enough when the answer sits in one section the question names (top-5 5/5).
- Not confirmed: a hybrid, top-5 first and the agent when the answer cites no section, scores as well as the agent for fewer tokens (it escalated 0 of 10, 9/10 correct, 9,981 tokens).

## Notes on this run

- **Search by words.** There was no `VOYAGE_API_KEY`, so `find` matched words, not
  meaning, for both approaches. The run used a throwaway in-memory database
  (`DATABASE_URL=memory://`), since the local Postgres has no pgvector.
- **Graded again, without a new call.** The first grading counted top-5's split-refund
  answer as correct, because it named the $200 limit and Finance. But it said "the
  excerpts don't say whether splitting a refund is allowed", so it never stated the rule.
  The grader now needs the rule itself ("do not split", "splitting is prohibited"). The
  same 20 answers were graded again from the run's output.
- **Why the hybrid missed it.** Top-5's wrong answer still cited two sections, and said
  what the excerpts left out. So "escalate when the answer cites no section" would not
  have sent it to the agent. A better trigger for this corpus is an answer that says the
  excerpts are missing something ("I can't confirm", "the excerpts don't say").
- **What the agent's tokens bought.** On the other 9 questions, the agent's extra
  tokens bought more context (carry-over days, process steps, a police report), not a
  different verdict.
