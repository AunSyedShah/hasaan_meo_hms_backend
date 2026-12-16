import { randomBytes } from "node:crypto";
import bcrypt from "bcryptjs";
import mongoose from "mongoose";
import AuthSession from "../models/AuthSession.js";
import { GuestProfile, User } from "../models/index.js";
import { createSession, hashPassword } from "./Access.js";
import { fail, findRecord } from "./Api.js";

export async function issuePortalCredentials(guestId, hotel, { reissue = false } = {}) {
    const temporaryPassword = randomBytes(15).toString("base64url");
    const passwordHash = await hashPassword(temporaryPassword);

    return mongoose.connection.transaction(async session => {
        const guest = await findRecord(GuestProfile, { _id: guestId, hotels: hotel, anonymizedAt: null }, session);
        const expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000);
        if (reissue) {
            if (!guest.user) fail(409, "This guest has no portal credentials to reissue.");
            const user = await User.findOne({
                _id: guest.user, isActive: true, portalId: { $type: "string" },
                temporaryPasswordExpiresAt: { $type: "date" }
            }).select("+portalId +sessionVersion +temporaryPasswordExpiresAt").session(session);
            if (!user) fail(409, "Credentials can only be reissued before the portal password is changed.");
            user.set({
                passwordHash, temporaryPasswordExpiresAt: expiresAt,
                sessionVersion: (user.sessionVersion ?? 0) + 1
            });
            await user.save({ session });
            await AuthSession.deleteMany({ user: user._id }, { session });
            return { guestId: guest._id, identifier: user.portalId, temporaryPassword, expiresAt };
        }

        if (guest.user) fail(409, "This guest profile is already linked to an account.");
        const identifier = "LS-" + randomBytes(8).toString("hex").toUpperCase();
        const [user] = await User.create([{
            fullName: guest.fullName, portalId: identifier, passwordHash, temporaryPasswordExpiresAt: expiresAt
        }], { session });
        guest.user = user._id;
        await guest.save({ session });
        return { guestId: guest._id, identifier, temporaryPassword, expiresAt };
    });
}

export async function changeTemporaryPassword(auth, newPassword, secret) {
    if (!auth.mustChangePassword) fail(409, "This session does not require a temporary password change.");
    const passwordHash = await hashPassword(newPassword);
    const userId = auth.user._id;
    const accountVersion = auth.session.accountVersion;

    return mongoose.connection.transaction(async session => {
        const now = new Date();
        const remainingSession = await AuthSession.findOneAndDelete({
            _id: auth.session._id, user: userId, scope: "password-change",
            expiresAt: { $gt: now }, accountVersion
        }, { session });
        if (!remainingSession) fail(401, "Invalid or expired session.");
        const user = await User.findOne({
            _id: userId, isActive: true, sessionVersion: accountVersion, temporaryPasswordExpiresAt: { $gt: now }
        }).select("+portalId +passwordHash +sessionVersion +temporaryPasswordExpiresAt").session(session);
        if (!user) fail(401, "Invalid or expired session.");
        if (await bcrypt.compare(newPassword, user.passwordHash)) {
            fail(400, "Choose a different password from the temporary password.");
        }
        user.set({ passwordHash, temporaryPasswordExpiresAt: undefined, sessionVersion: accountVersion + 1 });
        await user.save({ session });
        await AuthSession.deleteMany({ user: userId }, { session });
        return { user, token: await createSession(user, secret, session), mustChangePassword: false };
    });
}
