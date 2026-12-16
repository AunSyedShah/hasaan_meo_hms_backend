import mongoose from "mongoose";

export async function healthCheck(_req, res) {
    try {
        if (mongoose.connection.readyState === 1) {
            const state = await mongoose.connection.db.admin().command({ hello: 1 }, { timeoutMS: 1000 });
            if (state.isWritablePrimary || state.msg === "isdbgrid") {
                return res.status(200).json({ message: { status: "ready" } });
            }
        }
    } catch {
        // Readiness probes return a stable response without database details.
    }
    return res.status(503).json({ message: { status: "database unavailable" } });
}
