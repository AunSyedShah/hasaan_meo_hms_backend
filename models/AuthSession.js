import { Schema, model } from "mongoose";

let authSessionSchema = new Schema(
    {
        user: { type: Schema.Types.ObjectId, ref: "User", required: true, index: true },
        expiresAt: { type: Date, required: true, expires: 0 },
        accountVersion: { type: Number, default: 0 },
        scope: { type: String, enum: ["full", "password-change"], default: "full" }
    },
    { timestamps: true }
);

export default model("AuthSession", authSessionSchema);
