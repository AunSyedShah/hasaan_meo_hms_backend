import { Router } from "express";
import { Hotel, Reservation, Room, RoomType } from "../models/index.js";
import { authenticate, can, requireAccess } from "../services/Access.js";
import { fail, fields, findRecord, list, objectId, send } from "../services/Api.js";
import { publicBookingQuote, roomAvailabilitySummary } from "../services/Availability.js";
import { activeReservations, availabilityDates, availableRooms, hotelToday, roomStatusChange, withHotel } from "../services/Workflow.js";

let roomRouter = Router();
const roomFields = ["number", "floor", "roomType", "nightlyRateOverrideMinor"];

function requireRoomView(auth, hotel) {
    if (!can(auth, "rooms.manage", hotel)) requireAccess(auth, "rooms.view", hotel);
}

function staffAvailability(req, res, next) {
    if (req.query.includeRooms === "true" || req.query.excludeReservation !== undefined) {
        return authenticate(req, res, next);
    }
    next();
}

function requestedGuestCount(guestCount) {
    if (typeof guestCount !== "string" || !/^[1-9]\d*$/.test(guestCount) ||
        !Number.isSafeInteger(Number(guestCount))) {
        fail(400, "Guest count must be a positive whole number.");
    }
    return Number(guestCount);
}

roomRouter.get("/availability/summary", async (req, res) => {
    const input = { ...req.query, guestCount: requestedGuestCount(req.query.guestCount) };
    return send(res, await roomAvailabilitySummary(input));
});

roomRouter.get("/availability/quote", async (req, res) => {
    const input = { ...req.query, guestCount: requestedGuestCount(req.query.guestCount) };
    return send(res.set("Cache-Control", "no-store"), await publicBookingQuote(input));
});

roomRouter.get("/availability", staffAvailability, async (req, res) => {
    const hotelId = objectId(req.query.hotel, "Hotel");
    if (req.auth) requireAccess(req.auth, "reservations.manage", hotelId);
    const hotel = await findRecord(Hotel, { _id: hotelId, isActive: true });
    const roomType = await findRecord(RoomType, {
        _id: objectId(req.query.roomType, "Room type"), hotel: hotel._id, isActive: true
    });
    const dates = availabilityDates(req.query, hotel);
    let exclude;
    if (req.query.excludeReservation !== undefined) {
        const reservation = await findRecord(Reservation, {
            _id: objectId(req.query.excludeReservation, "Reservation"),
            hotel: hotel._id,
            roomType: roomType._id
        });
        exclude = reservation._id;
    }
    const rooms = await availableRooms(hotel._id, roomType._id, dates, null, { exclude });
    return send(res, {
        hotel: hotel._id, roomType: roomType._id, available: rooms.length,
        ...(req.query.includeRooms === "true" && { rooms: rooms.map(({ _id, number }) => ({ _id, number })) })
    });
});

roomRouter.use(authenticate);

roomRouter.get("/", async (req, res) => {
    const hotel = objectId(req.query.hotel, "Hotel");
    requireRoomView(req.auth, hotel);
    return send(res, await list(Room, { hotel }, req));
});

roomRouter.get("/:id", async (req, res) => {
    const room = await findRecord(Room, { _id: objectId(req.params.id) });
    requireRoomView(req.auth, room.hotel);
    return send(res, room);
});

roomRouter.post("/", async (req, res) => {
    const input = fields(req.body, [...roomFields, "hotel"]);
    const hotel = objectId(input.hotel, "Hotel");
    requireAccess(req.auth, "rooms.manage", hotel);
    const room = await withHotel(hotel, async (_hotel, session) => {
        await findRecord(RoomType, { _id: objectId(input.roomType, "Room type"), hotel, isActive: true }, session);
        const [data] = await Room.create([input], { session });
        return { data };
    }, { activeOnly: true });
    return send(res, room, 201);
});

roomRouter.patch("/:id", async (req, res) => {
    const original = await findRecord(Room, { _id: objectId(req.params.id) });
    requireAccess(req.auth, "rooms.manage", original.hotel);
    const input = fields(req.body, [...roomFields, "status"]);
    const updated = await withHotel(original.hotel, async (hotel, session) => {
        const room = await findRecord(Room, { _id: original._id }, session);
        if ("roomType" in input && !room.roomType.equals(objectId(input.roomType, "Room type"))) {
            await findRecord(RoomType, { _id: input.roomType, hotel: room.hotel, isActive: true }, session);
            if (await Reservation.exists({
                hotel: room.hotel, status: { $in: activeReservations },
                $or: [{ room: room._id }, { heldRoom: room._id }]
            }).session(session)) fail(409, "This room has an active reservation.");
        }
        if ("status" in input && input.status !== room.status) {
            if (room.status === "occupied" || input.status === "occupied") {
                fail(409, "Use reservation check-in or check-out to change occupancy.");
            }
            if (input.status === "maintenance" && await Reservation.exists({
                hotel: room.hotel, status: { $in: activeReservations },
                checkOutDate: { $gt: new Date(hotelToday(hotel)) },
                $or: [{ room: room._id }, { heldRoom: room._id }]
            }).session(session)) fail(409, "Reassign this room's active reservations first.");
        }
        const previousStatus = room.status;
        room.set(input);
        if (input.nightlyRateOverrideMinor === null) room.nightlyRateOverrideMinor = undefined;
        await room.save({ session });
        return { data: room, roomChange: room.status !== previousStatus ? roomStatusChange(room, previousStatus) : undefined };
    });
    return send(res, updated);
});

export default roomRouter;
