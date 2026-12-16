import { Schema, model } from "mongoose";

let serviceRequestSchema = new Schema(
    {
        reservation: { type: Schema.Types.ObjectId, ref: "Reservation", required: true },
        service: { type: Schema.Types.ObjectId, ref: "Service", required: true },
        requestedBy: { type: Schema.Types.ObjectId, ref: "User" },
        assignedTo: { type: Schema.Types.ObjectId, ref: "User" },
        quantity: { type: Number, required: true, default: 1, min: 1, validate: Number.isSafeInteger },
        unitPriceMinor: { type: Number, required: true, min: 0, validate: Number.isSafeInteger },
        serviceName: { type: String, trim: true },
        requestedFor: { type: Date },
        status: {
            type: String,
            enum: ["requested", "inProgress", "completed", "cancelled"],
            default: "requested",
            required: true
        },
        completedAt: { type: Date },
        notes: { type: String, trim: true }
    },
    {
        timestamps: true
    }
);

serviceRequestSchema.index({ reservation: 1, status: 1 });

let ServiceRequest = model("ServiceRequest", serviceRequestSchema);
export default ServiceRequest;
