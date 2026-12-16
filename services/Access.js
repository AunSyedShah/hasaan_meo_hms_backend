import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import mongoose, { Types } from "mongoose";
import AuthSession from "../models/AuthSession.js";
import { Permission, User } from "../models/index.js";
import { fail } from "./Api.js";

export const adminPermission = "system.admin";
export const roomDirectoryPermissions = ["rooms.view", "rooms.manage", "reservations.manage", "housekeeping.manage", "maintenance.manage"];
export const permissionKeys = [
    adminPermission, "guests.manage", "rooms.view", "rooms.manage", "reservations.manage",
    "housekeeping.manage", "maintenance.manage", "services.manage",
    "billing.manage", "feedback.manage", "settings.manage", "reports.view"
];

export async function hashPassword(password) {
    if (typeof password !== "string" || password.length < 8 || Buffer.byteLength(password) > 72) {
        fail(400, "Password must have at least 8 characters and at most 72 bytes.");
    }
    return bcrypt.hash(password, 12);
}

export async function createSession(user, secret, mongoSession = null) {
    const pendingUntil = user.temporaryPasswordExpiresAt;
    const now = Date.now();
    if (pendingUntil && +pendingUntil <= now) fail(401, "Invalid sign-in credentials.");
    const expiresAt = new Date(pendingUntil ?
        Math.min(+pendingUntil, now + 15 * 60 * 1000) : now + 8 * 60 * 60 * 1000);
    const [session] = await AuthSession.create([{
        user: user._id, expiresAt, accountVersion: user.sessionVersion ?? 0,
        scope: pendingUntil ? "password-change" : "full"
    }], { session: mongoSession });
    return jwt.sign({ sid: String(session._id), exp: Math.floor(+session.expiresAt / 1000) }, secret,
        { algorithm: "HS256", subject: String(user._id) });
}

export async function readSession(token, secret) {
    let claims;
    try {
        claims = jwt.verify(token, secret, { algorithms: ["HS256"] });
    } catch {
        fail(401, "Invalid or expired session.");
    }
    if (typeof claims !== "object" || !Types.ObjectId.isValid(claims.sub) || !Types.ObjectId.isValid(claims.sid)) {
        fail(401, "Invalid session.");
    }
    const session = await AuthSession.findOne({ _id: claims.sid, user: claims.sub, expiresAt: { $gt: new Date() } });
    if (!session) fail(401, "Invalid or expired session.");
    const user = await User.findOne({ _id: session.user, isActive: true })
        .select("+sessionVersion +temporaryPasswordExpiresAt")
        .populate({ path: "roles", populate: { path: "permissions", select: "key" } });
    if (!user || (user.sessionVersion ?? 0) !== session.accountVersion) fail(401, "Account unavailable.");
    const mustChangePassword = session.scope === "password-change";
    const pendingUntil = user.temporaryPasswordExpiresAt;
    if (mustChangePassword !== Boolean(pendingUntil) || (pendingUntil && +pendingUntil <= Date.now())) {
        fail(401, "Invalid or expired session.");
    }
    const permissions = new Set(mustChangePassword ? [] :
        user.roles.flatMap(role => role.permissions.map(permission => permission.key)));
    return { user, permissions, session, mustChangePassword, expiresAt: new Date(claims.exp * 1000) };
}

async function authenticateRequest(req) {
    const token = /^Bearer (\S+)$/i.exec(req.get("Authorization") ?? "")?.[1];
    if (!token) fail(401, "A bearer token is required.");
    req.auth = await readSession(token, req.app.locals.jwtSecret);
    req.auth.token = token;
}

export async function authenticateSession(req, _res, next) {
    await authenticateRequest(req);
    next();
}

export async function authenticate(req, res, next) {
    await authenticateRequest(req);
    if (req.auth.mustChangePassword) {
        return res.status(403).json({
            message: "Change your temporary password before continuing.",
            code: "PASSWORD_CHANGE_REQUIRED"
        });
    }
    next();
}

export function can(auth, key, hotelId) {
    if (auth.permissions.has(adminPermission)) return true;
    return auth.permissions.has(key) && (hotelId === undefined || auth.user.hotels.some(hotel => hotel.equals(hotelId)));
}

export function requireAccess(auth, key, hotelId) {
    if (!can(auth, key, hotelId)) fail(403, "Permission denied.");
}

export function requireAdmin(req, _res, next) {
    requireAccess(req.auth, adminPermission);
    next();
}

export function withAccessChange(work) {
    return mongoose.connection.transaction(async session => {
        // Serialize reference changes with role and permission deletion.
        const lock = await Permission.updateOne({ key: adminPermission }, { $inc: { accessVersion: 1 } }, { session });
        if (!lock.matchedCount) fail(403, "Administrator access is unavailable.");
        return work(session);
    });
}
