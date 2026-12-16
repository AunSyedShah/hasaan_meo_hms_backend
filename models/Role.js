import { Schema, model } from "mongoose";

let roleSchema = new Schema(
    {
        name: { type: String, required: true, trim: true },
        description: { type: String, trim: true },
        permissions: [{ type: Schema.Types.ObjectId, ref: "Permission" }]
    },
    {
        timestamps: true
    }
);

roleSchema.index({ name: 1 }, {
    unique: true,
    collation: { locale: "en", strength: 2 }
});

let Role = model("Role", roleSchema);
export default Role;
