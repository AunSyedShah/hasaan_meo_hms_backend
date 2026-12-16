import { Schema, model } from "mongoose";

let userSchema = new Schema(
    {
        fullName: { type: String, required: true, trim: true },
        email: {
            type: String,
            trim: true,
            lowercase: true,
            select: false,
            required() {
                return Boolean(this.passwordHash) && !this.portalId;
            },
            match: /^[^\s@]+@[^\s@]+\.[^\s@]+$/
        },
        portalId: {
            type: String,
            trim: true,
            uppercase: true,
            match: /^LS-[A-F0-9]{16}$/,
            select: false
        },
        passwordHash: {
            type: String,
            required() {
                return Boolean(this.email || this.portalId);
            },
            select: false
        },
        temporaryPasswordExpiresAt: { type: Date, select: false },
        phone: { type: String, trim: true, select: false },
        roles: [{ type: Schema.Types.ObjectId, ref: "Role" }],
        hotels: [{ type: Schema.Types.ObjectId, ref: "Hotel" }],
        isActive: { type: Boolean, default: true },
        anonymizedAt: { type: Date, select: false },
        sessionVersion: { type: Number, default: 0, select: false }
    },
    {
        timestamps: true,
        toJSON: {
            transform(_user, result) {
                delete result.passwordHash;
                delete result.sessionVersion;
                delete result.portalId;
                delete result.temporaryPasswordExpiresAt;
            }
        }
    }
);

userSchema.index({ email: 1 }, {
    unique: true,
    partialFilterExpression: { email: { $type: "string" } }
});

userSchema.index({ portalId: 1 }, {
    unique: true,
    partialFilterExpression: { portalId: { $type: "string" } }
});

let User = model("User", userSchema);
export default User;
