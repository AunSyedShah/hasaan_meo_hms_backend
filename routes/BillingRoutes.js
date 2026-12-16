import { Router } from "express";
import mongoose from "mongoose";
import { Feedback, GuestProfile, Invoice, Reservation } from "../models/index.js";
import { requireAccess } from "../services/Access.js";
import { fail, fields, findRecord, list, objectId, send } from "../services/Api.js";
import { myGuest, readableReservation } from "../services/Reservations.js";
import { emailInvoice, printableInvoice } from "../services/InvoiceDelivery.js";
import { lockGuestActivity } from "../services/Workflow.js";

export let invoiceRouter = Router();
export let feedbackRouter = Router();

invoiceRouter.get("/", async (req, res) => {
    if (req.query.reservation !== undefined) {
        const reservation = await readableReservation(req.auth, req.query.reservation, "billing.manage");
        return send(res, await list(Invoice, { reservation: reservation._id }, req));
    }
    const hotel = objectId(req.query.hotel, "Hotel");
    requireAccess(req.auth, "billing.manage", hotel);
    const reservations = await Reservation.find({ hotel, status: "checkedOut" }).distinct("_id");
    return send(res, await list(Invoice, { reservation: { $in: reservations } }, req));
});

invoiceRouter.get("/:id", async (req, res) => {
    const invoice = await findRecord(Invoice, { _id: objectId(req.params.id) });
    await readableReservation(req.auth, String(invoice.reservation), "billing.manage");
    return send(res, invoice);
});

invoiceRouter.get("/:id/print", async (req, res) => {
    const invoice = await findRecord(Invoice, { _id: objectId(req.params.id) });
    await readableReservation(req.auth, String(invoice.reservation), "billing.manage");
    return res.set("Cache-Control", "private, no-store").type("html").send(printableInvoice(invoice));
});

invoiceRouter.post("/:id/email", async (req, res) => {
    const invoice = await findRecord(Invoice, { _id: objectId(req.params.id) });
    const reservation = await readableReservation(req.auth, String(invoice.reservation), "billing.manage");
    const guest = await findRecord(GuestProfile, { _id: reservation.guest });
    await emailInvoice(invoice, guest.email);
    return send(res, "Invoice emailed.");
});

feedbackRouter.get("/", async (req, res) => {
    if (req.query.reservation !== undefined) {
        const reservation = await readableReservation(req.auth, req.query.reservation, "feedback.manage");
        return send(res, await list(Feedback, { reservation: reservation._id }, req));
    }
    const hotel = objectId(req.query.hotel, "Hotel");
    requireAccess(req.auth, "feedback.manage", hotel);
    const reservations = await Reservation.find({ hotel, status: "checkedOut" }).distinct("_id");
    return send(res, await list(Feedback, { reservation: { $in: reservations } }, req));
});

feedbackRouter.get("/:id", async (req, res) => {
    const feedback = await findRecord(Feedback, { _id: objectId(req.params.id) });
    await readableReservation(req.auth, String(feedback.reservation), "feedback.manage");
    return send(res, feedback);
});

feedbackRouter.post("/", async (req, res) => {
    const input = fields(req.body, ["reservation", "rating", "comments"]);
    const reservation = await readableReservation(req.auth, input.reservation, "feedback.manage");
    if (!(await myGuest(req.auth))?._id.equals(reservation.guest)) fail(403, "Only the guest can give feedback for this stay.");
    if (reservation.status !== "checkedOut") fail(409, "Feedback is available after check-out.");
    const feedback = await mongoose.connection.transaction(async session => {
        await lockGuestActivity(req.auth.user._id, reservation.guest, session);
        const [record] = await Feedback.create([input], { session });
        return record;
    });
    return send(res, feedback, 201);
});
