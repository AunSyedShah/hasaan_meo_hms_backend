import { Hotel, RoomType } from "../models/index.js";
import { fail, findRecord, objectId } from "./Api.js";
import { bookingQuote } from "./Reservations.js";
import { availabilityDates, availableRoomCounts } from "./Workflow.js";

export async function roomAvailabilitySummary(input, { limit } = {}) {
    const hotel = await findRecord(Hotel, { _id: objectId(input.hotel, "Hotel"), isActive: true });
    const dates = availabilityDates(input, hotel);
    const types = await RoomType.find({ hotel: hotel._id, isActive: true, capacity: { $gte: input.guestCount } })
        .select("name description capacity nightlyRateMinor").sort({ createdAt: -1, _id: -1 }).lean();
    const available = await availableRoomCounts(hotel._id, types.map(type => type._id), dates);
    const results = types.filter(type => available.has(String(type._id)));
    return (limit ? results.slice(0, limit) : results).map(type => ({
        ...type, description: type.description ?? "", available: available.get(String(type._id))
    }));
}

export async function publicBookingQuote(input) {
    const hotel = await findRecord(Hotel, { _id: objectId(input.hotel, "Hotel"), isActive: true });
    const type = await findRecord(RoomType, {
        _id: objectId(input.roomType, "Room type"), hotel: hotel._id, isActive: true
    });
    if (input.guestCount > type.capacity) fail(400, "The selected room type cannot accommodate this booking.");
    const dates = availabilityDates(input, hotel);
    const available = await availableRoomCounts(hotel._id, [type._id], dates);
    if (!available.has(String(type._id))) fail(409, "No matching room is available for these dates.");
    return bookingQuote(hotel, type, dates);
}
