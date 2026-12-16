import { randomUUID } from "node:crypto";
import { Router } from "express";
import mongoose from "mongoose";
import { ChatBooking, ChatThread, GuestProfile } from "../models/index.js";
import { fail, fields, findRecord, objectId, page, send } from "../services/Api.js";
import { chatRetentionMs, confirmChatBooking, saveChatBooking } from "../services/ChatBookings.js";
import { guestAgent, guestChatModel } from "../services/GuestAgent.js";
import { lockGuestActivity } from "../services/Workflow.js";

const chatRouter = Router();
const recentTurns = new Map();

chatRouter.use(async (req, res, next) => {
    res.set("Cache-Control", "no-store");
    const guest = req.auth.user.roles.length ? null :
        await GuestProfile.exists({ user: req.auth.user._id, anonymizedAt: null });
    if (!guest) fail(403, "A guest account is required for chat.");
    req.chatGuest = guest._id;
    next();
});

function ownedThread(req) {
    return { _id: objectId(req.params.id, "Conversation"), guest: req.chatGuest, expiresAt: { $gt: new Date() } };
}

function chargeTurn(guest) {
    const key = String(guest);
    if (!recentTurns.has(key)) {
        recentTurns.set(key, 0);
        setTimeout(() => recentTurns.delete(key), 60000).unref();
    }
    const used = recentTurns.get(key);
    if (used >= 8) fail(429, "Too many chat messages. Try again in a minute.");
    recentTurns.set(key, used + 1);
}

chatRouter.get("/threads", async (req, res) => {
    const threads = await ChatThread.find({ guest: req.chatGuest, expiresAt: { $gt: new Date() } },
        "title updatedAt expiresAt", page(req)).sort({ updatedAt: -1, _id: -1 });
    return send(res, threads);
});

chatRouter.post("/threads", async (req, res) => {
    const thread = await mongoose.connection.transaction(async session => {
        await lockGuestActivity(req.auth.user._id, req.chatGuest, session);
        const count = await ChatThread.countDocuments({ guest: req.chatGuest, expiresAt: { $gt: new Date() } }).session(session);
        if (count >= 50) fail(409, "Delete a conversation before starting another.");
        const [created] = await ChatThread.create([{
            guest: req.chatGuest, expiresAt: new Date(Date.now() + chatRetentionMs)
        }], { session });
        return created;
    });
    return send(res, thread, 201);
});

chatRouter.get("/threads/:id", async (req, res) => {
    return send(res, await findRecord(ChatThread, ownedThread(req)));
});

chatRouter.delete("/threads/:id", async (req, res) => {
    const filter = ownedThread(req);
    await mongoose.connection.transaction(async session => {
        const thread = await ChatThread.findOneAndDelete(filter, { session });
        if (!thread) fail(404, "Conversation not found.");
        await ChatBooking.deleteMany({ thread: thread._id, guest: req.chatGuest }, { session });
    });
    return send(res, { _id: filter._id });
});

function event(res, name, payload) {
    if (!res.writableEnded && !res.destroyed) {
        return res.write("event: " + name + "\ndata: " + JSON.stringify(payload) + "\n\n");
    }
    return false;
}

async function storeTurn({ req, thread, turn, content, answer, pending }) {
    return mongoose.connection.transaction(async session => {
        await lockGuestActivity(req.auth.user._id, req.chatGuest, session);
        const now = new Date();
        const proposal = pending ?
            await saveChatBooking({ guest: req.chatGuest, thread: thread._id, proposal: pending, session, now }) : undefined;
        const assistant = { role: "assistant", content: answer, createdAt: now, ...(proposal && { proposal }) };
        const updated = await ChatThread.updateOne({ _id: thread._id, guest: req.chatGuest, activeTurn: turn }, {
            $set: { title: thread.messages.length ? thread.title : content.slice(0, 80), expiresAt: new Date(+now + chatRetentionMs) },
            $unset: { activeTurn: "", lockedUntil: "" },
            $push: { messages: { $each: [{ role: "user", content, createdAt: now }, assistant], $slice: -30 } }
        }, { session, runValidators: true });
        if (!updated.matchedCount) fail(409, "This conversation is no longer available.");
        return assistant;
    });
}

chatRouter.post("/threads/:id/messages", async (req, res) => {
    const { content } = fields(req.body, ["content"]);
    if (typeof content !== "string" || !content.trim() || content.length > 2000) {
        fail(400, "Enter a chat message from 1 to 2000 characters.");
    }
    const message = content.trim();
    const filter = ownedThread(req);
    await findRecord(ChatThread, filter);
    const model = guestChatModel(req.app.locals.chatModel);
    chargeTurn(req.chatGuest);
    const turn = randomUUID();
    const now = new Date();
    const thread = await ChatThread.findOneAndUpdate(
        { ...filter, $or: [{ lockedUntil: null }, { lockedUntil: { $lte: now } }] },
        { $set: { activeTurn: turn, lockedUntil: new Date(+now + 45000) } },
        { returnDocument: "after", timestamps: false }
    );
    if (!thread) fail(409, "This conversation is already responding.");

    const controller = new AbortController();
    const stop = () => controller.abort();
    const timeout = setTimeout(stop, 25000);
    res.on("close", stop);
    try {
        res.set({
            "Content-Type": "text/event-stream",
            "Cache-Control": "no-store, no-transform",
            "X-Accel-Buffering": "no"
        }).flushHeaders();
        event(res, "start", { threadId: thread._id });
        let pending;
        const agent = guestAgent({
            model, guest: req.chatGuest,
            onProposal(proposal) {
                if (pending) return false;
                pending = proposal;
                return true;
            }
        });
        const messages = thread.messages.slice(-12).map(item => ({ role: item.role, content: item.content }));
        const result = await agent.stream({ messages: [...messages, { role: "user", content: message }], abortSignal: controller.signal });
        let answer = "";
        for await (const part of result.fullStream) {
            if (part.type === "error" || part.type === "abort") throw new Error("Chat stream failed.");
            if (part.type !== "text-delta") continue;
            answer += part.text;
            if (answer.length > 12000) throw new Error("Chat response is too long.");
            // End a stream that cannot keep up with the response.
            if (!event(res, "text", { delta: part.text })) throw new Error("Chat client disconnected.");
        }
        if (controller.signal.aborted || !answer.trim()) throw new Error("Chat did not finish.");
        const assistant = await storeTurn({ req, thread, turn, content: message, answer, pending });
        if (assistant.proposal) event(res, "booking_proposal", assistant.proposal);
        event(res, "done", { threadId: thread._id, message: assistant });
    } catch {
        event(res, "error", { message: "The guest assistant could not complete this reply. Please try again." });
    } finally {
        clearTimeout(timeout);
        res.off("close", stop);
        stop();
        try {
            await ChatThread.updateOne({ _id: thread._id, activeTurn: turn },
                { $unset: { activeTurn: "", lockedUntil: "" } }, { timestamps: false });
        } finally {
            res.end();
        }
    }
});

chatRouter.post("/threads/:id/actions/:actionId/confirm", async (req, res) => {
    if (req.body?.confirm !== true) fail(400, "Set confirm to true to book this stay.");
    const thread = await findRecord(ChatThread, ownedThread(req));
    const actionId = objectId(req.params.actionId, "Booking preview");
    const result = await confirmChatBooking({ auth: req.auth, guest: req.chatGuest, thread: thread._id, actionId });
    return send(res, result);
});

export default chatRouter;
