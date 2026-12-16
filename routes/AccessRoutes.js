import { Router } from "express";
import { Role, Permission, User } from "../models/index.js";
import { adminPermission, permissionKeys, requireAdmin, withAccessChange } from "../services/Access.js";
import { fail, fields, findRecord, list, objectId, send } from "../services/Api.js";

export let permissionRouter = Router();
export let roleRouter = Router();
permissionRouter.use(requireAdmin);
roleRouter.use(requireAdmin);

permissionRouter.get("/", async (req, res) => send(res, await list(Permission, {}, req)));
permissionRouter.get("/:id", async (req, res) => send(res, await findRecord(Permission, { _id: objectId(req.params.id) })));

permissionRouter.post("/", async (req, res) => {
    return send(res, await Permission.create(fields(req.body, ["key", "name", "description"])), 201);
});

permissionRouter.patch("/:id", async (req, res) => {
    const permission = await findRecord(Permission, { _id: objectId(req.params.id) });
    permission.set(fields(req.body, ["name", "description"]));
    return send(res, await permission.save());
});

permissionRouter.delete("/:id", async (req, res) => {
    const id = objectId(req.params.id);
    await withAccessChange(async session => {
        const permission = await findRecord(Permission, { _id: id }, session);
        if (permissionKeys.includes(permission.key) || await Role.exists({ permissions: permission._id }).session(session)) {
            fail(409, "This permission is in use.");
        }
        await permission.deleteOne({ session });
    });
    return send(res, "Permission removed.");
});

async function roleFields(body, session) {
    const input = fields(body, ["name", "description", "permissions"]);
    if ("permissions" in input) {
        if (!Array.isArray(input.permissions)) fail(400, "Permissions must be an array of IDs.");
        input.permissions = [...new Set(input.permissions.map(value => objectId(value, "Permission").toLowerCase()))];
        if (await Permission.countDocuments({ _id: { $in: input.permissions } }).session(session) !== input.permissions.length) {
            fail(400, "Unknown permission.");
        }
    }
    return input;
}

roleRouter.get("/", async (req, res) => send(res, await list(Role, {}, req).populate("permissions")));
roleRouter.get("/:id", async (req, res) => {
    const role = await findRecord(Role, { _id: objectId(req.params.id) });
    return send(res, await role.populate("permissions"));
});

roleRouter.post("/", async (req, res) => {
    const role = await withAccessChange(async session => {
        const [created] = await Role.create([await roleFields(req.body, session)], { session });
        return created;
    });
    return send(res, role, 201);
});

roleRouter.patch("/:id", async (req, res) => {
    const id = objectId(req.params.id);
    const role = await withAccessChange(async session => {
        const record = await findRecord(Role, { _id: id }, session);
        const input = await roleFields(req.body, session);
        if (input.permissions && req.auth.user.roles.some(item => item._id.equals(record._id))) {
            const admin = await Permission.findOne({ key: adminPermission }).session(session);
            if (record.permissions.some(id => id.equals(admin._id)) && !input.permissions.includes(String(admin._id))) {
                fail(400, "Use another administrator to remove your administrator permission.");
            }
        }
        record.set(input);
        return record.save({ session });
    });
    return send(res, role);
});

roleRouter.delete("/:id", async (req, res) => {
    const id = objectId(req.params.id);
    await withAccessChange(async session => {
        const role = await findRecord(Role, { _id: id }, session);
        if (await User.exists({ roles: role._id }).session(session)) fail(409, "This role is in use.");
        await role.deleteOne({ session });
    });
    return send(res, "Role removed.");
});
