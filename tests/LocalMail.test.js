import { expect, test } from "bun:test";
import { createLocalMailInbox } from "../scripts/localMail.js";
import { emailInvoice } from "../services/InvoiceDelivery.js";

test("local mail inbox accepts authenticated invoice payloads and allows only authenticated retrieval", async () => {
    const token = "local-inbox-test-token";
    const inbox = createLocalMailInbox(token);
    const base = "http://127.0.0.1:3025";
    const headers = { Authorization: "Bearer " + token, "Content-Type": "application/json" };
    const invoice = { to: "test@example.test", subject: "Invoice INV-01", text: "Total PKR 100.00" };

    expect((await inbox(new Request(base + "/messages"))).status).toBe(401);
    expect((await inbox(new Request(base + "/send", {
        method: "POST", body: JSON.stringify(invoice)
    }))).status).toBe(401);
    expect((await inbox(new Request(base + "/send", {
        method: "POST", headers, body: "{"
    }))).status).toBe(400);
    expect((await inbox(new Request(base + "/send", {
        method: "POST", headers, body: JSON.stringify(invoice)
    }))).status).toBe(204);

    const captured = await inbox(new Request(base + "/messages", { headers }));
    expect(captured.headers.get("Cache-Control")).toBe("no-store");
    const { messages } = await captured.json();
    expect(messages).toHaveLength(1);
    expect(messages[0]).toMatchObject(invoice);
});

test("invoice delivery uses the loopback inbox and handles provider rejection", async () => {
    const token = "local-inbox-test-token";
    const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: createLocalMailInbox(token) });
    const previousUrl = process.env.INVOICE_MAIL_URL;
    const previousToken = process.env.INVOICE_MAIL_TOKEN;
    const invoice = {
        invoiceNumber: "INV-001",
        currency: "PKR",
        issuedAt: new Date("2026-12-03T10:00:00Z"),
        lines: [{ description: "Room night", quantity: 1, unitPriceMinor: 150000 }],
        taxes: [],
        subtotalMinor: 150000,
        totalMinor: 150000
    };

    try {
        process.env.INVOICE_MAIL_URL = new URL("/send", server.url).href;
        process.env.INVOICE_MAIL_TOKEN = "incorrect-inbox-test-token";
        await expect(emailInvoice(invoice, "guest@example.test")).rejects.toMatchObject({ status: 502 });
        process.env.INVOICE_MAIL_TOKEN = token;
        await emailInvoice(invoice, "guest@example.test");
        const response = await fetch(new URL("/messages", server.url), {
            headers: { Authorization: "Bearer " + token }
        });
        const { messages } = await response.json();
        expect(messages).toHaveLength(1);
        expect(messages[0]).toMatchObject({ to: "guest@example.test", subject: "Invoice INV-001" });
        expect(messages[0].text).toContain("1,500.00");
    } finally {
        if (previousUrl === undefined) delete process.env.INVOICE_MAIL_URL;
        else process.env.INVOICE_MAIL_URL = previousUrl;
        if (previousToken === undefined) delete process.env.INVOICE_MAIL_TOKEN;
        else process.env.INVOICE_MAIL_TOKEN = previousToken;
        server.stop(true);
    }
});
