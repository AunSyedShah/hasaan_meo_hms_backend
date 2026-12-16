import mongoose from "mongoose";
import AuthSession from "../models/AuthSession.js";
import { ChatBooking, ChatThread, Feedback, GuestProfile, Invoice, MaintenanceRequest, Notification, Reservation, ServiceRequest, User } from "../models/index.js";
import { fail, findRecord } from "./Api.js";
import { reservationRecords } from "./Reservations.js";
import { activeReservations } from "./Workflow.js";

function guestFilter(user) {
    return { user, anonymizedAt: null };
}

export function exportGuest(userId) {
    return mongoose.connection.transaction(async session => {
        const profile = await findRecord(GuestProfile, guestFilter(userId), session);
        const account = await User.findById(userId)
            .select("fullName createdAt +email +phone")
            .session(session);
        const reservations = await Reservation.find({ guest: profile._id })
            .select("-bookedBy -checkedInBy -checkedOutBy -keyBatch")
            .session(session);
        const related = { reservation: { $in: reservations.map(stay => stay._id) } };
        return {
            exportedAt: new Date(),
            account,
            profile,
            reservations: await reservationRecords(reservations, session),
            invoices: await Invoice.find(related).session(session),
            feedback: await Feedback.find(related).session(session),
            serviceRequests: await ServiceRequest.find(related).select("-assignedTo -requestedBy").session(session),
            maintenanceRequests: await MaintenanceRequest.find({ reportedBy: userId })
                .select("room title description status createdAt resolvedAt").session(session),
            notifications: await Notification.find({ recipient: userId }).session(session),
            chatThreads: await ChatThread.find({ guest: profile._id, expiresAt: { $gt: new Date() } }).session(session),
            chatBookingPreviews: await ChatBooking.find({ guest: profile._id, purgeAt: { $gt: new Date() } }).session(session)
        };
    }, { readConcern: { level: "snapshot" } });
}

export function anonymizeGuest(userId) {
    return mongoose.connection.transaction(async session => {
        const now = new Date();
        const profile = await scrubProfile(guestFilter(userId), now, session);
        const user = await User.findById(userId).session(session);
        if (!user || user.roles.length || user.hotels.length) {
            fail(409, "Staff accounts cannot use guest anonymization.");
        }
        await User.updateOne({ _id: userId }, {
            $set: { fullName: "Anonymized guest", anonymizedAt: now, isActive: false },
            $unset: { email: "", phone: "", passwordHash: "", portalId: "", temporaryPasswordExpiresAt: "" }
        }, { session });
        await AuthSession.deleteMany({ user: userId }, { session });
        await Notification.deleteMany({ recipient: userId }, { session });
        await ChatThread.deleteMany({ guest: profile._id }, { session });
        await ChatBooking.deleteMany({ guest: profile._id }, { session });
        // Keep ratings and operational history while clearing guest-authored free text.
        const reservations = await Reservation.find({ guest: profile._id }).distinct("_id").session(session);
        await Feedback.updateMany({ reservation: { $in: reservations } }, { $unset: { comments: "" } }, { session });
        await ServiceRequest.updateMany({ requestedBy: userId, reservation: { $in: reservations } },
            { $unset: { notes: "" } }, { session });
        await MaintenanceRequest.updateMany({ reportedBy: userId }, {
            $set: { title: "Guest issue", description: "Guest report removed." }
        }, { session });
        return { anonymizedAt: now };
    });
}

async function scrubProfile(filter, now, session) {
    // Updating the profile first serializes this operation with bookings and profile edits.
    const profile = await GuestProfile.findOneAndUpdate(filter, {
        $set: { fullName: "Anonymized guest", anonymizedAt: now, preferences: [] },
        $unset: { email: "", phone: "", address: "", dataProcessingConsentAt: "", dataSharingConsentAt: "" }
    }, { session });
    if (!profile) fail(404, "Guest profile not found.");
    if (await Reservation.exists({ guest: profile._id, status: { $in: activeReservations } }).session(session)) {
        fail(409, "Complete or cancel active reservations before anonymizing this profile.");
    }
    return profile;
}

export function anonymizeWalkIn(guestId) {
    return mongoose.connection.transaction(async session => {
        const anonymizedAt = new Date();
        const profile = await scrubProfile({ _id: guestId, user: null, anonymizedAt: null }, anonymizedAt, session);
        const reservations = await Reservation.find({ guest: profile._id }).distinct("_id").session(session);
        await Feedback.updateMany({ reservation: { $in: reservations } }, { $unset: { comments: "" } }, { session });
        return { anonymizedAt };
    });
}
