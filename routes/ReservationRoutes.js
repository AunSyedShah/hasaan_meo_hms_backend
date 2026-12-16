import { Router } from "express";
import { HousekeepingTask, Invoice, Reservation, Room, RoomType, ServiceRequest } from "../models/index.js";
import { can, requireAccess } from "../services/Access.js";
import { fail, fields, findRecord, list, objectId, send } from "../services/Api.js";
import { hotelToday, roomStatusChange, withHotel } from "../services/Workflow.js";
import { bookingRoom, checkStay, createReservation, issueInvoice, myGuest, readableReservation, reservationNotice, reservationRecords } from "../services/Reservations.js";
import { simulatedRoomKeys } from "../services/RoomKeys.js";

let reservationRouter = Router();
const bookingFields = ["guestCount", "checkInDate", "checkOutDate"];

async function sendReservation(res, reservation, status = 200) {
    const [record] = await reservationRecords([reservation]);
    return send(res, record, status);
}

reservationRouter.get("/", async (req, res) => {
    let filter;
    if (req.query.hotel !== undefined) {
        const hotel = objectId(req.query.hotel, "Hotel");
        filter = can(req.auth, "reservations.manage", hotel) ? { hotel } : { hotel, guest: (await myGuest(req.auth))?._id ?? null };
    } else {
        filter = { guest: (await myGuest(req.auth))?._id ?? null };
    }
    if (typeof req.query.status === "string") filter.status = req.query.status;
    return send(res, await reservationRecords(await list(Reservation, filter, req)));
});

reservationRouter.get("/service-stays", async (req, res) => {
    const hotel = objectId(req.query.hotel, "Hotel");
    requireAccess(req.auth, "services.manage", hotel);
    const reservations = await list(Reservation, {
        hotel, status: { $in: ["pending", "confirmed", "checkedIn", "checkedOut"] }
    }, req).select("confirmationCode checkInDate checkOutDate status room hotel roomType hotelName roomTypeName currency");
    const records = await reservationRecords(reservations);
    return send(res, records.map(({ hotel, roomType, ...record }) => record));
});

reservationRouter.get("/:id", async (req, res) => sendReservation(res, await readableReservation(req.auth, req.params.id)));

reservationRouter.post("/", async (req, res) => {
    const input = fields(req.body, [...bookingFields, "hotel", "roomType", "guest", "room"]);
    const hotelId = objectId(input.hotel, "Hotel");
    const staff = can(req.auth, "reservations.manage", hotelId);
    if (!staff && (input.guest !== undefined || input.room !== undefined)) fail(403, "Guests can only book for their own profile and select a room type.");
    const data = await withHotel(hotelId,
        (hotel, session) => createReservation({ auth: req.auth, input, hotel, session }), { activeOnly: true });
    return sendReservation(res, data, 201);
});

reservationRouter.patch("/:id", async (req, res) => {
    const original = await readableReservation(req.auth, req.params.id);
    requireAccess(req.auth, "reservations.manage", original.hotel);
    const input = fields(req.body, [...bookingFields, "room"]);
    const data = await withHotel(original.hotel, async (hotel, session) => {
        const reservation = await Reservation.findById(original._id).select("+heldRoom").session(session);
        if (!["pending", "confirmed"].includes(reservation.status)) fail(409, "Only upcoming reservations can be edited.");
        const roomType = await findRecord(RoomType, { _id: reservation.roomType, hotel: hotel._id }, session);
        const dates = checkStay({
            checkInDate: reservation.checkInDate.toISOString().slice(0, 10),
            checkOutDate: reservation.checkOutDate.toISOString().slice(0, 10), guestCount: reservation.guestCount,
            ...input
        }, hotel, roomType);
        const roomId = "room" in input ? (input.room === null ? null : objectId(input.room, "Room")) : reservation.room;
        const room = await bookingRoom(hotel._id, roomType._id, dates, session, {
            room: roomId, preferred: reservation.heldRoom, exclude: reservation._id
        });
        reservation.set({ ...dates, guestCount: input.guestCount ?? reservation.guestCount,
            room: roomId ?? undefined, heldRoom: roomId ? undefined : room._id });
        await reservation.save({ session });
        return { data: reservation };
    });
    return sendReservation(res, data);
});

reservationRouter.post("/:id/cancel", async (req, res) => {
    const original = await readableReservation(req.auth, req.params.id);
    const data = await withHotel(original.hotel, async (_hotel, session) => {
        const reservation = await findRecord(Reservation, { _id: original._id }, session);
        if (reservation.status === "cancelled") return { data: reservation };
        if (!["pending", "confirmed"].includes(reservation.status)) fail(409, "This reservation cannot be cancelled.");
        reservation.status = "cancelled";
        reservation.heldRoom = undefined;
        await reservation.save({ session });
        await ServiceRequest.updateMany({ reservation: reservation._id, status: { $in: ["requested", "inProgress"] } },
            { $set: { status: "cancelled" } }, { session });
        return { data: reservation, notifications: await reservationNotice(reservation, "reservation.cancelled", "Reservation cancelled", session) };
    });
    return sendReservation(res, data);
});

reservationRouter.post("/:id/check-in", async (req, res) => {
    const original = await readableReservation(req.auth, req.params.id);
    requireAccess(req.auth, "reservations.manage", original.hotel);
    const input = fields(req.body ?? {}, ["room", "keysIssued"]);
    const roomKeys = req.app.locals.roomKeys ?? simulatedRoomKeys;
    const data = await withHotel(original.hotel, async (hotel, session) => {
        const reservation = await Reservation.findById(original._id).select("+heldRoom").session(session);
        if (reservation.status === "checkedIn") return { data: reservation };
        if (reservation.status !== "confirmed") fail(409, "Only confirmed reservations can check in.");
        const today = new Date(hotelToday(hotel));
        if (today < reservation.checkInDate || today >= reservation.checkOutDate) {
            fail(409, "Check-in must be within the scheduled stay dates.");
        }
        const room = await bookingRoom(hotel._id, reservation.roomType, reservation, session, {
            room: input.room === undefined ? reservation.room : objectId(input.room, "Room"),
            preferred: reservation.heldRoom, readyOnly: true, exclude: reservation._id
        });
        reservation.set({
            room: room._id, heldRoom: undefined, status: "checkedIn", checkedInAt: new Date(),
            checkedInBy: req.auth.user._id, keysIssued: input.keysIssued ?? 1
        });
        await roomKeys.issue(reservation, session);
        await reservation.save({ session });
        room.status = "occupied";
        await room.save({ session });
        return { data: reservation, roomChange: roomStatusChange(room, "available"),
            notifications: await reservationNotice(reservation, "reservation.checkedIn", "Guest checked in", session) };
    });
    return sendReservation(res, data);
});

reservationRouter.post("/:id/check-out", async (req, res) => {
    const original = await readableReservation(req.auth, req.params.id);
    requireAccess(req.auth, "reservations.manage", original.hotel);
    const roomKeys = req.app.locals.roomKeys ?? simulatedRoomKeys;
    const data = await withHotel(original.hotel, async (hotel, session) => {
        const reservation = await findRecord(Reservation, { _id: original._id }, session);
        if (reservation.status === "checkedOut") {
            return { data: { reservation, invoice: await findRecord(Invoice, { reservation: reservation._id }, session) } };
        }
        if (reservation.status !== "checkedIn") fail(409, "Only checked-in reservations can check out.");
        const room = await findRecord(Room, { _id: reservation.room, hotel: hotel._id, status: "occupied" }, session);
        reservation.set({ status: "checkedOut", checkedOutAt: new Date(), checkedOutBy: req.auth.user._id });
        const invoice = await issueInvoice(hotel, reservation, session);
        await roomKeys.revoke(reservation, session);
        await reservation.save({ session });
        room.status = "cleaning";
        await room.save({ session });
        await HousekeepingTask.create([{ room: room._id, scheduledFor: reservation.checkedOutAt }], { session });
        return { data: { reservation, invoice }, roomChange: roomStatusChange(room, "occupied"),
            notifications: await reservationNotice(reservation, "reservation.checkedOut", "Guest checked out", session) };
    });
    const [reservation] = await reservationRecords([data.reservation]);
    return send(res, { ...data, reservation });
});

reservationRouter.post("/:id/no-show", async (req, res) => {
    const original = await readableReservation(req.auth, req.params.id);
    requireAccess(req.auth, "reservations.manage", original.hotel);
    const data = await withHotel(original.hotel, async (hotel, session) => {
        const reservation = await findRecord(Reservation, { _id: original._id }, session);
        if (reservation.status === "noShow") return { data: reservation };
        if (reservation.status !== "confirmed" || new Date(hotelToday(hotel)) <= reservation.checkInDate) {
            fail(409, "Mark a confirmed reservation as a no-show after its arrival date.");
        }
        reservation.set({ status: "noShow", heldRoom: undefined });
        await reservation.save({ session });
        await ServiceRequest.updateMany({ reservation: reservation._id, status: { $in: ["requested", "inProgress"] } },
            { $set: { status: "cancelled" } }, { session });
        return { data: reservation, notifications: await reservationNotice(reservation, "reservation.noShow", "Reservation marked as a no-show", session) };
    });
    return sendReservation(res, data);
});

export default reservationRouter;
