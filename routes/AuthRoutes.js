import { Router } from "express";
import mongoose from "mongoose";
import bcrypt from "bcryptjs";
import { User, GuestProfile } from "../models/index.js";
import { authenticateSession, createSession, hashPassword } from "../services/Access.js";
import { fail, fields, send } from "../services/Api.js";
import { changeTemporaryPassword } from "../services/PortalCredentials.js";

let authRouter = Router();

authRouter.post("/register", async (req, res) => {
    const { fullName, email, password, phone } = fields(req.body, ["fullName", "email", "password", "phone"]);
    if (typeof email !== "string" || !email.trim()) fail(400, "Email is required.");
    const passwordHash = await hashPassword(password);
    const result = await mongoose.connection.transaction(async session => {
        const [user] = await User.create([{ fullName, email, passwordHash, phone }], { session });
        const [guest] = await GuestProfile.create([{ user: user._id, fullName, email, phone }], { session });
        return { user, guest };
    });
    return send(res, { ...result, token: await createSession(result.user, req.app.locals.jwtSecret) }, 201);
});

authRouter.post("/login", async (req, res) => {
    const { email, identifier, password } = fields(req.body, ["email", "identifier", "password"]);
    const login = identifier ?? email;
    if (typeof login !== "string" || !login.trim() || typeof password !== "string" || Buffer.byteLength(password) > 72) {
        fail(400, "Sign-in identifier and password are required.");
    }
    const normalized = login.trim();
    const portalLogin = identifier !== undefined && /^LS-[A-F0-9]{16}$/i.test(normalized);
    const lookup = portalLogin ? { portalId: normalized.toUpperCase() } : { email: normalized.toLowerCase() };
    const user = await User.findOne({ ...lookup, isActive: true })
        .select("+email +passwordHash +sessionVersion +temporaryPasswordExpiresAt");
    if (!user?.passwordHash ||
        (user.temporaryPasswordExpiresAt && +user.temporaryPasswordExpiresAt <= Date.now()) ||
        !(await bcrypt.compare(password, user.passwordHash))) {
        fail(401, identifier === undefined ? "Invalid email or password." : "Invalid sign-in credentials.");
    }
    return send(res.set("Cache-Control", "no-store"), {
        user, token: await createSession(user, req.app.locals.jwtSecret),
        mustChangePassword: Boolean(user.temporaryPasswordExpiresAt)
    });
});

authRouter.post("/change-password", authenticateSession, async (req, res) => {
    const { newPassword } = fields(req.body, ["newPassword"]);
    return send(res.set("Cache-Control", "no-store"),
        await changeTemporaryPassword(req.auth, newPassword, req.app.locals.jwtSecret));
});

authRouter.post("/logout", authenticateSession, async (req, res) => {
    await req.auth.session.deleteOne();
    return send(res, "Logged out.");
});

authRouter.get("/me", authenticateSession, async (req, res) => {
    const { user, permissions, mustChangePassword } = req.auth;
    const isCustomer = !user.roles.length && Boolean(await GuestProfile.exists({ user: user._id, anonymizedAt: null }));
    return send(res.set("Cache-Control", "no-store"), { user, permissions: [...permissions], isCustomer, mustChangePassword });
});

export default authRouter;
