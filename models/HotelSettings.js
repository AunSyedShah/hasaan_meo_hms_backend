import { Schema, model } from "mongoose";

let taxSchema = new Schema(
    {
        name: { type: String, required: true, trim: true },
        ratePercent: { type: Number, required: true, min: 0, max: 100 },
        isActive: { type: Boolean, default: true }
    }
);

let hotelSettingsSchema = new Schema(
    {
        hotel: { type: Schema.Types.ObjectId, ref: "Hotel", required: true, unique: true },
        checkInTime: {
            type: String,
            match: /^([01][0-9]|2[0-3]):[0-5][0-9]$/,
            default: "14:00"
        },
        checkOutTime: {
            type: String,
            match: /^([01][0-9]|2[0-3]):[0-5][0-9]$/,
            default: "11:00"
        },
        policies: {
            booking: { type: String, trim: true },
            cancellation: { type: String, trim: true },
            checkIn: { type: String, trim: true }
        },
        taxes: [taxSchema]
    },
    {
        timestamps: true
    }
);

let HotelSettings = model("HotelSettings", hotelSettingsSchema);
export default HotelSettings;
