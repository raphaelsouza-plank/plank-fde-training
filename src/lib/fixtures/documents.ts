import { chromium, type Browser } from "playwright-core";

/**
 * Documents for the extraction live test, drawn by Chrome (or Playwright's Chromium): an
 * invoice printed to PDF, and a filled-in visitor form as a PNG screenshot. Each holds
 * the values the test expects, in `INVOICE` and `VISITOR`.
 */

export const INVOICE = {
  vendor: "Northwind Office Supply",
  vendorEmail: null,
  vendorPhone: null,
  number: "INV-2026-0412",
  issued: "October 1, 2026",
  dueDate: "2026-10-31",
  due: "October 31, 2026",
  total: 1080,
};

export const VISITOR = {
  name: "Maria Gonzalez",
  company: "Bluefin Logistics",
  host: "Sam Lee",
  date: "2026-12-14",
};

const INVOICE_PAGE = `<!doctype html><html><body style="font:14px Helvetica,Arial,sans-serif;margin:48px;color:#111">
<h1 style="margin:0">${INVOICE.vendor}</h1>
<p>200 Harbor Way, Seattle, WA 98101</p>
<h2>Invoice ${INVOICE.number}</h2>
<p>Issued: ${INVOICE.issued}<br>Due: ${INVOICE.due}<br>Bill to: Acme, 12 Elm St, Springfield</p>
<table style="border-collapse:collapse;width:100%" border="1" cellpadding="6">
<tr><th align="left">Item</th><th>Qty</th><th>Unit price</th><th>Amount</th></tr>
<tr><td>Ergonomic chair</td><td align="right">4</td><td align="right">$200.00</td><td align="right">$800.00</td></tr>
<tr><td>Standing desk</td><td align="right">1</td><td align="right">$200.00</td><td align="right">$200.00</td></tr>
</table>
<p style="text-align:right">Subtotal: $1,000.00<br>Tax (8%): $80.00<br><b>Total due: $1,080.00</b></p>
<p>Terms: Net 30. A 1.5% monthly late fee applies after the due date.</p>
</body></html>`;

const FORM_PAGE = `<!doctype html><html><body style="font:20px Helvetica,Arial,sans-serif;margin:40px;background:#fff;color:#111">
<h1>Visitor Sign-In Form</h1>
<table cellpadding="10" style="border-collapse:collapse" border="1">
<tr><td>Visitor name</td><td style="font-family:'Comic Sans MS',cursive">${VISITOR.name}</td></tr>
<tr><td>Company</td><td style="font-family:'Comic Sans MS',cursive">${VISITOR.company}</td></tr>
<tr><td>Visiting (host)</td><td style="font-family:'Comic Sans MS',cursive">${VISITOR.host}</td></tr>
<tr><td>Date</td><td style="font-family:'Comic Sans MS',cursive">12/14/2026</td></tr>
<tr><td>Badge number</td><td></td></tr>
</table>
<p>Please return your badge at the front desk when you leave.</p>
</body></html>`;

async function withBrowser<T>(run: (browser: Browser) => Promise<T>) {
  let browser: Browser;
  try {
    browser = await chromium.launch({ channel: "chrome" });
  } catch {
    browser = await chromium.launch();
  }
  try {
    return await run(browser);
  } finally {
    await browser.close();
  }
}

/** The invoice, printed to an A4 PDF. */
export async function invoicePdf(): Promise<Uint8Array> {
  return withBrowser(async (browser) => {
    const page = await browser.newPage();
    await page.setContent(INVOICE_PAGE);
    return new Uint8Array(await page.pdf({ format: "A4" }));
  });
}

/** The filled-in visitor form, as an 800×600 PNG screenshot. */
export async function visitorFormPng(): Promise<Uint8Array> {
  return withBrowser(async (browser) => {
    const page = await browser.newPage({
      viewport: { width: 800, height: 600 },
    });
    await page.setContent(FORM_PAGE);
    return new Uint8Array(await page.screenshot({ type: "png" }));
  });
}
