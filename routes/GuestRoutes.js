import { Router } from "express";
import mongoose from "mongoose";
import { GuestProfile, Hotel } from "../models/index.js";
import { can, requireAccess, requireAdmin } from "../services/Access.js";
import { fail, fields, findRecord, list, objectId, send } from "../services/Api.js";
import { anonymizeGuest, anonymizeWalkIn, exportGuest } from "../services/GuestPrivacy.js";
import { issuePortalCredentials } from "../services/PortalCredentials.js";

let guestRouter = Router();
const profileFields = ["fullName", "email", "phone", "address", "preferences"];

function guestFilter(req) {
    const filter = { user: req.auth.user._id, anonymizedAt: null };
    if (req.query.hotel === undefined) return filter;
    const hotel = objectId(req.query.hotel, "Hotel");
    requireAccess(req.auth, "guests.manage", hotel);
    return { hotels: hotel, anonymizedAt: null };
}

function checkProfileAccess(auth, guest) {
    if (guest.user?.equals(auth.user._id)) return;
    if (auth.permissions.has("system.admin") || guest.hotels.some(hotel => can(auth, "guests.manage", hotel))) return;
    fail(404, "GuestProfile not found.");
}

guestRouter.get("/", async (req, res) => send(res, await list(GuestProfile, guestFilter(req), req)));

guestRouter.get("/me/export", async (req, res) => {
    res.set("Cache-Control", "no-store");
    return send(res, await exportGuest(req.auth.user._id));
});

guestRouter.post("/me/anonymize", async (req, res) => {
    if (req.body?.confirm !== true) fail(400, "Set confirm to true to anonymize this account.");
    return send(res, await anonymizeGuest(req.auth.user._id));
});

guestRouter.post("/:id/anonymize", requireAdmin, async (req, res) => {
    if (req.body?.confirm !== true) fail(400, "Set confirm to true to anonymize this walk-in profile.");
    return send(res, await anonymizeWalkIn(objectId(req.params.id)));
});

guestRouter.post("/", async (req, res) => {
    const input = fields(req.body, [...profileFields, "hotel"]);
    const hotel = objectId(input.hotel, "Hotel");
    requireAccess(req.auth, "guests.manage", hotel);
    await findRecord(Hotel, { _id: hotel, isActive: true });
    delete input.hotel;
    return send(res, await GuestProfile.create({ ...input, hotels: [hotel] }), 201);
});

async function printCredentials(req, res, reissue) {
    const { hotel } = fields(req.body, ["hotel"]);
    const hotelId = objectId(hotel, "Hotel");
    requireAccess(req.auth, "guests.manage", hotelId);
    const credentials = await issuePortalCredentials(objectId(req.params.id, "Guest"), hotelId, { reissue });
    return send(res.set("Cache-Control", "no-store"), credentials, reissue ? 200 : 201);
}

guestRouter.post("/:id/portal-credentials", (req, res) => printCredentials(req, res, false));
guestRouter.post("/:id/portal-credentials/reissue", (req, res) => printCredentials(req, res, true));

guestRouter.get("/:id", async (req, res) => {
    const guest = await findRecord(GuestProfile, { _id: objectId(req.params.id) });
    checkProfileAccess(req.auth, guest);
    return send(res, guest);
});

guestRouter.patch("/:id", async (req, res) => {
    const id = objectId(req.params.id);
    const result = await mongoose.connection.transaction(async session => {
        const guest = await findRecord(GuestProfile, { _id: id, anonymizedAt: null }, session);
        checkProfileAccess(req.auth, guest);
        guest.set(fields(req.body, profileFields));
        if (guest.user?.equals(req.auth.user._id)) {
            const consent = fields(req.body, ["dataProcessingConsent", "dataSharingConsent"]);
            for (const [key, value] of Object.entries(consent)) {
                if (typeof value !== "boolean") fail(400, "Consent values must be true or false.");
                guest.set(key + "At", value ? new Date() : null);
            }
        }
        return guest.save({ session });
    });
    return send(res, result);
});

export default guestRouter;
