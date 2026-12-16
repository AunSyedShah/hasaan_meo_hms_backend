import { Schema, model } from "mongoose";

let roomSchema = new Schema(
    {
        hotel: { type: Schema.Types.ObjectId, ref: "Hotel", required: true },
        roomType: { type: Schema.Types.ObjectId, ref: "RoomType", required: true },
        number: { type: String, required: true, trim: true, uppercase: true },
        floor: { type: String, trim: true },
        status: {
            type: String,
            enum: ["available", "occupied", "cleaning", "maintenance"],
            default: "available",
            required: true
        },
        nightlyRateOverrideMinor: { type: Number, min: 0, validate: Number.isSafeInteger }
    },
    {
        timestamps: true
    }
);

roomSchema.index({ hotel: 1, number: 1 }, { unique: true });
roomSchema.index({ hotel: 1, roomType: 1, status: 1 });

let Room = model("Room", roomSchema);
export default Room;
