import { Router } from "express";
import { Announcement } from "../models/index.js";
import { authenticate, requireAdmin } from "../services/Access.js";
import { fail, fields, findRecord, objectId, page, send } from "../services/Api.js";

const announcementRouter = Router();
const publicFields = "_id title message startsAt endsAt";

function announcementDate(value, label) {
    const match = typeof value === "string" &&
        /^(\d{4}-\d{2}-\d{2})T(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2})$/.exec(value);
    const date = match ? new Date(value) : new Date(NaN);
    if (!Number.isFinite(+date) ||
        new Date(match[1] + "T00:00:00Z").toISOString().slice(0, 10) !== match[1]) {
        fail(400, label + " must be a valid ISO date and time with a time zone.");
    }
    return date;
}

announcementRouter.get("/", async (req, res) => {
    const announcements = await Announcement.find(
        { withdrawnAt: null, endsAt: { $gt: new Date() } }, publicFields, page(req)
    ).sort({ startsAt: 1, _id: 1 });
    return send(res.set("Cache-Control", "no-store"), announcements);
});

announcementRouter.post("/", authenticate, requireAdmin, async (req, res) => {
    const { title, message, startsAt, endsAt } = fields(req.body, ["title", "message", "startsAt", "endsAt"]);
    if (typeof title !== "string" || typeof message !== "string") {
        fail(400, "Title and message must be text.");
    }
    const start = announcementDate(startsAt, "Start time");
    const end = announcementDate(endsAt, "End time");
    if (start <= new Date()) fail(400, "Start time must be in the future.");
    if (end <= start) fail(400, "End time must be after start time.");
    const record = await Announcement.create({ title, message, startsAt: start, endsAt: end });
    return send(res, {
        _id: record._id, title: record.title, message: record.message,
        startsAt: record.startsAt, endsAt: record.endsAt
    }, 201);
});

announcementRouter.delete("/:id", authenticate, requireAdmin, async (req, res) => {
    const _id = objectId(req.params.id, "Announcement");
    const record = await Announcement.findOneAndUpdate({ _id, withdrawnAt: null },
        { $set: { withdrawnAt: new Date() } }) ?? await findRecord(Announcement, { _id });
    return send(res, { _id: record._id });
});

export default announcementRouter;
