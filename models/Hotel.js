import { Schema, model } from "mongoose";

let hotelSchema = new Schema(
    {
        code: { type: String, required: true, trim: true, uppercase: true, unique: true },
        name: { type: String, required: true, trim: true },
        address: {
            line1: { type: String, required: true, trim: true },
            city: { type: String, required: true, trim: true },
            country: { type: String, required: true, trim: true }
        },
        timeZone: { type: String, required: true, trim: true },
        currency: { type: String, required: true, trim: true, uppercase: true, match: /^[A-Z]{3}$/ },
        isActive: { type: Boolean, default: true },
        workflowVersion: { type: Number, default: 0, select: false }
    },
    {
        timestamps: true
    }
);

let Hotel = model("Hotel", hotelSchema);
export default Hotel;
