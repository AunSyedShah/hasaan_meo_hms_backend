import { Router } from "express";
import { Notification, Reservation, Service, ServiceRequest } from "../models/index.js";
import { can, requireAccess } from "../services/Access.js";
import { fail, fields, findRecord, list, objectId, send } from "../services/Api.js";
import { activeReservations, assignedUser, guestAccount, lockGuestActivity, transition, withHotel } from "../services/Workflow.js";
import { readableReservation } from "../services/Reservations.js";

let serviceRequestRouter = Router();
const allowed = { requested: ["inProgress", "completed", "cancelled"], inProgress: ["completed", "cancelled"] };

serviceRequestRouter.get("/", async (req, res) => {
    const reservation = await readableReservation(req.auth, req.query.reservation, "services.manage");
    return send(res, await list(ServiceRequest, { reservation: reservation._id }, req));
});

serviceRequestRouter.get("/:id", async (req, res) => {
    const request = await findRecord(ServiceRequest, { _id: objectId(req.params.id) });
    await readableReservation(req.auth, String(request.reservation), "services.manage");
    return send(res, request);
});

serviceRequestRouter.post("/", async (req, res) => {
    const input = fields(req.body, ["reservation", "service", "quantity", "requestedFor", "notes"]);
    const original = await readableReservation(req.auth, input.reservation, "services.manage");
    const data = await withHotel(original.hotel, async (hotel, session) => {
        const reservation = await findRecord(Reservation, { _id: original._id }, session);
        if (!activeReservations.includes(reservation.status)) fail(409, "This reservation is closed.");
        if (!can(req.auth, "services.manage", hotel._id)) {
            await lockGuestActivity(req.auth.user._id, reservation.guest, session);
        }
        const service = await findRecord(Service, {
            _id: objectId(input.service, "Service"), hotel: hotel._id, isActive: true
        }, session);
        const [request] = await ServiceRequest.create([{
            ...input, requestedBy: req.auth.user._id, unitPriceMinor: service.priceMinor, serviceName: service.name
        }], { session });
        return { data: request };
    });
    return send(res, data, 201);
});

serviceRequestRouter.patch("/:id", async (req, res) => {
    const original = await findRecord(ServiceRequest, { _id: objectId(req.params.id) });
    const reservation = await readableReservation(req.auth, String(original.reservation), "services.manage");
    requireAccess(req.auth, "services.manage", reservation.hotel);
    const input = fields(req.body, ["assignedTo", "status", "notes", "requestedFor"]);
    const data = await withHotel(reservation.hotel, async (hotel, session) => {
        const current = await findRecord(Reservation, { _id: reservation._id }, session);
        if (!activeReservations.includes(current.status)) fail(409, "This reservation is closed.");
        const request = await findRecord(ServiceRequest, { _id: original._id }, session);
        await assignedUser(input.assignedTo, hotel._id, session);
        if (Object.hasOwn(input, "status") && input.status !== request.status) {
            transition(request.status, input.status, allowed);
            if (input.status === "completed") request.completedAt = new Date();
        }
        request.set(input);
        const notifyGuest = request.isModified("requestedFor") || request.isModified("status");
        await request.save({ session });
        const recipient = notifyGuest && await guestAccount(current, session);
        const notifications = recipient ? await Notification.create([{
            recipient, type: "service.updated", title: "Service request updated",
            message: `${request.serviceName || "A service"} was updated for your stay.`, reservation: current._id
        }], { session }) : [];
        return { data: request, notifications };
    });
    return send(res, data);
});

export default serviceRequestRouter;
