import { Router } from "express";
import { GuestProfile, Hotel, HotelSettings, Room, User } from "../models/index.js";
import { adminPermission, authenticate, can, permissionKeys, requireAccess, requireAdmin, roomDirectoryPermissions } from "../services/Access.js";
import { fail, fields, findRecord, list, objectId, send } from "../services/Api.js";
import { withHotel } from "../services/Workflow.js";

let hotelRouter = Router();
const hotelFields = ["code", "name", "address", "timeZone", "currency", "isActive"];
const staffDirectoryPermissions = ["housekeeping.manage", "maintenance.manage", "services.manage"];

function requireAny(auth, keys, hotel) {
    if (!keys.some(key => can(auth, key, hotel))) fail(403, "Permission denied.");
}

function validateTimeZone(value) {
    if (value === undefined) return;
    if (typeof value !== "string" || !value.trim()) fail(400, "A valid hotel time zone is required.");
    try {
        new Intl.DateTimeFormat("en", { timeZone: value.trim() });
    } catch {
        fail(400, "A valid hotel time zone is required.");
    }
}

hotelRouter.get("/", async (req, res) => send(res, await list(Hotel, { isActive: true }, req)));
hotelRouter.get("/workspace", authenticate, async (req, res) => {
    requireAny(req.auth, permissionKeys, undefined);
    const filter = req.auth.permissions.has(adminPermission) ? {} : { _id: { $in: req.auth.user.hotels } };
    return send(res, await list(Hotel, filter, req));
});

hotelRouter.get("/:id/room-directory", authenticate, async (req, res) => {
    const hotel = objectId(req.params.id);
    requireAny(req.auth, roomDirectoryPermissions, hotel);
    return send(res, await list(Room, { hotel }, req).select("number roomType status"));
});

hotelRouter.get("/:id/guest-directory", authenticate, async (req, res) => {
    const hotel = objectId(req.params.id);
    requireAccess(req.auth, "reservations.manage", hotel);
    return send(res, await list(GuestProfile, { hotels: hotel, anonymizedAt: null }, req).select("fullName"));
});

hotelRouter.get("/:id/staff-directory", authenticate, async (req, res) => {
    const hotel = objectId(req.params.id);
    requireAny(req.auth, staffDirectoryPermissions, hotel);
    return send(res, await list(User, { hotels: hotel, isActive: true }, req).select("fullName"));
});
hotelRouter.get("/:id", async (req, res) => {
    return send(res, await findRecord(Hotel, { _id: objectId(req.params.id), isActive: true }));
});

hotelRouter.post("/", authenticate, requireAdmin, async (req, res) => {
    const input = fields(req.body, hotelFields);
    validateTimeZone(input.timeZone);
    return send(res, await Hotel.create(input), 201);
});

hotelRouter.patch("/:id", authenticate, requireAdmin, async (req, res) => {
    const input = fields(req.body, hotelFields.filter(key => key !== "currency"));
    validateTimeZone(input.timeZone);
    const hotel = await findRecord(Hotel, { _id: objectId(req.params.id) });
    hotel.set(input);
    return send(res, await hotel.save());
});

hotelRouter.get("/:id/settings", authenticate, async (req, res) => {
    const hotel = objectId(req.params.id);
    requireAccess(req.auth, "settings.manage", hotel);
    await findRecord(Hotel, { _id: hotel });
    const settings = await HotelSettings.findOne({ hotel });
    return send(res, settings ?? new HotelSettings({ hotel }));
});

hotelRouter.put("/:id/settings", authenticate, async (req, res) => {
    const hotel = objectId(req.params.id);
    requireAccess(req.auth, "settings.manage", hotel);
    const input = fields(req.body, ["checkInTime", "checkOutTime", "policies", "taxes"]);
    const settings = await withHotel(hotel, async (_hotel, session) => {
        const record = await HotelSettings.findOne({ hotel }).session(session) ?? new HotelSettings({ hotel });
        record.set(input);
        return { data: await record.save({ session }) };
    });
    return send(res, settings);
});

export default hotelRouter;
