import { Router } from "express";
import { GuestProfile, HousekeepingTask, MaintenanceRequest, Reservation, Room } from "../models/index.js";
import { can, requireAccess } from "../services/Access.js";
import { fail, fields, findRecord, list, objectId, send } from "../services/Api.js";
import { assignedUser, lockGuestActivity, notifyHotel, transition, withHotel } from "../services/Workflow.js";

let maintenanceRouter = Router();
const allowed = { open: ["inProgress", "resolved", "cancelled"], inProgress: ["resolved", "cancelled"] };

maintenanceRouter.get("/", async (req, res) => {
    if (req.query.hotel === undefined) return send(res, await list(MaintenanceRequest, { reportedBy: req.auth.user._id }, req));
    const hotel = objectId(req.query.hotel, "Hotel");
    requireAccess(req.auth, "maintenance.manage", hotel);
    const rooms = await Room.find({ hotel }).distinct("_id");
    return send(res, await list(MaintenanceRequest, { room: { $in: rooms } }, req));
});

maintenanceRouter.get("/:id", async (req, res) => {
    const data = await findRecord(MaintenanceRequest, { _id: objectId(req.params.id) });
    const room = await findRecord(Room, { _id: data.room });
    if (!data.reportedBy.equals(req.auth.user._id) && !can(req.auth, "maintenance.manage", room.hotel)) {
        fail(404, "MaintenanceRequest not found.");
    }
    return send(res, { ...data.toJSON(), hotel: room.hotel });
});

maintenanceRouter.post("/", async (req, res) => {
    const input = fields(req.body, ["room", "title", "description", "housekeepingTask"]);
    const room = await findRecord(Room, { _id: objectId(input.room, "Room") });
    const data = await withHotel(room.hotel, async (_hotel, session) => {
        const staff = ["maintenance.manage", "housekeeping.manage", "reservations.manage"]
            .some(key => can(req.auth, key, room.hotel));
        if (!staff) {
            const guest = await GuestProfile.findOne({ user: req.auth.user._id }).session(session);
            if (!guest || !await Reservation.exists({ room: room._id, guest: guest._id, status: "checkedIn" }).session(session)) {
                fail(403, "Guests can report issues for their checked-in room.");
            }
            await lockGuestActivity(req.auth.user._id, guest._id, session);
        }
        if (input.housekeepingTask !== undefined) {
            if (!staff) fail(403, "Only staff can link a housekeeping task.");
            await findRecord(HousekeepingTask, { _id: objectId(input.housekeepingTask, "Task"), room: room._id }, session);
        }
        const [request] = await MaintenanceRequest.create([{ ...input, reportedBy: req.auth.user._id }], { session });
        return { data: request, notifications: await notifyHotel(room.hotel, "maintenance.manage", {
            type: "maintenance.created", title: "New maintenance request", message: "A room issue was reported.",
            maintenanceRequest: request._id
        }, session) };
    });
    return send(res, data, 201);
});

maintenanceRouter.patch("/:id", async (req, res) => {
    const original = await findRecord(MaintenanceRequest, { _id: objectId(req.params.id) });
    const room = await findRecord(Room, { _id: original.room });
    requireAccess(req.auth, "maintenance.manage", room.hotel);
    const input = fields(req.body, ["assignedTo", "status", "resolutionNotes"]);
    const data = await withHotel(room.hotel, async (_hotel, session) => {
        const request = await findRecord(MaintenanceRequest, { _id: original._id }, session);
        await assignedUser(input.assignedTo, room.hotel, session);
        const changed = Object.hasOwn(input, "status") && input.status !== request.status;
        if (changed) {
            transition(request.status, input.status, allowed);
            if (input.status === "resolved") request.resolvedAt = new Date();
        }
        request.set(input);
        await request.save({ session });
        const notifications = changed ? await notifyHotel(room.hotel, "maintenance.manage", {
            type: "maintenance.updated", title: "Maintenance request updated",
            message: "A maintenance request changed to " + request.status + ".", maintenanceRequest: request._id
        }, session, [request.reportedBy, request.assignedTo]) : [];
        return { data: request, notifications };
    });
    return send(res, data);
});

export default maintenanceRouter;
