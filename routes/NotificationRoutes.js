import { Router } from "express";
import { Hotel, Notification } from "../models/index.js";
import { can, readSession, roomDirectoryPermissions } from "../services/Access.js";
import { fail, findRecord, list, objectId, send } from "../services/Api.js";
import { notificationEvents, roomStatusEvents } from "../services/Workflow.js";

let notificationRouter = Router();

notificationRouter.get("/", async (req, res) => {
    const filter = { recipient: req.auth.user._id };
    if (req.query.unread === "true") filter.readAt = null;
    return send(res, await list(Notification, filter, req));
});

function requireRoomStreamAccess(auth, hotel) {
    if (!roomDirectoryPermissions.some(key => can(auth, key, hotel))) fail(403, "Permission denied.");
}

notificationRouter.get("/stream", async (req, res) => {
    const recipient = String(req.auth.user._id);
    const hotel = req.query.hotel === undefined ? undefined : objectId(req.query.hotel, "Hotel").toLowerCase();
    if (hotel) {
        requireRoomStreamAccess(req.auth, hotel);
        await findRecord(Hotel, { _id: hotel });
    }
    res.set({ "Content-Type": "text/event-stream", "Cache-Control": "no-cache, no-transform", "X-Accel-Buffering": "no" });
    let queue = Promise.resolve();
    let pending = 0;

    function write(event, data, id) {
        const message = event ?
            (id ? "id: " + id + "\n" : "") + "event: " + event + "\ndata: " + JSON.stringify(data) + "\n\n" :
            ": keepalive\n\n";
        if (!res.write(message)) res.end();
    }

    async function stream(event, data, id) {
        if (res.writableEnded || res.destroyed) return;
        try {
            const auth = await readSession(req.auth.token, req.app.locals.jwtSecret);
            if (hotel) requireRoomStreamAccess(auth, hotel);
            if (res.writableEnded || res.destroyed) return;
            write(event, data, id);
        } catch {
            res.end();
        }
    }

    function enqueue(event, data, id) {
        // Preserve delivery order while database-backed authorization is checked.
        if (pending >= 50) {
            res.end();
            return;
        }
        pending++;
        queue = queue.then(() => stream(event, data, id)).finally(() => pending--);
    }

    const sendNotification = notification => enqueue("notification", notification, notification._id);
    const sendRoomStatus = change => enqueue("room.status", change);
    notificationEvents.on(recipient, sendNotification);
    if (hotel) roomStatusEvents.on(hotel, sendRoomStatus);
    const heartbeat = setInterval(enqueue, 15000);
    const expiry = setTimeout(() => res.end(), Math.max(0, +req.auth.expiresAt - Date.now()));
    res.on("close", () => {
        notificationEvents.off(recipient, sendNotification);
        if (hotel) roomStatusEvents.off(hotel, sendRoomStatus);
        clearInterval(heartbeat);
        clearTimeout(expiry);
    });
    res.flushHeaders();
    if (hotel) write("rooms.sync", { hotel });
    else res.write(": connected\n\n");
});

notificationRouter.patch("/:id/read", async (req, res) => {
    const filter = { _id: objectId(req.params.id), recipient: req.auth.user._id };
    const updated = await Notification.findOneAndUpdate({ ...filter, readAt: null },
        { $set: { readAt: new Date() } }, { returnDocument: "after" });
    return send(res, updated ?? await findRecord(Notification, filter));
});

export default notificationRouter;
