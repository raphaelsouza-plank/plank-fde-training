# Documents: which path each format takes

Each format reaches the model the cheapest way that reads it fully: a PDF with a text
layer and a Word document go as their text, a scan or an image goes as the file, and a
spreadsheet becomes a SQL table that the small model queries. D27 in
`brain/architecture/decisions.md` records the decision. D25 covers how files are told
apart by their bytes, and D26 covers the PDF router. The table below measures each path
on the same documents, so the choice rests on numbers.

## The paths

| Format                                                       | Path                                                                                               | Why                                                                                                                                                                                                                                                                                            |
| ------------------------------------------------------------ | -------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| PDF with a text layer (50 letters and digits a page or more) | Its text, page by page (`route`, D26)                                                              | It reads the same as the file: every field matched on all 10 invoices, and the text and the file never disagreed. The file sent about 1,600 more input tokens a page, so the text is cheaper, by 13% here, and the gap widens with more pages and a dearer model.                              |
| Scan, or a PDF with too little text                          | The file itself                                                                                    | There is no text to send. The model read every field of the 10 scans, at about the cost of the file path.                                                                                                                                                                                      |
| Image (PNG, JPEG, WebP)                                      | The file itself                                                                                    | The same as a scan.                                                                                                                                                                                                                                                                            |
| Word (.docx)                                                 | Its text, tracked changes marked as `[+inserted+]` and `[-deleted-]` (D25)                         | The model reads the contract as it stands with its changes accepted, and still lists every change. All 10 contracts were right on every field, and each has a tracked edit on one of its 5 checked fields (a date, the notice or the governing law), read as it stands with the edit accepted. |
| Spreadsheet (.xlsx)                                          | A SQL table in a sandbox, queried by the small model (`ask`, WB-143's Questions Answered with SQL) | A model can't read 50,000 rows, and shouldn't count them. Code does the arithmetic, and the answer shows the query that produced the figure. The small model answered 5 of 5, as the large one did, at a fourteenth of the cost.                                                               |

## The measurement

`pnpm formats` (`cli/formats.ts`, `src/lib/formats.ts`) on 2026-12-31, on main after
Questions Answered with SQL. A field scores as the extraction eval scores it (`same`).
An answer scores right when it names what the code found and states its figure to the
precision it is written in: "$2.2 million" states 2,199,846, but "2,785 orders" doesn't
state 2,784.

| Set       | Path               | Model             | Right    | Input tokens | Output tokens | Dollars | Dollars each      |
| --------- | ------------------ | ----------------- | -------- | ------------ | ------------- | ------- | ----------------- |
| Invoices  | pdf as text        | claude-haiku-5-5  | 50 of 50 | 23,459       | 7,872         | 0.0063  | 0.0006 a document |
| Invoices  | pdf as file        | claude-haiku-5-5  | 50 of 50 | 39,389       | 6,417         | 0.0071  | 0.0007 a document |
| Invoices  | scan as file       | claude-haiku-5-5  | 50 of 50 | 36,470       | 6,335         | 0.0068  | 0.0007 a document |
| Contracts | word as text       | claude-haiku-5-5  | 50 of 50 | 25,641       | 10,383        | 0.0078  | 0.0008 a document |
| Export    | spreadsheet to SQL | claude-haiku-5-5  | 5 of 5   | 16,750       | 1,608         | 0.0015  | 0.0003 a question |
| Export    | spreadsheet to SQL | claude-sonnet-5-5 | 5 of 5   | 12,175       | 1,167         | 0.0218  | 0.0044 a question |

Where the text and the file disagree: nowhere. They gave the same value for every field
of every invoice.

What it shows:

- **The file path sends 1.7 times the input of the text path, yet costs only 13% more.**
  That is about 1,600 more input tokens for each one-page invoice. The record the model
  writes back, 600 to 800 output tokens at five times the input price, is most of the
  bill on the small model. The gap grows with pages, since each page adds input but the
  record stays the same size, and with a dearer model.
- **On the export, the small model is enough.** Both models answered every question
  right, at 0.0003 dollars a question on the small one against 0.0044 on the large one,
  14 times as much. Each model ran one or two queries a question, the second usually a
  check of the data: the status values, a duplicate count, or the dates.
- **The export is seeded to catch the end of each month.** Its orders fall on every day
  of 2026, the 29th to the 31st included. An earlier generator in the reference run put
  every order between the 1st and the 28th, and a model's check of the data caught it.
  One question asks how many orders fell on the 31st.

Run it again with `pnpm formats` (about 0.05 dollars; see `docs/commands.md`).
`pnpm formats --save <dir>` writes the 31 files it builds: each invoice as a PDF and as a
scan, each contract as a Word file, and the export. You can upload them by hand.

## What it proves, and what it doesn't

The invoices come from the extraction eval. The 10 contracts are short and were written
for this test, and the export is synthetic. So the table shows that each path works and
what it costs. It doesn't show production quality. Put real documents from the customer
in the sets before anyone calls the extraction production quality.

## Not built

- **Splitting a document by page or region.** The router averages a document's pages, so
  a typed cover on scanned pages sends the whole file as text and loses the scans (D26).
- **OCR as its own step.** A scan goes to the model as the file. A scan with an OCR text
  layer goes as that text, as good as the OCR was.
- **Older formats and CSV.** A `.doc`, a `.xls` and a CSV file are refused by their bytes
  (D25).
- **More than one worksheet.** A workbook is read from its first worksheet only.
- **Idempotency by content hash.** Idempotent means a second run of the same file changes
  nothing. Today a document uploaded twice is read twice, and billed twice. Keying the
  record by the file's hash and the prompt's version would let a second upload reuse the
  first reading, and a reprocess after a prompt change touch only what changed.
