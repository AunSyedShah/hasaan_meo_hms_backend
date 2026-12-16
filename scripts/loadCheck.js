import { measureRequests } from "../services/LoadCheck.js";

const [origin, path = "/api/health", count = "240", concurrency = "120"] = process.argv.slice(2);
try {
    if (!origin) throw new Error("Pass the local API origin and optionally an API GET path, request count, and concurrency.");
    const token = process.env.HMS_LOAD_TOKEN;
    const report = await measureRequests({
        origin, routes: [{ path, options: { headers: token ? { Authorization: "Bearer " + token } : undefined } }],
        count: Number(count), concurrency: Number(concurrency)
    });
    console.log(JSON.stringify(report));
    if (report.failures || report.p95Ms > 2000) process.exitCode = 1;
} catch (error) {
    console.error(error.message);
    process.exitCode = 1;
}
