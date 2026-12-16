import { Router } from "express";
import { Feedback, Hotel, Invoice, Reservation, Room } from "../models/index.js";
import { requireAccess } from "../services/Access.js";
import { fail, findRecord, objectId, send } from "../services/Api.js";
import { hotelToday, stayDates } from "../services/Workflow.js";

let reportRouter = Router();
const dayLength = 86400000;

reportRouter.get("/", async (req, res) => {
    const hotelId = objectId(req.query.hotel, "Hotel");
    requireAccess(req.auth, "reports.view", hotelId);
    const hotel = await findRecord(Hotel, { _id: hotelId });
    const { checkInDate: from, checkOutDate: to } = stayDates({ checkInDate: req.query.from, checkOutDate: req.query.to });
    const days = (to - from) / dayLength;
    if (days > 366) fail(400, "Reports can cover at most 366 days.");
    const today = hotelToday(hotel);
    const historicalDates = Array.from({ length: 28 }, (_, index) =>
        new Date(+new Date(today) - (28 - index) * dayLength).toISOString().slice(0, 10));
    const firstObservedDate = new Date(Math.min(+from, +new Date(historicalDates[0])));
    const hotelReservationLookup = [
        { $lookup: { from: Reservation.collection.name, localField: "reservation", foreignField: "_id", as: "stay" } },
        { $match: { "stay.hotel": hotel._id } }
    ];

    const [rooms, stays, invoices, feedback] = await Promise.all([
        Room.countDocuments({ hotel: hotel._id }),
        Reservation.find({
            hotel: hotel._id,
            $or: [
                { status: "confirmed", checkInDate: { $lt: to }, checkOutDate: { $gt: from } },
                { status: { $in: ["checkedIn", "checkedOut"] }, checkedInAt: { $lt: new Date(+to + dayLength) },
                    $or: [{ checkedOutAt: { $exists: false } }, { checkedOutAt: { $gte: new Date(+firstObservedDate - dayLength) } }] }
            ]
        }).select("room status checkInDate checkOutDate checkedInAt checkedOutAt"),
        Invoice.aggregate([
            { $match: { issuedAt: { $gte: new Date(+from - dayLength), $lt: new Date(+to + dayLength) } } },
            ...hotelReservationLookup, { $project: { issuedAt: 1, lines: 1, taxes: 1 } }
        ]),
        Feedback.aggregate([
            { $match: { createdAt: { $gte: new Date(+from - dayLength), $lt: new Date(+to + dayLength) } } },
            ...hotelReservationLookup, { $project: { createdAt: 1, rating: 1 } }
        ])
    ]);

    const daily = new Map(Array.from({ length: days }, (_, index) => {
        const date = new Date(+from + index * dayLength).toISOString().slice(0, 10);
        return [date, { date, reservedRooms: 0, revenueMinor: 0 }];
    }));
    const occupancy = new Map([...historicalDates, ...daily.keys()].map(date => [date, new Set()]));
    for (const stay of stays) {
        if (stay.checkedInAt && stay.room) {
            const first = hotelToday(hotel, stay.checkedInAt);
            const checkout = stay.checkedOutAt ? hotelToday(hotel, stay.checkedOutAt) : null;
            for (const [date, occupiedRooms] of occupancy) {
                if (date >= first && (checkout ? date < checkout || date === first : date <= today)) {
                    occupiedRooms.add(String(stay.room));
                }
            }
        }
        if (stay.status === "confirmed" || stay.status === "checkedIn") {
            for (const row of daily.values()) {
                const date = new Date(row.date);
                if (row.date > today && date >= stay.checkInDate && date < stay.checkOutDate) row.reservedRooms++;
            }
        }
    }
    const serviceTotals = new Map();
    for (const invoice of invoices) {
        const row = daily.get(hotelToday(hotel, invoice.issuedAt));
        if (row) {
            for (const line of invoice.lines) {
                const amount = line.quantity * line.unitPriceMinor;
                row.revenueMinor += amount;
                if (line.type === "service") {
                    const service = serviceTotals.get(line.description) ?? { name: line.description, quantity: 0, revenueMinor: 0 };
                    service.quantity += line.quantity;
                    service.revenueMinor += amount;
                    serviceTotals.set(line.description, service);
                }
            }
            row.revenueMinor += invoice.taxes.reduce((total, tax) => total + tax.amountMinor, 0);
        }
    }
    const ratings = feedback.filter(item => daily.has(hotelToday(hotel, item.createdAt)));
    const weekdayOccupancy = Array(7).fill(0);
    for (const date of historicalDates) weekdayOccupancy[new Date(date).getUTCDay()] += occupancy.get(date).size;
    const rows = [...daily.values()].map(row => ({
        ...row,
        occupiedRooms: occupancy.get(row.date).size,
        estimatedDemand: row.date > today ?
            Math.max(row.reservedRooms, Math.round(weekdayOccupancy[new Date(row.date).getUTCDay()] / 4)) : null
    }));
    const occupiedRoomNights = rows.reduce((sum, row) => sum + row.occupiedRooms, 0);
    const elapsedRoomNights = rooms * rows.filter(row => row.date <= today).length;
    return send(res, {
        hotel: hotel._id, rooms, currency: hotel.currency,
        from: req.query.from, to: req.query.to, occupiedRoomNights,
        occupancyPercent: elapsedRoomNights ? Math.round(10000 * occupiedRoomNights / elapsedRoomNights) / 100 : 0,
        revenueMinor: rows.reduce((sum, row) => sum + row.revenueMinor, 0),
        feedbackCount: ratings.length,
        averageRating: ratings.length ? Math.round(100 * ratings.reduce((sum, item) => sum + item.rating, 0) / ratings.length) / 100 : null,
        serviceSales: [...serviceTotals.values()],
        daily: rows
    });
});

export default reportRouter;
