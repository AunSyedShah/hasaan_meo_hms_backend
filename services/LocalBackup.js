import { createHash, randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import { mkdir, open, readFile, rename, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import mongoose from "mongoose";

const { EJSON } = mongoose.mongo.BSON;
const excludedData = new Set(["authsessions"]);

async function fileDigest(path) {
    const hash = createHash("sha256");
    for await (const chunk of createReadStream(path)) hash.update(chunk);
    return hash.digest("hex");
}

export async function backupDatabase(client, dbName, output) {
    const db = client.db(dbName);
    const root = resolve(output);
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    const name = dbName + "-" + stamp + "-" + randomUUID().slice(0, 8);
    const temporary = join(root, "." + name + ".partial");
    const destination = join(root, name);
    await mkdir(root, { recursive: true, mode: 0o700 });
    await mkdir(temporary, { mode: 0o700 });

    const session = client.startSession({ snapshot: true });
    try {
        const collections = await db.listCollections({ type: "collection" }).toArray();
        const manifest = { format: 1, sourceDatabase: dbName, createdAt: new Date(), collections: [] };
        for (const { name, options } of collections.filter(item => !item.name.startsWith("system."))) {
            const collection = db.collection(name);
            const indexes = (await collection.indexes()).filter(index => index.name !== "_id_");
            const file = manifest.collections.length + ".jsonl";
            const path = join(temporary, file);
            const handle = await open(path, "wx", 0o600);
            let count = 0;
            try {
                if (!excludedData.has(name)) {
                    for await (const document of collection.find({}, { session, promoteLongs: false })) {
                        await handle.writeFile(EJSON.stringify(document, { relaxed: false }) + "\n");
                        count++;
                    }
                }
            } finally {
                await handle.close();
            }
            manifest.collections.push({ name, options, file, indexes, count, sha256: await fileDigest(path) });
        }
        await writeFile(join(temporary, "manifest.json"), EJSON.stringify(manifest, { relaxed: true }), { flag: "wx", mode: 0o600 });
        await rename(temporary, destination);
        return { path: destination, manifest };
    } finally {
        await session.endSession();
    }
}

function checkedDestination(dbName, source) {
    if (!/^[A-Za-z0-9_-]{1,60}$/.test(dbName) ||
        [source, "admin", "config", "local"].some(name => name?.toLowerCase() === dbName.toLowerCase())) {
        throw new Error("Restore requires a separate, empty destination database.");
    }
}

async function inspectBackup(directory) {
    const manifest = EJSON.parse(await readFile(join(directory, "manifest.json"), "utf8"));
    if (manifest.format !== 1 || typeof manifest.sourceDatabase !== "string" || !Array.isArray(manifest.collections)) {
        throw new Error("Unsupported backup manifest.");
    }
    const names = new Set();
    for (const [index, entry] of manifest.collections.entries()) {
        if (typeof entry.name !== "string" || !entry.name || entry.name.startsWith("system.") ||
            names.has(entry.name) || entry.file !== index + ".jsonl" || !Array.isArray(entry.indexes) ||
            !Number.isSafeInteger(entry.count) || entry.count < 0) {
            throw new Error("Invalid backup collection metadata.");
        }
        names.add(entry.name);
        if (await fileDigest(join(directory, entry.file)) !== entry.sha256) {
            throw new Error("Backup integrity check failed for collection " + entry.name + ".");
        }
    }
    return manifest;
}

export async function restoreDatabase(client, sourceDirectory, dbName, connectedDatabase) {
    const directory = resolve(sourceDirectory);
    const manifest = await inspectBackup(directory);
    checkedDestination(dbName, manifest.sourceDatabase);
    checkedDestination(dbName, connectedDatabase);
    const db = client.db(dbName);
    if ((await db.listCollections().toArray()).length) throw new Error("Restore destination must be empty.");
    const marker = await db.createCollection("__hms_restore_in_progress");
    for (const entry of manifest.collections) {
        const collection = await db.createCollection(entry.name, entry.options);
        const lines = createInterface({ input: createReadStream(join(directory, entry.file)), crlfDelay: Infinity });
        let batch = [];
        let count = 0;
        for await (const line of lines) {
            batch.push(EJSON.parse(line, { relaxed: false }));
            count++;
            if (batch.length === 100) {
                await collection.insertMany(batch);
                batch = [];
            }
        }
        if (batch.length) await collection.insertMany(batch);
        if (count !== entry.count) throw new Error("Backup record count did not match for " + entry.name + ".");
        if (entry.indexes.length) {
            await collection.createIndexes(entry.indexes.map(({ v, ns, ...index }) => index));
        }
    }
    await marker.drop();
    return manifest;
}
