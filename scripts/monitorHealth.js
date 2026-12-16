const origin = new URL(process.argv[2] ?? "http://127.0.0.1:3000");
if (origin.protocol !== "http:" || !["127.0.0.1", "localhost", "[::1]"].includes(origin.hostname)) {
    throw new Error("Pass a loopback HTTP origin.");
}
const interval = Number(process.argv[3] ?? 30);
if (!Number.isInteger(interval) || interval < 5 || interval > 3600) throw new Error("Use a poll interval from 5 to 3600 seconds.");

let latest;
while (true) {
    let ready;
    try {
        const response = await fetch(new URL("/api/health", origin), { signal: AbortSignal.timeout(3000), redirect: "error" });
        ready = response.ok && (await response.json()).message?.status === "ready";
    } catch {
        ready = false;
    }
    if (ready !== latest) {
        console.log(new Date().toISOString() + " API " + (ready ? "ready" : "unavailable"));
        latest = ready;
    }
    await Bun.sleep(interval * 1000);
}
