import { Schema, model } from "mongoose";

let permissionSchema = new Schema(
    {
        key: { type: String, required: true, trim: true, lowercase: true, unique: true },
        name: { type: String, required: true, trim: true },
        description: { type: String, trim: true },
        accessVersion: { type: Number, default: 0, select: false }
    },
    {
        timestamps: true
    }
);

let Permission = model("Permission", permissionSchema);
export default Permission;
