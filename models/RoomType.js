import { Schema, model } from "mongoose";

let roomTypeSchema = new Schema(
    {
        hotel: { type: Schema.Types.ObjectId, ref: "Hotel", required: true },
        name: { type: String, required: true, trim: true },
        description: { type: String, trim: true },
        capacity: { type: Number, required: true, min: 1, validate: Number.isSafeInteger },
        nightlyRateMinor: { type: Number, required: true, min: 0, validate: Number.isSafeInteger },
        isActive: { type: Boolean, default: true },
        pricingApproval: {
            type: new Schema({
                approvedAt: { type: Date, required: true },
                approvedBy: { type: Schema.Types.ObjectId, ref: "User", required: true },
                previousRateMinor: { type: Number, required: true },
                rateMinor: { type: Number, required: true },
                reason: { type: String, required: true }
            }, { _id: false }),
            select: false
        }
    },
    {
        timestamps: true
    }
);

roomTypeSchema.index({ hotel: 1, name: 1 }, {
    unique: true,
    collation: { locale: "en", strength: 2 }
});

let RoomType = model("RoomType", roomTypeSchema);
export default RoomType;
