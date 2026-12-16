import { performance } from "node:perf_hooks";

export async function measureRequests({ origin, routes, count = 240, concurrency = 120 }) {
    const base = new URL(origin);
    if (base.protocol !== "http:" || !["127.0.0.1", "localhost", "[::1]"].includes(base.hostname)) {
        throw new Error("The load check only accepts a loopback HTTP origin.");
    }
    if (!Number.isSafeInteger(count) || count < 1 || count > 10000 ||
        !Number.isSafeInteger(concurrency) || concurrency < 1 || concurrency > 500 ||
        !routes.length || routes.some(route => !route.path.startsWith("/api/"))) {
        throw new Error("Use API paths, 1–10,000 requests, and 1–500 concurrent requests.");
    }
    let next = 0;
    const results = [];
    const started = performance.now();

    async function worker() {
        while (next < count) {
            const index = next++;
            const route = routes[index % routes.length];
            const start = performance.now();
            let status = 0;
            try {
                const response = await fetch(new URL(route.path, base), {
                    ...route.options, redirect: "error", signal: AbortSignal.timeout(10000)
                });
                await response.arrayBuffer();
                status = response.status;
            } catch {
                // Network failures remain visible in the failed-request count.
            }
            results.push({ elapsed: performance.now() - start, status, ok: (route.statuses ?? [200]).includes(status) });
        }
    }

    await Promise.all(Array.from({ length: Math.min(concurrency, count) }, () => worker()));
    const durations = results.map(result => result.elapsed).sort((a, b) => a - b);
    return {
        requests: count,
        concurrency: Math.min(concurrency, count),
        failures: results.filter(result => !result.ok).length,
        elapsedMs: Math.round(performance.now() - started),
        p50Ms: Math.round(durations[Math.ceil(count * 0.5) - 1]),
        p95Ms: Math.round(durations[Math.ceil(count * 0.95) - 1]),
        maxMs: Math.round(durations.at(-1))
    };
}
