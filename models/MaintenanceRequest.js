import { Schema, model } from "mongoose";

let maintenanceRequestSchema = new Schema(
    {
        room: { type: Schema.Types.ObjectId, ref: "Room", required: true },
        reportedBy: { type: Schema.Types.ObjectId, ref: "User", required: true },
        assignedTo: { type: Schema.Types.ObjectId, ref: "User" },
        housekeepingTask: { type: Schema.Types.ObjectId, ref: "HousekeepingTask" },
        title: { type: String, required: true, trim: true },
        description: { type: String, required: true, trim: true },
        status: {
            type: String,
            enum: ["open", "inProgress", "resolved", "cancelled"],
            default: "open",
            required: true
        },
        resolvedAt: { type: Date },
        resolutionNotes: { type: String, trim: true }
    },
    {
        timestamps: true
    }
);

maintenanceRequestSchema.index({ room: 1, status: 1 });
maintenanceRequestSchema.index({ reportedBy: 1, createdAt: -1 });

let MaintenanceRequest = model("MaintenanceRequest", maintenanceRequestSchema);
export default MaintenanceRequest;
