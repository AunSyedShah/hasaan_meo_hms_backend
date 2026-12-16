import { expect, test } from "bun:test";
import { calculateRate } from "../services/Pricing.js";

const now = new Date("2026-12-04T12:00:00Z");
const baseline = {
    eligibleRooms: 1, forecastRoomNights: 14, forecastOccupancyPercent: 100,
    historicalRoomNights: 14, historicalOccupancyPercent: 50
};

test("pricing raises strong-demand rates and discounts only with weak demand data", () => {
    expect(calculateRate(10005, baseline, null, now)).toEqual({
        currentRateMinor: 10005, recommendedRateMinor: 11006, changePercent: 10, reason: "highForecastDemand"
    });
    const low = { ...baseline, forecastRoomNights: 0, forecastOccupancyPercent: 0, historicalRoomNights: 2, historicalOccupancyPercent: 7 };
    expect(calculateRate(10000, low, null, now).recommendedRateMinor).toBe(9000);
    expect(calculateRate(10000, { ...low, historicalRoomNights: 0 }, null, now).reason).toBe("noDemandHistory");
    expect(calculateRate(10000, { ...low, historicalOccupancyPercent: 50 }, null, now).recommendedRateMinor).toBe(10000);
});

test("pricing keeps free and maximum rates valid and prevents repeat changes during the review interval", () => {
    expect(calculateRate(0, baseline, null, now).reason).toBe("rateLimit");
    expect(calculateRate(Number.MAX_SAFE_INTEGER, baseline, null, now).reason).toBe("rateLimit");
    expect(calculateRate(11000, baseline, now, now).reason).toBe("recentApproval");
    expect(calculateRate(11000, baseline, new Date("2026-11-27T12:00:00Z"), now).recommendedRateMinor).toBe(12100);
    expect(calculateRate(10000, { ...baseline, eligibleRooms: 0 }, null, now).reason).toBe("noBookableRooms");
});
