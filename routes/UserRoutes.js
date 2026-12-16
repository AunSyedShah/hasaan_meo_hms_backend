import { Router } from "express";
import { Hotel, Role, User } from "../models/index.js";
import { hashPassword, requireAdmin, withAccessChange } from "../services/Access.js";
import { fail, fields, list, objectId, send } from "../services/Api.js";

let userRouter = Router();
userRouter.use(requireAdmin);

async function checkRefs(Model, values, label, session) {
    if (!Array.isArray(values)) fail(400, label + " must be an array of IDs.");
    const ids = [...new Set(values.map(value => objectId(value, label).toLowerCase()))];
    if (await Model.countDocuments({ _id: { $in: ids } }).session(session) !== ids.length) fail(400, "Unknown " + label + ".");
    return ids;
}

async function accountFields(body) {
    const input = fields(body, ["fullName", "email", "phone", "roles", "hotels", "isActive", "password"]);
    if ("email" in input && (typeof input.email !== "string" || !input.email.trim())) fail(400, "Email is required.");
    if ("password" in input) {
        input.passwordHash = await hashPassword(input.password);
        delete input.password;
    }
    return input;
}

async function validateAccountRefs(input, session) {
    if ("roles" in input) input.roles = await checkRefs(Role, input.roles, "role", session);
    if ("hotels" in input) input.hotels = await checkRefs(Hotel, input.hotels, "hotel", session);
}

userRouter.get("/", async (req, res) => {
    return send(res, await list(User, {}, req).select("+email +phone"));
});

userRouter.post("/", async (req, res) => {
    const input = await accountFields(req.body);
    if (!input.email || !input.passwordHash) fail(400, "Email and password are required.");
    const user = await withAccessChange(async session => {
        await validateAccountRefs(input, session);
        const [created] = await User.create([input], { session });
        return created;
    });
    return send(res, user, 201);
});

userRouter.get("/:id", async (req, res) => {
    const user = await User.findById(objectId(req.params.id)).select("+email +phone");
    if (!user) fail(404, "User not found.");
    return send(res, user);
});

userRouter.patch("/:id", async (req, res) => {
    const id = objectId(req.params.id);
    const input = await accountFields(req.body);
    if (req.auth.user._id.equals(id) && ("roles" in input || "isActive" in input)) {
        fail(400, "Use another administrator to change your roles or active status.");
    }
    const user = await withAccessChange(async session => {
        const record = await User.findById(id).select("+email +phone +passwordHash +sessionVersion +anonymizedAt +portalId").session(session);
        if (!record) fail(404, "User not found.");
        if (record.anonymizedAt) fail(409, "An anonymized account cannot be modified.");
        if (record.portalId && ["email", "passwordHash", "roles", "hotels"].some(key => key in input)) {
            fail(409, "Portal login details and access cannot be changed through staff account editing.");
        }
        await validateAccountRefs(input, session);
        record.set(input);
        if ("passwordHash" in input || record.isModified("email") || record.isModified("isActive")) {
            record.sessionVersion = (record.sessionVersion ?? 0) + 1;
        }
        return record.save({ session });
    });
    return send(res, user);
});

export default userRouter;
