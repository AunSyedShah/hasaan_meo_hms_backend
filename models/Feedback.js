import { Schema, model } from "mongoose";

let feedbackSchema = new Schema(
    {
        reservation: { type: Schema.Types.ObjectId, ref: "Reservation", required: true, unique: true },
        rating: { type: Number, required: true, min: 1, max: 5, validate: Number.isSafeInteger },
        comments: { type: String, trim: true }
    },
    {
        timestamps: true
    }
);

let Feedback = model("Feedback", feedbackSchema);
export default Feedback;
