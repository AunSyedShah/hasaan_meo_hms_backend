import { Schema, model } from "mongoose";

const keyBatchSchema = new Schema(
    {
        reference: { type: String, required: true },
        mode: { type: String, enum: ["simulated"], required: true },
        issuedAt: { type: Date, required: true },
        revokedAt: { type: Date }
    },
    { _id: false }
);

let reservationSchema = new Schema(
    {
        confirmationCode: { type: String, required: true, trim: true, uppercase: true, unique: true },
        hotel: { type: Schema.Types.ObjectId, ref: "Hotel", required: true },
        hotelName: { type: String, trim: true, immutable: true },
        guest: { type: Schema.Types.ObjectId, ref: "GuestProfile", required: true },
        roomType: { type: Schema.Types.ObjectId, ref: "RoomType", required: true },
        roomTypeName: { type: String, trim: true, immutable: true },
        currency: { type: String, trim: true, uppercase: true, match: /^[A-Z]{3}$/, immutable: true },
        room: { type: Schema.Types.ObjectId, ref: "Room" },
        heldRoom: { type: Schema.Types.ObjectId, ref: "Room", select: false },
        bookedBy: { type: Schema.Types.ObjectId, ref: "User" },
        source: { type: String, enum: ["online", "staff"], required: true },
        status: {
            type: String,
            enum: ["pending", "confirmed", "checkedIn", "checkedOut", "cancelled", "noShow"],
            default: "pending",
            required: true
        },
        checkInDate: { type: Date, required: true },
        checkOutDate: {
            type: Date,
            required: true,
            validate: {
                validator(value) {
                    const checkInDate = this.get("checkInDate");
                    return !checkInDate || value > new Date(checkInDate);
                },
                message: "Check-out date must be after check-in date."
            }
        },
        guestCount: { type: Number, required: true, min: 1, validate: Number.isSafeInteger },
        nightlyRateMinor: { type: Number, required: true, min: 0, validate: Number.isSafeInteger },
        checkedInAt: { type: Date },
        checkedInBy: { type: Schema.Types.ObjectId, ref: "User" },
        checkedOutAt: { type: Date },
        checkedOutBy: { type: Schema.Types.ObjectId, ref: "User" },
        keysIssued: { type: Number, default: 0, min: 0, validate: Number.isSafeInteger },
        keyBatch: { type: keyBatchSchema }
    },
    {
        timestamps: true,
        toJSON: {
            transform(_reservation, result) {
                delete result.heldRoom;
            }
        }
    }
);

reservationSchema.index({ hotel: 1, roomType: 1, status: 1, checkInDate: 1, checkOutDate: 1 });
reservationSchema.index({ room: 1, status: 1, checkInDate: 1, checkOutDate: 1 });
reservationSchema.index({ guest: 1, checkInDate: -1 });

let Reservation = model("Reservation", reservationSchema);
export default Reservation;
