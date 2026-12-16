import { Schema, model } from "mongoose";

let serviceSchema = new Schema(
    {
        hotel: { type: Schema.Types.ObjectId, ref: "Hotel", required: true },
        name: { type: String, required: true, trim: true },
        description: { type: String, trim: true },
        priceMinor: { type: Number, required: true, min: 0, validate: Number.isSafeInteger },
        isActive: { type: Boolean, default: true }
    },
    {
        timestamps: true
    }
);

serviceSchema.index({ hotel: 1, name: 1 }, {
    unique: true,
    collation: { locale: "en", strength: 2 }
});

let Service = model("Service", serviceSchema);
export default Service;
