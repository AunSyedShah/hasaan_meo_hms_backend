import { Router } from "express";
import { Hotel, RoomType, Service } from "../models/index.js";
import { authenticate, can, requireAccess } from "../services/Access.js";
import { fields, findRecord, list, objectId, send } from "../services/Api.js";
import { withHotel } from "../services/Workflow.js";

function catalogRouter(Model, permission, allowed, viewPermission = permission) {
    const router = Router();

    router.get("/", async (req, res) => {
        const hotel = objectId(req.query.hotel, "Hotel");
        await findRecord(Hotel, { _id: hotel, isActive: true });
        return send(res, await list(Model, { hotel, isActive: true }, req));
    });

    router.get("/manage", authenticate, async (req, res) => {
        const hotel = objectId(req.query.hotel, "Hotel");
        if (!can(req.auth, permission, hotel)) requireAccess(req.auth, viewPermission, hotel);
        return send(res, await list(Model, { hotel }, req));
    });

    router.get("/:id", async (req, res) => {
        const record = await findRecord(Model, { _id: objectId(req.params.id), isActive: true });
        await findRecord(Hotel, { _id: record.hotel, isActive: true });
        return send(res, record);
    });

    router.post("/", authenticate, async (req, res) => {
        const input = fields(req.body, [...allowed, "hotel"]);
        const hotel = objectId(input.hotel, "Hotel");
        requireAccess(req.auth, permission, hotel);
        const record = await withHotel(hotel, async (_hotel, session) => {
            const [data] = await Model.create([input], { session });
            return { data };
        }, { activeOnly: true });
        return send(res, record, 201);
    });

    router.patch("/:id", authenticate, async (req, res) => {
        const id = objectId(req.params.id);
        const original = await findRecord(Model, { _id: id });
        requireAccess(req.auth, permission, original.hotel);
        const input = fields(req.body, allowed);
        const record = await withHotel(original.hotel, async (_hotel, session) => {
            const data = await findRecord(Model, { _id: id }, session);
            data.set(input);
            return { data: await data.save({ session }) };
        });
        return send(res, record);
    });

    return router;
}

export const roomTypeRouter = catalogRouter(RoomType, "rooms.manage",
    ["name", "description", "capacity", "nightlyRateMinor", "isActive"], "rooms.view");

export const serviceRouter = catalogRouter(Service, "services.manage",
    ["name", "description", "priceMinor", "isActive"]);
