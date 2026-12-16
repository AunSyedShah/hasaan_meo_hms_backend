import { Schema, model } from "mongoose";

const announcementSchema = new Schema(
    {
        title: { type: String, required: true, trim: true, maxlength: 160 },
        message: { type: String, required: true, trim: true, maxlength: 2000 },
        startsAt: { type: Date, required: true },
        endsAt: { type: Date, required: true },
        withdrawnAt: { type: Date, default: null }
    },
    { timestamps: true }
);

announcementSchema.index({ withdrawnAt: 1, endsAt: 1 });

export default model("Announcement", announcementSchema);
