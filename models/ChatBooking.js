import { Schema, model } from "mongoose";

const chatBookingSchema = new Schema({
    thread: { type: Schema.Types.ObjectId, ref: "ChatThread", required: true },
    guest: { type: Schema.Types.ObjectId, ref: "GuestProfile", required: true },
    hotel: { type: Schema.Types.ObjectId, ref: "Hotel", required: true },
    roomType: { type: Schema.Types.ObjectId, ref: "RoomType", required: true },
    checkInDate: { type: String, required: true },
    checkOutDate: { type: String, required: true },
    guestCount: { type: Number, required: true },
    quote: { type: Schema.Types.Mixed, required: true },
    expiresAt: { type: Date, required: true },
    purgeAt: { type: Date, required: true, expires: 0 },
    reservation: { type: Schema.Types.ObjectId, ref: "Reservation" }
}, { timestamps: true });

chatBookingSchema.index({ guest: 1, thread: 1 });
export default model("ChatBooking", chatBookingSchema);
