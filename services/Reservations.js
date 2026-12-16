import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { GuestProfile, Hotel, HotelSettings, Invoice, Reservation, RoomType, ServiceRequest } from "../models/index.js";
import { can } from "./Access.js";
import { fail, findRecord, objectId } from "./Api.js";
import { availabilityDates, availableRooms, guestAccount, hotelToday, notifyHotel } from "./Workflow.js";

export async function readableReservation(auth, value, permission = "reservations.manage") {
    const reservation = await findRecord(Reservation, { _id: objectId(value, "Reservation") });
    if (!can(auth, permission, reservation.hotel) &&
        !(await guestAccount(reservation))?.equals(auth.user._id)) fail(404, "Reservation not found.");
    return reservation;
}

export async function myGuest(auth) {
    return GuestProfile.findOne({ user: auth.user._id });
}

export async function reservationRecords(reservations, session = null) {
    const hotelIds = reservations.filter(stay => !stay.hotelName || !stay.currency).map(stay => stay.hotel);
    const typeIds = reservations.filter(stay => !stay.roomTypeName).map(stay => stay.roomType);
    const hotels = hotelIds.length ?
        await Hotel.find({ _id: { $in: hotelIds } }).select("name currency").session(session).lean() : [];
    const types = typeIds.length ?
        await RoomType.find({ _id: { $in: typeIds } }).select("name hotel").session(session).lean() : [];
    const hotelById = new Map(hotels.map(hotel => [String(hotel._id), hotel]));
    const typeById = new Map(types.map(type => [String(type._id), type]));
    return reservations.map(stay => {
        const hotel = hotelById.get(String(stay.hotel));
        const type = typeById.get(String(stay.roomType));
        return {
            ...stay.toJSON(),
            hotelName: stay.hotelName ?? hotel?.name ?? null,
            roomTypeName: stay.roomTypeName ?? (type?.hotel?.equals(stay.hotel) ? type.name : null),
            currency: stay.currency ?? hotel?.currency ?? null
        };
    });
}

export async function bookingRoom(hotel, roomType, dates, session, options = {}) {
    const rooms = await availableRooms(hotel, roomType, dates, session, options);
    const room = options.room ? rooms.find(item => item._id.equals(options.room)) :
        rooms.find(item => item._id.equals(options.preferred)) ?? rooms[0];
    if (!room) fail(409, "No matching room is available for these dates.");
    return room;
}

export async function reservationNotice(reservation, type, title, session) {
    return notifyHotel(reservation.hotel, "reservations.manage", {
        type, title, message: title + " (" + reservation.confirmationCode + ").", reservation: reservation._id
    }, session, [await guestAccount(reservation, session)]);
}

export async function stayTaxes(hotel, subtotalMinor, session = null) {
    const settings = await HotelSettings.findOne({ hotel }).select("taxes").session(session);
    return (settings?.taxes ?? []).filter(tax => tax.isActive).map(tax => ({
        name: tax.name, ratePercent: tax.ratePercent, amountMinor: Math.round(subtotalMinor * tax.ratePercent / 100)
    }));
}

export function checkStay(input, hotel, roomType) {
    const dates = availabilityDates(input, hotel);
    if (!Number.isSafeInteger(input.guestCount) || input.guestCount < 1 || input.guestCount > roomType.capacity) {
        fail(400, "Guest count must be within the room type's capacity.");
    }
    return dates;
}

export async function bookingQuote(hotel, roomType, dates, session = null) {
    const nights = (dates.checkOutDate - dates.checkInDate) / 86400000;
    const subtotalMinor = nights * roomType.nightlyRateMinor;
    if (!Number.isSafeInteger(subtotalMinor)) fail(400, "The estimated stay amount is too large.");
    const taxes = await stayTaxes(hotel._id, subtotalMinor, session);
    const totalMinor = taxes.reduce((total, tax) => total + tax.amountMinor, subtotalMinor);
    if (!Number.isSafeInteger(totalMinor)) fail(400, "The estimated stay amount is too large.");
    return {
        hotelName: hotel.name, roomTypeName: roomType.name, currency: hotel.currency,
        nights, nightlyRateMinor: roomType.nightlyRateMinor, subtotalMinor, taxes, totalMinor
    };
}

export async function createReservation({ auth, input, hotel, session, expectedQuote }) {
    const staff = can(auth, "reservations.manage", hotel._id);
    if (!staff && (input.guest !== undefined || input.room !== undefined)) {
        fail(403, "Guests can only book for their own profile and select a room type.");
    }
    const guest = staff && input.guest ?
        await findRecord(GuestProfile, { _id: objectId(input.guest, "Guest"), hotels: hotel._id, anonymizedAt: null }, session) :
        await findRecord(GuestProfile, { user: auth.user._id, anonymizedAt: null }, session);
    const roomType = await findRecord(RoomType, {
        _id: objectId(input.roomType, "Room type"), hotel: hotel._id, isActive: true
    }, session);
    const dates = checkStay(input, hotel, roomType);
    const roomId = input.room === undefined ? undefined : objectId(input.room, "Room");
    const room = await bookingRoom(hotel._id, roomType._id, dates, session, { room: roomId });
    if (expectedQuote) {
        const quote = await bookingQuote(hotel, roomType, dates, session);
        if (!isDeepStrictEqual(quote, expectedQuote)) {
            fail(409, "The quote has changed. Request a new booking preview.", { code: "QUOTE_CHANGED", quote });
        }
    }
    const [reservation] = await Reservation.create([{
        hotel: hotel._id, roomType: roomType._id, guest: guest._id, bookedBy: auth.user._id, ...dates,
        hotelName: hotel.name, roomTypeName: roomType.name, currency: hotel.currency,
        room: roomId, heldRoom: roomId ? undefined : room._id, status: "confirmed",
        guestCount: input.guestCount, confirmationCode: confirmationCode(),
        nightlyRateMinor: roomId ? room.nightlyRateOverrideMinor ?? roomType.nightlyRateMinor : roomType.nightlyRateMinor,
        source: staff && input.guest ? "staff" : "online"
    }], { session });
    guest.hotels.addToSet(hotel._id);
    guest.$inc("activityVersion", 1);
    await guest.save({ session });
    return {
        data: reservation,
        notifications: await reservationNotice(reservation, "reservation.created", "Reservation confirmed", session)
    };
}

export async function issueInvoice(hotel, reservation, session) {
    const requests = await ServiceRequest.find({ reservation: reservation._id, status: { $ne: "cancelled" } })
        .populate("service", "name").session(session);
    const outstanding = requests.filter(item => item.status !== "completed");
    if (outstanding.length) {
        fail(409, "Complete or cancel outstanding service requests before check-out.", {
            code: "outstanding_service_requests",
            requests: outstanding.map(item => ({
                id: item._id,
                name: item.serviceName ?? item.service?.name ?? "Additional service",
                status: item.status
            }))
        });
    }
    const duration = new Date(hotelToday(hotel, reservation.checkedOutAt)) -
        new Date(hotelToday(hotel, reservation.checkedInAt));
    const nights = Math.max(1, duration / 86400000);
    const lines = [
        { type: "room", description: "Room nights", quantity: nights, unitPriceMinor: reservation.nightlyRateMinor },
        ...requests.map(item => ({
            type: "service", description: item.serviceName ?? item.service?.name ?? "Additional service",
            serviceRequest: item._id, quantity: item.quantity, unitPriceMinor: item.unitPriceMinor
        }))
    ];
    const subtotal = lines.reduce((sum, line) => sum + line.unitPriceMinor * line.quantity, 0);
    const taxes = await stayTaxes(hotel._id, subtotal, session);
    const [invoice] = await Invoice.create([{
        invoiceNumber: "INV-" + reservation.confirmationCode, reservation: reservation._id,
        currency: hotel.currency, issuedAt: reservation.checkedOutAt, lines, taxes
    }], { session });
    return invoice;
}

export function confirmationCode() {
    return randomUUID().replaceAll("-", "").toUpperCase();
}
