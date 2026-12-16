import { randomUUID } from "node:crypto";

export function createLocalMailInbox(token) {
    if (typeof token !== "string" || token.length < 16) {
        throw new Error("Set INVOICE_MAIL_TOKEN to at least 16 characters for the local mail inbox.");
    }
    const messages = [];
    const headers = { "Cache-Control": "no-store" };

    return async function handleMail(request) {
        if (request.headers.get("Authorization") !== "Bearer " + token) {
            return new Response(null, { status: 401, headers });
        }
        const { pathname } = new URL(request.url);
        if (request.method === "GET" && pathname === "/messages") {
            return Response.json({ messages }, { headers });
        }
        if (request.method !== "POST" || pathname !== "/send") {
            return new Response(null, { status: 404, headers });
        }

        let input;
        try {
            input = await request.json();
        } catch {
            return Response.json({ message: "Invalid JSON." }, { status: 400, headers });
        }
        const { to, subject, text } = input ?? {};
        if (![to, subject, text].every(value => typeof value === "string" && value.trim())) {
            return Response.json({ message: "A recipient, subject, and message are required." }, { status: 400, headers });
        }
        messages.unshift({ id: randomUUID(), receivedAt: new Date().toISOString(), to, subject, text });
        if (messages.length > 50) messages.pop();
        return new Response(null, { status: 204, headers });
    };
}

if (import.meta.main) {
    const server = Bun.serve({
        hostname: "127.0.0.1",
        port: Number(process.env.INVOICE_MAIL_PORT ?? 3025),
        maxRequestBodySize: 65536,
        fetch: createLocalMailInbox(process.env.INVOICE_MAIL_TOKEN)
    });
    console.log("Local invoice inbox running at " + server.url.origin + "/messages");
}
