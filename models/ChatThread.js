import { Schema, model } from "mongoose";

const messageSchema = new Schema({
    role: { type: String, enum: ["user", "assistant"], required: true },
    content: { type: String, required: true, maxlength: 12000 },
    createdAt: { type: Date, default: Date.now },
    proposal: { type: Schema.Types.Mixed }
}, { _id: false });

const chatThreadSchema = new Schema({
    guest: { type: Schema.Types.ObjectId, ref: "GuestProfile", required: true },
    title: { type: String, required: true, maxlength: 80, default: "New conversation" },
    messages: { type: [messageSchema], default: [] },
    expiresAt: { type: Date, required: true, expires: 0 },
    activeTurn: { type: String, select: false },
    lockedUntil: { type: Date, select: false }
}, { timestamps: true });

chatThreadSchema.index({ guest: 1, updatedAt: -1 });
export default model("ChatThread", chatThreadSchema);
