import { fail } from "./Api.js";

function invoiceAmounts(invoice) {
    const money = new Intl.NumberFormat("en", { style: "currency", currency: invoice.currency });
    const factor = 10 ** money.resolvedOptions().maximumFractionDigits;
    const format = amount => money.format(amount / factor);
    return {
        lines: invoice.lines.map(line => [line.description, String(line.quantity),
            format(line.unitPriceMinor), format(line.quantity * line.unitPriceMinor)]),
        taxes: invoice.taxes.map(tax => [tax.name + " (" + tax.ratePercent + "%)", "", "", format(tax.amountMinor)]),
        subtotal: format(invoice.subtotalMinor),
        total: format(invoice.totalMinor)
    };
}

function escapeHtml(value) {
    return String(value).replace(/[&<>"']/g, character =>
        ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[character]);
}

export function printableInvoice(invoice) {
    const { lines, taxes, subtotal, total } = invoiceAmounts(invoice);
    const rows = [...lines, ["Subtotal", "", "", subtotal], ...taxes, ["Total", "", "", total]];
    return `<!doctype html>
<html lang="en">
<head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <title>Invoice ${escapeHtml(invoice.invoiceNumber)}</title>
    <style>
        body { font: 16px system-ui, sans-serif; max-width: 48rem; margin: 2rem auto; padding: 0 1rem; }
        table { border-collapse: collapse; width: 100%; }
        th, td { padding: .5rem; border-bottom: 1px solid #aaa; text-align: left; }
        td:last-child, th:last-child { text-align: right; }
        tr:last-child { font-weight: bold; }
    </style>
</head>
<body>
    <h1>Invoice ${escapeHtml(invoice.invoiceNumber)}</h1>
    <p>Issued ${invoice.issuedAt.toISOString().slice(0, 10)}</p>
    <table>
        <thead><tr><th>Description</th><th>Quantity</th><th>Unit price</th><th>Amount</th></tr></thead>
        <tbody>${rows.map(row => "<tr>" + row.map(cell => "<td>" + escapeHtml(cell) + "</td>").join("") + "</tr>").join("")}</tbody>
    </table>
</body>
</html>`;
}

export async function emailInvoice(invoice, recipient) {
    const { INVOICE_MAIL_URL, INVOICE_MAIL_TOKEN } = process.env;
    if (!INVOICE_MAIL_URL) fail(503, "Invoice email is unavailable.");
    if (!recipient) fail(400, "This guest does not have an email address.");
    const { lines, taxes, subtotal, total } = invoiceAmounts(invoice);
    const subject = "Invoice " + invoice.invoiceNumber;
    const text = [
        subject, "Issued " + invoice.issuedAt.toISOString().slice(0, 10), "",
        ...lines.map(([description, quantity, price, amount]) => description + " (" + quantity + " × " + price + ") " + amount),
        "Subtotal " + subtotal,
        ...taxes.map(([name, , , amount]) => name + " " + amount),
        "Total " + total
    ].join("\n");
    let result;
    try {
        result = await fetch(INVOICE_MAIL_URL, {
            method: "POST", redirect: "error", signal: AbortSignal.timeout(5000),
            headers: {
                "Content-Type": "application/json",
                ...(INVOICE_MAIL_TOKEN && { Authorization: "Bearer " + INVOICE_MAIL_TOKEN })
            },
            body: JSON.stringify({ to: recipient, subject, text })
        });
        await result.body?.cancel();
    } catch {
        fail(502, "The invoice mail service did not respond.");
    }
    if (!result.ok) fail(502, "The invoice mail service rejected the message.");
}
