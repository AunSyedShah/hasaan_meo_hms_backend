import { Reservation, Room } from "../models/index.js";
import { hotelToday } from "./Workflow.js";

const millisecondsPerDay = 86400000;
const forecastDays = 14;
const historyDays = 28;
const reviewIntervalDays = 7;

function addDays(date, days) {
    return new Date(+date + millisecondsPerDay * days);
}

function clippedNights(start, end, from, to) {
    return Math.max(0, Math.min(+end, +to) - Math.max(+start, +from)) / millisecondsPerDay;
}

function percent(used, capacity) {
    return capacity ? Math.min(100, Math.round(100 * used / capacity)) : null;
}

export function calculateRate(currentRateMinor, metrics, lastApprovalAt, now) {
    let changePercent = 0;
    let reason = "balancedDemand";
    if (!metrics.eligibleRooms) {
        reason = "noBookableRooms";
    } else if (metrics.forecastRoomNights === 0 && metrics.historicalRoomNights === 0) {
        reason = "noDemandHistory";
    } else if (lastApprovalAt && +now - +lastApprovalAt < reviewIntervalDays * millisecondsPerDay) {
        reason = "recentApproval";
    } else if (metrics.forecastOccupancyPercent >= 75) {
        changePercent = 10;
        reason = "highForecastDemand";
    } else if (metrics.forecastOccupancyPercent <= 35 &&
        metrics.historicalOccupancyPercent <= 45 && metrics.historicalRoomNights > 0) {
        changePercent = -10;
        reason = "lowDemand";
    }

    const amount = (BigInt(currentRateMinor) * BigInt(100 + changePercent) + 50n) / 100n;
    if (amount > BigInt(Number.MAX_SAFE_INTEGER) || (changePercent && Number(amount) === currentRateMinor)) {
        reason = "rateLimit";
        changePercent = 0;
    }
    const recommendedRateMinor = changePercent ? Number(amount) : currentRateMinor;
    return { currentRateMinor, recommendedRateMinor, changePercent, reason };
}

export async function recommendations(hotel, roomTypes, session = null, now = new Date()) {
    const today = new Date(hotelToday(hotel, now));
    const forecastFrom = addDays(today, 1);
    const forecastTo = addDays(forecastFrom, forecastDays);
    const historyFrom = addDays(today, -historyDays);
    const roomTypeIds = roomTypes.map(type => type._id);
    const roomCounts = await Room.aggregate([
        { $match: { hotel: hotel._id, roomType: { $in: roomTypeIds }, status: { $ne: "maintenance" } } },
        { $group: { _id: "$roomType", count: { $sum: 1 } } }
    ]).session(session);
    const counts = new Map(roomCounts.map(row => [String(row._id), row.count]));
    const stays = await Reservation.find({
        hotel: hotel._id, roomType: { $in: roomTypeIds },
        $or: [
            { status: { $in: ["confirmed", "checkedIn"] }, checkInDate: { $lt: forecastTo }, checkOutDate: { $gt: forecastFrom } },
            { status: { $in: ["checkedIn", "checkedOut"] }, checkedInAt: { $lt: addDays(today, 1) },
                $or: [{ checkedOutAt: { $exists: false } }, { checkedOutAt: { $gte: addDays(historyFrom, -1) } }] }
        ]
    }).select("room roomType status checkInDate checkOutDate checkedInAt checkedOutAt").session(session);

    const stats = new Map(roomTypeIds.map(id => [String(id), { booked: 0, occupied: new Set(), weekdays: Array(7).fill(0) }]));
    for (const stay of stays) {
        const stat = stats.get(String(stay.roomType));
        if (stay.status === "confirmed" || stay.status === "checkedIn") {
            stat.booked += clippedNights(stay.checkInDate, stay.checkOutDate, forecastFrom, forecastTo);
        }
        if (stay.room && stay.checkedInAt) {
            const first = new Date(hotelToday(hotel, stay.checkedInAt));
            const checkout = stay.checkedOutAt ? new Date(hotelToday(hotel, stay.checkedOutAt)) : today;
            const end = +checkout === +first ? addDays(first, 1) : checkout;
            for (let day = new Date(Math.max(first, historyFrom)); day < today && day < end; day = addDays(day, 1)) {
                const key = stay.room + ":" + +day;
                if (stat.occupied.has(key)) continue;
                stat.occupied.add(key);
                stat.weekdays[day.getUTCDay()]++;
            }
        }
    }

    return roomTypes.map(type => {
        const stat = stats.get(String(type._id));
        const eligibleRooms = counts.get(String(type._id)) ?? 0;
        const weekdayForecast = stat.weekdays.reduce((total, count) => total + 2 * Math.round(count / 4), 0);
        const forecastRoomNights = Math.max(stat.booked, weekdayForecast);
        const metrics = {
            eligibleRooms,
            futureBookedRoomNights: stat.booked,
            forecastRoomNights,
            forecastOccupancyPercent: percent(forecastRoomNights, forecastDays * eligibleRooms),
            historicalRoomNights: stat.occupied.size,
            historicalOccupancyPercent: percent(stat.occupied.size, historyDays * eligibleRooms)
        };
        return {
            roomType: type._id, name: type.name, currency: hotel.currency,
            from: forecastFrom.toISOString().slice(0, 10), to: forecastTo.toISOString().slice(0, 10),
            ...metrics, ...calculateRate(type.nightlyRateMinor, metrics, type.pricingApproval?.approvedAt, now),
            lastApprovedAt: type.pricingApproval?.approvedAt ?? null
        };
    });
}
