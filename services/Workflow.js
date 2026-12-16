import mongoose from "mongoose";
import { EventEmitter } from "node:events";
import { Hotel, Notification, User, Role, Permission, GuestProfile, Room, Reservation } from "../models/index.js";
import { fail, objectId } from "./Api.js";

export const notificationEvents = new EventEmitter();
notificationEvents.setMaxListeners(0);
export const roomStatusEvents = new EventEmitter();
roomStatusEvents.setMaxListeners(0);
export const activeReservations = ["pending", "confirmed", "checkedIn"];

export function roomStatusChange(room, previousStatus) {
    return { room: String(room._id), status: room.status, previousStatus };
}

export async function withHotel(hotelId, work, { activeOnly = false } = {}) {
    const result = await mongoose.connection.transaction(async session => {
        // Taking the hotel write lock before reading inventory serializes its workflows.
        const hotel = await Hotel.findOneAndUpdate(
            { _id: hotelId, ...(activeOnly && { isActive: true }) },
            { $inc: { workflowVersion: 1 } },
            { returnDocument: "after", session }
        ).select("+workflowVersion");
        if (!hotel) fail(404, "Hotel not found.");
        return { ...await work(hotel, session), revision: hotel.workflowVersion };
    });
    for (const notification of result.notifications ?? []) {
        notificationEvents.emit(String(notification.recipient), notification);
    }
    if (result.roomChange) {
        const hotel = String(hotelId).toLowerCase();
        roomStatusEvents.emit(hotel, { hotel, revision: result.revision, ...result.roomChange });
    }
    return result.data;
}

export async function notifyHotel(hotel, permission, details, session, extraRecipients = []) {
    const permissions = await Permission.find({ key: { $in: [permission, "system.admin"] } }).select("_id").session(session);
    const roles = await Role.find({ permissions: { $in: permissions.map(item => item._id) } }).select("_id").session(session);
    const staff = await User.find({ hotels: hotel, roles: { $in: roles.map(item => item._id) }, isActive: true })
        .select("_id").session(session);
    const recipients = new Set([...staff.map(user => String(user._id)), ...extraRecipients.filter(Boolean).map(String)]);
    if (!recipients.size) return [];
    return Notification.insertMany([...recipients].map(recipient => ({ ...details, recipient })), { session });
}

export async function assignedUser(value, hotel, session) {
    if (value == null) return value;
    objectId(value, "Assignee");
    const user = await User.exists({ _id: value, hotels: hotel, isActive: true }).session(session);
    if (!user) fail(400, "Assignee must be an active staff member at this hotel.");
    return value;
}

export async function guestAccount(reservation, session = null) {
    const guest = await GuestProfile.findOne({ _id: reservation.guest, anonymizedAt: null }).select("user").session(session);
    return guest?.user;
}

export async function lockGuestActivity(user, guest, session) {
    const result = await GuestProfile.updateOne({ _id: guest, user, anonymizedAt: null },
        { $inc: { activityVersion: 1 } }, { session });
    if (!result.matchedCount) fail(404, "Guest profile not found.");
}

export function transition(current, next, allowed) {
    if (!allowed[current]?.includes(next)) fail(409, "This status change is not allowed.");
}

export function stayDates(input) {
    function parse(value) {
        if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
            fail(400, "Use YYYY-MM-DD for stay dates.");
        }
        const date = new Date(value);
        if (!Number.isFinite(+date) || date.toISOString().slice(0, 10) !== value) fail(400, "Invalid stay date.");
        return date;
    }
    const checkInDate = parse(input.checkInDate);
    const checkOutDate = parse(input.checkOutDate);
    if (checkOutDate <= checkInDate) fail(400, "Check-out date must be after check-in date.");
    return { checkInDate, checkOutDate };
}

export function hotelToday(hotel, date = new Date()) {
    const parts = new Intl.DateTimeFormat("en", {
        timeZone: hotel.timeZone, year: "numeric", month: "2-digit", day: "2-digit"
    }).formatToParts(date);
    return ["year", "month", "day"].map(type => parts.find(part => part.type === type).value).join("-");
}

export function availabilityDates(input, hotel) {
    const dates = stayDates(input);
    if (input.checkInDate < hotelToday(hotel)) fail(400, "Check-in date is in the past.");
    return dates;
}

async function availableRoomFilter(hotel, roomType, dates, session, { exclude, readyOnly = false } = {}) {
    const conflicts = await Reservation.find({
        hotel, roomType, status: { $in: activeReservations },
        checkInDate: { $lt: dates.checkOutDate }, checkOutDate: { $gt: dates.checkInDate },
        ...(exclude && { _id: { $ne: exclude } })
    }).select("roomType room +heldRoom").session(session).lean();
    const blockedByType = new Map();
    for (const booking of conflicts) {
        const key = String(booking.roomType);
        const blocked = blockedByType.get(key) ?? { roomType: booking.roomType, _id: { $in: [] } };
        blocked._id.$in.push(...[booking.room, booking.heldRoom].filter(Boolean));
        if (blocked._id.$in.length) blockedByType.set(key, blocked);
    }
    return {
        hotel, roomType,
        ...(blockedByType.size && { $nor: [...blockedByType.values()] }),
        status: readyOnly ? "available" : { $ne: "maintenance" }
    };
}

export async function availableRooms(hotel, roomType, dates, session = null, options = {}) {
    const filter = await availableRoomFilter(hotel, roomType, dates, session, options);
    return Room.find(filter).sort({ number: 1 }).session(session);
}

export async function availableRoomCounts(hotel, roomTypes, dates) {
    if (!roomTypes.length) return new Map();
    const filter = await availableRoomFilter(hotel, { $in: roomTypes }, dates, null);
    const counts = await Room.aggregate([
        { $match: filter },
        { $group: { _id: "$roomType", available: { $sum: 1 } } }
    ]);
    return new Map(counts.map(({ _id, available }) => [String(_id), available]));
}
