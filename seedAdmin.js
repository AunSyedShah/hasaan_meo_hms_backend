import mongoose from "mongoose";
import { Role, Permission, User } from "./models/index.js";
import { adminPermission, hashPassword, permissionKeys, withAccessChange } from "./services/Access.js";
import { connectDB } from "./server.js";

const { ADMIN_EMAIL, ADMIN_PASSWORD, ADMIN_NAME = "Administrator", MONGODB_URI = "mongodb://127.0.0.1:27017/hms" } = process.env;
if (!ADMIN_EMAIL?.trim() || !ADMIN_PASSWORD) throw new Error("Set ADMIN_EMAIL and ADMIN_PASSWORD.");

try {
    await connectDB(MONGODB_URI);
    const hash = await hashPassword(ADMIN_PASSWORD);
    for (const key of permissionKeys) {
        await Permission.updateOne({ key }, { $setOnInsert: { key, name: key } }, { upsert: true });
    }
    const message = await withAccessChange(async session => {
        const permission = await Permission.findOne({ key: adminPermission }).session(session);
        let role = await Role.findOne({ permissions: permission._id }).session(session);
        if (!role) [role] = await Role.create([{ name: "Administrator", permissions: [permission._id] }], { session });

        const email = ADMIN_EMAIL.trim().toLowerCase();
        const user = await User.findOne({ email }).session(session);
        if (user) {
            if (!user.isActive || !user.roles.some(id => id.equals(role._id))) {
                throw new Error("An existing account has this email. Use a different bootstrap email.");
            }
            return "Administrator already exists.";
        }
        await User.create([{ fullName: ADMIN_NAME, email, passwordHash: hash, roles: [role._id] }], { session });
        return "Administrator created.";
    });
    console.log(message);
} finally {
    await mongoose.disconnect();
}
