import { Router } from "express";
import { HousekeepingTask, Room } from "../models/index.js";
import { requireAccess } from "../services/Access.js";
import { fail, fields, findRecord, list, objectId, send } from "../services/Api.js";
import { assignedUser, roomStatusChange, transition, withHotel } from "../services/Workflow.js";

let housekeepingRouter = Router();
const allowed = { scheduled: ["inProgress", "completed", "cancelled"], inProgress: ["completed", "cancelled"] };

housekeepingRouter.get("/", async (req, res) => {
    const hotel = objectId(req.query.hotel, "Hotel");
    requireAccess(req.auth, "housekeeping.manage", hotel);
    const rooms = await Room.find({ hotel }).distinct("_id");
    return send(res, await list(HousekeepingTask, { room: { $in: rooms } }, req));
});

housekeepingRouter.get("/:id", async (req, res) => {
    const task = await findRecord(HousekeepingTask, { _id: objectId(req.params.id) });
    const room = await findRecord(Room, { _id: task.room });
    requireAccess(req.auth, "housekeeping.manage", room.hotel);
    return send(res, task);
});

housekeepingRouter.post("/", async (req, res) => {
    const input = fields(req.body, ["room", "assignedTo", "scheduledFor", "notes"]);
    const room = await findRecord(Room, { _id: objectId(input.room, "Room") });
    requireAccess(req.auth, "housekeeping.manage", room.hotel);
    const data = await withHotel(room.hotel, async (_hotel, session) => {
        await assignedUser(input.assignedTo, room.hotel, session);
        const [task] = await HousekeepingTask.create([input], { session });
        return { data: task };
    });
    return send(res, data, 201);
});

housekeepingRouter.patch("/:id", async (req, res) => {
    const original = await findRecord(HousekeepingTask, { _id: objectId(req.params.id) });
    const room = await findRecord(Room, { _id: original.room });
    requireAccess(req.auth, "housekeeping.manage", room.hotel);
    const input = fields(req.body, ["assignedTo", "scheduledFor", "status", "notes"]);
    const data = await withHotel(room.hotel, async (_hotel, session) => {
        const task = await findRecord(HousekeepingTask, { _id: original._id }, session);
        await assignedUser(input.assignedTo, room.hotel, session);
        if (Object.hasOwn(input, "status") && task.status !== input.status) {
            transition(task.status, input.status, allowed);
            if (input.status === "completed") task.completedAt = new Date();
        }
        task.set(input);
        await task.save({ session });
        let roomChange;
        if (input.status === "completed" && !await HousekeepingTask.exists({
            room: room._id, status: { $in: ["scheduled", "inProgress"] }, scheduledFor: { $lte: new Date() }
        }).session(session)) {
            const cleanedRoom = await Room.findOneAndUpdate(
                { _id: room._id, status: "cleaning" }, { $set: { status: "available" } },
                { session, returnDocument: "after" }
            );
            if (cleanedRoom) roomChange = roomStatusChange(cleanedRoom, "cleaning");
        }
        return { data: task, roomChange };
    });
    return send(res, data);
});

export default housekeepingRouter;
