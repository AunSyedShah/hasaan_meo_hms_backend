import { Schema, model } from "mongoose";

let housekeepingTaskSchema = new Schema(
    {
        room: { type: Schema.Types.ObjectId, ref: "Room", required: true },
        assignedTo: { type: Schema.Types.ObjectId, ref: "User" },
        scheduledFor: { type: Date, required: true },
        status: {
            type: String,
            enum: ["scheduled", "inProgress", "completed", "cancelled"],
            default: "scheduled",
            required: true
        },
        completedAt: { type: Date },
        notes: { type: String, trim: true }
    },
    {
        timestamps: true
    }
);

housekeepingTaskSchema.index({ room: 1, status: 1, scheduledFor: 1 });
housekeepingTaskSchema.index({ assignedTo: 1, status: 1, scheduledFor: 1 });

let HousekeepingTask = model("HousekeepingTask", housekeepingTaskSchema);
export default HousekeepingTask;
