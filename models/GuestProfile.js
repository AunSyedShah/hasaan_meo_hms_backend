import { Schema, model } from "mongoose";

let guestProfileSchema = new Schema(
    {
        user: { type: Schema.Types.ObjectId, ref: "User" },
        hotels: [{ type: Schema.Types.ObjectId, ref: "Hotel" }],
        fullName: { type: String, required: true, trim: true },
        email: { type: String, trim: true, lowercase: true, match: /^[^\s@]+@[^\s@]+\.[^\s@]+$/ },
        phone: { type: String, trim: true },
        address: { type: String, trim: true },
        preferences: { type: [String], default: [] },
        dataProcessingConsentAt: { type: Date },
        dataSharingConsentAt: { type: Date },
        anonymizedAt: { type: Date },
        activityVersion: { type: Number, default: 0, select: false }
    },
    {
        timestamps: true
    }
);

guestProfileSchema.index({ user: 1 }, {
    unique: true,
    partialFilterExpression: { user: { $type: "objectId" } }
});

let GuestProfile = model("GuestProfile", guestProfileSchema);
export default GuestProfile;
