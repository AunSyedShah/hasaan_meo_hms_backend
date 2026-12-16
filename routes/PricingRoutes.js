import { Router } from "express";
import { Hotel, RoomType } from "../models/index.js";
import { can, requireAccess } from "../services/Access.js";
import { fail, fields, findRecord, list, objectId, send } from "../services/Api.js";
import { recommendations } from "../services/Pricing.js";
import { withHotel } from "../services/Workflow.js";

let pricingRouter = Router();

pricingRouter.get("/recommendations", async (req, res) => {
    const hotelId = objectId(req.query.hotel, "Hotel");
    if (!can(req.auth, "reports.view", hotelId)) requireAccess(req.auth, "rooms.manage", hotelId);
    const hotel = await findRecord(Hotel, { _id: hotelId, isActive: true });
    const types = await list(RoomType, { hotel: hotelId, isActive: true }, req).select("+pricingApproval");
    return send(res, await recommendations(hotel, types));
});

pricingRouter.post("/recommendations/:roomType/approve", async (req, res) => {
    const input = fields(req.body, ["hotel", "currentRateMinor", "recommendedRateMinor"]);
    const hotelId = objectId(input.hotel, "Hotel");
    const roomType = objectId(req.params.roomType, "Room type");
    requireAccess(req.auth, "rooms.manage", hotelId);
    if (![input.currentRateMinor, input.recommendedRateMinor].every(rate => Number.isSafeInteger(rate) && rate >= 0)) {
        fail(400, "Provide both the current and recommended rates in minor units.");
    }

    const receipt = await withHotel(hotelId, async (hotel, session) => {
        const type = await RoomType.findOne({ _id: roomType, hotel: hotelId, isActive: true })
            .select("+pricingApproval").session(session);
        if (!type) fail(404, "Room type not found.");
        const now = new Date();
        const [preview] = await recommendations(hotel, [type], session, now);
        if (!preview.changePercent || preview.currentRateMinor !== input.currentRateMinor ||
            preview.recommendedRateMinor !== input.recommendedRateMinor) {
            fail(409, "The recommendation has changed or is no longer actionable. Refresh the pricing preview.");
        }
        type.nightlyRateMinor = preview.recommendedRateMinor;
        type.pricingApproval = {
            approvedAt: now, approvedBy: req.auth.user._id,
            previousRateMinor: preview.currentRateMinor, rateMinor: preview.recommendedRateMinor,
            reason: preview.reason
        };
        await type.save({ session });
        return { data: { roomType: type._id, currency: hotel.currency, ...type.pricingApproval.toObject() } };
    }, { activeOnly: true });

    return send(res, receipt);
});

export default pricingRouter;
