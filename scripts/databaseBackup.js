import mongoose from "mongoose";
import { backupDatabase, restoreDatabase } from "../services/LocalBackup.js";

const [command, ...args] = process.argv.slice(2);
const uri = process.env.MONGODB_URI ?? "mongodb://127.0.0.1:27017/hms?replicaSet=rs0";
const output = process.env.HMS_BACKUP_DIR ?? ".backups";
const client = new mongoose.mongo.MongoClient(uri, { serverSelectionTimeoutMS: 5000 });

try {
    if (!["save", "watch", "restore"].includes(command)) {
        throw new Error("Use save, watch [minutes], or restore <backup path> <empty database name>.");
    }
    await client.connect();
    const dbName = client.db().databaseName;
    if (command === "restore") {
        if (args.length !== 2) throw new Error("Pass the backup path and an empty destination database name.");
        const manifest = await restoreDatabase(client, args[0], args[1], dbName);
        console.log("Restored " + manifest.collections.length + " collections into " + args[1] + ".");
    } else if (command === "save") {
        console.log("Backup saved at " + (await backupDatabase(client, dbName, output)).path);
    } else {
        const minutes = Number(args[0] ?? 1440);
        if (!Number.isInteger(minutes) || minutes < 1 || minutes > 1440) {
            throw new Error("Backup interval must be a whole number from 1 to 1440 minutes.");
        }
        const controller = new AbortController();
        const stop = () => controller.abort();
        process.on("SIGINT", stop);
        process.on("SIGTERM", stop);
        try {
            while (!controller.signal.aborted) {
                try {
                    console.log("Backup saved at " + (await backupDatabase(client, dbName, output)).path);
                } catch (error) {
                    console.error("Scheduled backup failed:", error.message);
                    process.exitCode = 1;
                }
                if (!controller.signal.aborted) {
                    await new Promise(resolve => {
                        const finish = () => {
                            clearTimeout(timer);
                            controller.signal.removeEventListener("abort", finish);
                            resolve();
                        };
                        const timer = setTimeout(finish, minutes * 60000);
                        controller.signal.addEventListener("abort", finish, { once: true });
                    });
                }
            }
        } finally {
            process.off("SIGINT", stop);
            process.off("SIGTERM", stop);
        }
    }
} catch (error) {
    console.error(error.message);
    process.exitCode = 1;
} finally {
    await client.close();
}
