import express from "express";
import cors from "cors";
import mongoose from "mongoose";
import * as models from "./models/index.js";
import AuthSession from "./models/AuthSession.js";
import authRouter from "./routes/AuthRoutes.js";
import userRouter from "./routes/UserRoutes.js";
import { roleRouter, permissionRouter } from "./routes/AccessRoutes.js";
import hotelRouter from "./routes/HotelRoutes.js";
import guestRouter from "./routes/GuestRoutes.js";
import { roomTypeRouter, serviceRouter } from "./routes/CatalogRoutes.js";
import roomRouter from "./routes/RoomRoutes.js";
import reservationRouter from "./routes/ReservationRoutes.js";
import housekeepingRouter from "./routes/HousekeepingRoutes.js";
import maintenanceRouter from "./routes/MaintenanceRoutes.js";
import serviceRequestRouter from "./routes/ServiceRequestRoutes.js";
import { invoiceRouter, feedbackRouter } from "./routes/BillingRoutes.js";
import notificationRouter from "./routes/NotificationRoutes.js";
import reportRouter from "./routes/ReportRoutes.js";
import pricingRouter from "./routes/PricingRoutes.js";
import announcementRouter from "./routes/AnnouncementRoutes.js";
import chatRouter from "./routes/ChatRoutes.js";
import { authenticate } from "./services/Access.js";
import { apiError, send } from "./services/Api.js";
import { healthCheck } from "./services/Health.js";

export function createApp(secret) {
    if (typeof secret !== "string" || Buffer.byteLength(secret) < 32) {
        throw new Error("Set JWT_SECRET to at least 32 bytes.");
    }

    const app = express();

    app.locals.jwtSecret = secret;

    app.use(cors());
    app.use(express.json());

    app.get("/api/health", healthCheck);
    app.use("/api/auth", authRouter);
    app.use("/api/hotels", hotelRouter);
    app.use("/api/room-types", roomTypeRouter);
    app.use("/api/rooms", roomRouter);
    app.use("/api/services", serviceRouter);
    app.use("/api/announcements", announcementRouter);

    app.use("/api/users", authenticate, userRouter);
    app.use("/api/roles", authenticate, roleRouter);
    app.use("/api/permissions", authenticate, permissionRouter);
    app.use("/api/guests", authenticate, guestRouter);
    app.use("/api/chat", authenticate, chatRouter);
    app.use("/api/reservations", authenticate, reservationRouter);
    app.use("/api/housekeeping", authenticate, housekeepingRouter);
    app.use("/api/maintenance", authenticate, maintenanceRouter);
    app.use("/api/service-requests", authenticate, serviceRequestRouter);
    app.use("/api/invoices", authenticate, invoiceRouter);
    app.use("/api/feedback", authenticate, feedbackRouter);
    app.use("/api/notifications", authenticate, notificationRouter);
    app.use("/api/reports", authenticate, reportRouter);
    app.use("/api/pricing", authenticate, pricingRouter);

    app.use((_req, res) => send(res, "Route not found.", 404));
    app.use(apiError);

    return app;
}

export async function connectDB(uri) {
    await mongoose.connect(uri, {
        serverSelectionTimeoutMS: 5000
    });

    const topology = await mongoose.connection.db.admin().command({
        hello: 1
    });

    if (!topology.setName && topology.msg !== "isdbgrid") {
        await mongoose.disconnect();

        throw new Error(
            "MongoDB must run as a replica set for booking and checkout transactions."
        );
    }

    await Promise.all(
        [...Object.values(models), AuthSession].map(Model => Model.init())
    );
}

// Initialize Express application
const app = createApp(process.env.JWT_SECRET);

// Connect to MongoDB
await connectDB(
    process.env.MONGODB_URI ??
    "mongodb://127.0.0.1:27017/hms?replicaSet=rs0"
);

// Start HTTP server for local development
if (import.meta.main && !process.env.VERCEL) {
    const port = Number(process.env.PORT ?? 3000);

    app.listen(port, "0.0.0.0", () => {
        console.log(`Server running on http://localhost:${port}`);
    });
}

// Export application for Vercel
export default app;