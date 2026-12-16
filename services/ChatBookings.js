import { ChatBooking, ChatThread, Reservation } from "../models/index.js";
import { fail, findRecord } from "./Api.js";
import { createReservation, reservationRecords } from "./Reservations.js";
import { withHotel } from "./Workflow.js";

export const chatRetentionMs = 30 * 86400000;

export async function saveChatBooking({ guest, thread, proposal, session, now }) {
    const { input, quote } = proposal;
    const [action] = await ChatBooking.create([{
        guest, thread, ...input, quote,
        expiresAt: new Date(+now + 10 * 60000),
        purgeAt: new Date(+now + chatRetentionMs)
    }], { session });
    return { actionId: action._id, ...input, ...quote, expiresAt: action.expiresAt };
}

export async function confirmChatBooking({ auth, guest, thread, actionId }) {
    const filter = { _id: actionId, thread, guest };
    const action = await findRecord(ChatBooking, filter);
    const stay = await withHotel(action.hotel, async (hotel, session) => {
        const current = await findRecord(ChatBooking, filter, session);
        await findRecord(ChatThread, { _id: thread, guest, expiresAt: { $gt: new Date() } }, session);
        if (current.reservation) {
            return { data: await findRecord(Reservation, { _id: current.reservation, guest }, session) };
        }
        if (+current.expiresAt <= Date.now()) {
            fail(409, "This booking preview has expired. Request a new one.", { code: "BOOKING_PREVIEW_EXPIRED" });
        }
        if (!hotel.isActive) fail(404, "Hotel not found.");
        const result = await createReservation({
            auth, hotel, session, expectedQuote: current.quote,
            input: {
                roomType: String(current.roomType), checkInDate: current.checkInDate,
                checkOutDate: current.checkOutDate, guestCount: current.guestCount
            }
        });
        current.reservation = result.data._id;
        await current.save({ session });
        return result;
    });
    const [reservation] = await reservationRecords([stay]);
    return { actionId, reservation };
}
