import { Schema, model } from "mongoose";

let invoiceLineSchema = new Schema(
    {
        description: { type: String, required: true, trim: true },
        type: { type: String, enum: ["room", "service"], required: true },
        serviceRequest: { type: Schema.Types.ObjectId, ref: "ServiceRequest" },
        quantity: { type: Number, required: true, min: 1, validate: Number.isSafeInteger },
        unitPriceMinor: { type: Number, required: true, min: 0, validate: Number.isSafeInteger }
    },
    { _id: false }
);

let invoiceTaxSchema = new Schema(
    {
        name: { type: String, required: true, trim: true },
        ratePercent: { type: Number, required: true, min: 0, max: 100 },
        amountMinor: { type: Number, required: true, min: 0, validate: Number.isSafeInteger }
    },
    { _id: false }
);

let invoiceSchema = new Schema(
    {
        invoiceNumber: { type: String, required: true, trim: true, uppercase: true, unique: true },
        reservation: { type: Schema.Types.ObjectId, ref: "Reservation", required: true, unique: true },
        currency: { type: String, required: true, trim: true, uppercase: true, match: /^[A-Z]{3}$/ },
        issuedAt: { type: Date, default: Date.now, required: true },
        lines: {
            type: [invoiceLineSchema],
            required: true,
            validate: {
                validator(lines) {
                    return lines.length > 0;
                },
                message: "An invoice must have at least one charge."
            }
        },
        taxes: [invoiceTaxSchema]
    },
    {
        timestamps: true,
        toJSON: { virtuals: true }
    }
);

invoiceSchema.virtual("subtotalMinor").get(function () {
    return this.lines.reduce((subtotal, line) => subtotal + line.quantity * line.unitPriceMinor, 0);
});

invoiceSchema.virtual("totalMinor").get(function () {
    return this.taxes.reduce((total, tax) => total + tax.amountMinor, this.subtotalMinor);
});

let Invoice = model("Invoice", invoiceSchema);
export default Invoice;
