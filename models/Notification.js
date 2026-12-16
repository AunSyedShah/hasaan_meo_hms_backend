import { Schema, model } from "mongoose";

let notificationSchema = new Schema(
    {
        recipient: { type: Schema.Types.ObjectId, ref: "User", required: true },
        type: { type: String, required: true, trim: true },
        title: { type: String, required: true, trim: true },
        message: { type: String, required: true, trim: true },
        reservation: { type: Schema.Types.ObjectId, ref: "Reservation" },
        maintenanceRequest: { type: Schema.Types.ObjectId, ref: "MaintenanceRequest" },
        readAt: { type: Date, default: null }
    },
    {
        timestamps: true
    }
);

notificationSchema.index({ recipient: 1, readAt: 1, createdAt: -1 });

let Notification = model("Notification", notificationSchema);
export default Notification;
