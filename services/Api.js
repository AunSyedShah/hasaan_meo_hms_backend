import mongoose from "mongoose";

export function fail(status, message, details) {
    throw Object.assign(new Error(message), { status, details });
}

export function objectId(value, label = "ID") {
    if (typeof value !== "string" || !mongoose.isObjectIdOrHexString(value)) {
        fail(400, label + " must be a valid ID.");
    }
    return value;
}

export function fields(body, allowed) {
    if (!body || typeof body !== "object" || Array.isArray(body)) {
        fail(400, "Send a JSON object.");
    }
    return Object.fromEntries(allowed.filter(key => Object.hasOwn(body, key)).map(key => [key, body[key]]));
}

export function send(res, data, status = 200) {
    return res.status(status).json({ message: data });
}

export async function findRecord(Model, filter, session = null) {
    const record = await Model.findOne(filter).session(session);
    if (!record) fail(404, Model.modelName + " not found.");
    return record;
}

export function page(req) {
    const number = Number(req.query.page ?? 1);
    const limit = Number(req.query.limit ?? 50);
    if (!Number.isSafeInteger(number) || number < 1 || number > 100000 ||
        !Number.isInteger(limit) || limit < 1 || limit > 100) {
        fail(400, "Use a positive page number and a limit from 1 to 100.");
    }
    return { skip: (number - 1) * limit, limit };
}

export function list(Model, filter, req) {
    return Model.find(filter, null, page(req)).sort({ createdAt: -1, _id: -1 });
}

export function apiError(error, _req, res, next) {
    if (res.headersSent) return next(error);
    if (error.name === "ValidationError" || error.name === "CastError") {
        return send(res, error.message, 400);
    }
    if (error.code === 11000) return send(res, "A record with those details already exists.", 409);
    if ((error.status >= 400 && error.status < 500) || [502, 503].includes(error.status)) {
        if (error.details) return res.status(error.status).json({ message: error.message, details: error.details });
        return send(res, error.type === "entity.parse.failed" ? "Invalid JSON." : error.message, error.status);
    }
    console.error(error);
    return send(res, "Internal server error.", 500);
}
