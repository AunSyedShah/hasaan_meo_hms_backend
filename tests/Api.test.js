import { afterAll, beforeAll, expect, test } from "bun:test";
import { once } from "node:events";
import { appendFile, mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import mongoose from "mongoose";
import { createDeepSeek } from "@ai-sdk/deepseek";
import { createApp, connectDB } from "../server.js";
import { backupDatabase, restoreDatabase } from "../services/LocalBackup.js";
import { measureRequests } from "../services/LoadCheck.js";

const password = "test-password-123";
const secret = "a-long-secret-for-local-integration-tests-only";
const hotelData = {
    name: "LuxuryStay", timeZone: "Asia/Karachi", currency: "PKR",
    address: { line1: "Main Road", city: "Lahore", country: "Pakistan" }
};

let database, mongo, app, server, base, admin, staff, guest, secondGuest, hotel, otherHotel, roomType, room, service, staffAccount, staffRole;

function sseReader(stream, controller) {
    const reader = stream.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    return {
        async event(type) {
            const timer = setTimeout(() => controller.abort(), 5000);
            try {
                while (true) {
                    const end = buffer.indexOf("\n\n");
                    if (end < 0) {
                        const chunk = await reader.read();
                        if (chunk.done) throw new Error("SSE stream ended before " + type + ".");
                        buffer += decoder.decode(chunk.value, { stream: true });
                        continue;
                    }
                    const frame = buffer.slice(0, end).split("\n");
                    buffer = buffer.slice(end + 2);
                    if (frame.includes("event: " + type)) {
                        return JSON.parse(frame.find(line => line.startsWith("data: ")).slice(6));
                    }
                }
            } finally {
                clearTimeout(timer);
            }
        },
        async close() {
            controller.abort();
            await reader.cancel().catch(() => {});
        }
    };
}

async function freePort() {
    const server = createServer().listen(0, "127.0.0.1");
    await once(server, "listening");
    const { port } = server.address();
    await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    return port;
}

async function waitFor(check, timeout = 25000) {
    const deadline = Date.now() + timeout;
    let lastError;
    while (Date.now() < deadline) {
        try {
            if (await check()) return;
        } catch (error) {
            lastError = error;
        }
        await Bun.sleep(200);
    }
    throw new Error("Timed out waiting for MongoDB.", { cause: lastError });
}

async function testMongo() {
    const port = await freePort();
    database = await mkdtemp(join(tmpdir(), "hms-api-test-"));
    const log = join(database, "mongod.log");
    mongo = Bun.spawn([process.env.MONGOD_BIN ?? "mongod", "--dbpath", database, "--port", String(port),
        "--bind_ip", "127.0.0.1", "--replSet", "hmsTest", "--logpath", log], { stdout: "ignore", stderr: "ignore" });
    const url = "mongodb://127.0.0.1:" + port;
    const client = new mongoose.mongo.MongoClient(url + "/admin?directConnection=true",
        { serverSelectionTimeoutMS: 500 });
    try {
        await waitFor(async () => {
            if (mongo.exitCode !== null) throw new Error("mongod exited.");
            const init = Bun.spawnSync([
                process.env.MONGOSH_BIN ?? "mongosh", url + "/admin?directConnection=true&serverSelectionTimeoutMS=1000",
                "--quiet", "--norc", "--eval",
                'rs.initiate({_id: "hmsTest", members: [{_id: 0, host: "127.0.0.1:' + port + '"}]})'
            ], { stdout: "pipe", stderr: "pipe" });
            if (init.exitCode !== 0) throw new Error(init.stderr.toString());
            return true;
        }, 10000);
        await waitFor(async () => (await client.db().command({ hello: 1 })).isWritablePrimary);
    } catch (error) {
        console.error((await readFile(log, "utf8").catch(() => "")).split("\n").slice(-12).join("\n"));
        throw error;
    } finally {
        await client.close();
    }
    return url + "/hms_test?replicaSet=hmsTest";
}

async function api(path, { method = "GET", token, body, status = 200 } = {}) {
    const response = await fetch(base + path, {
        method, headers: {
            ...(token && { Authorization: "Bearer " + token }),
            ...(body !== undefined && { "Content-Type": "application/json" })
        },
        body: body === undefined ? undefined : JSON.stringify(body)
    });
    const { message } = await response.json();
    if (status !== undefined && response.status !== status) {
        throw new Error(method + " " + path + " expected " + status + ", received " +
            response.status + ": " + JSON.stringify(message));
    }
    return message;
}

const post = (path, body, token, status = 201) => api(path, { method: "POST", token, body, status });
const patch = (path, body, token, status = 200) => api(path, { method: "PATCH", token, body, status });

function stayDate(offset) {
    const parts = new Intl.DateTimeFormat("en", {
        timeZone: hotelData.timeZone, year: "numeric", month: "2-digit", day: "2-digit"
    }).formatToParts(new Date());
    const today = ["year", "month", "day"].map(type => parts.find(part => part.type === type).value).join("-");
    return new Date(+new Date(today) + 86400000 * offset).toISOString().slice(0, 10);
}

beforeAll(async () => {
    const uri = await testMongo();
    await connectDB(uri);
    for (const message of ["Administrator created.", "Administrator already exists."]) {
        const seed = Bun.spawn([process.execPath, "run", "seedAdmin.js"], {
            env: { ...process.env, MONGODB_URI: uri, ADMIN_EMAIL: "admin@example.test", ADMIN_PASSWORD: password },
            stdout: "pipe", stderr: "pipe"
        });
        const [code, output, error] = await Promise.all([seed.exited, new Response(seed.stdout).text(), new Response(seed.stderr).text()]);
        if (code !== 0 || !output.includes(message)) throw new Error("Admin setup failed: " + output + error);
    }

    app = createApp(secret);
    server = app.listen(0, "127.0.0.1");
    await once(server, "listening");
    base = "http://127.0.0.1:" + server.address().port + "/api";
    const adminLogin = await post("/auth/login", { email: "admin@example.test", password }, undefined, 200);
    admin = adminLogin.token;
    hotel = await post("/hotels", { ...hotelData, code: "LHR" }, admin);
    otherHotel = await post("/hotels", { ...hotelData, code: "ISB" }, admin);
    const permissions = await api("/permissions", { token: admin });
    staffRole = await post("/roles", { name: "Hotel team", permissions: permissions.filter(item => item.key !== "system.admin").map(item => item._id) }, admin);
    staffAccount = await post("/users", { fullName: "Hotel Staff", email: "staff@example.test", password,
        roles: [staffRole._id], hotels: [hotel._id] }, admin);
    staff = (await post("/auth/login", { email: "staff@example.test", password }, undefined, 200)).token;
    guest = await post("/auth/register", { fullName: "Guest One", email: "guest@example.test", password, roles: adminLogin.user.roles });
    secondGuest = await post("/auth/register", { fullName: "Guest Two", email: "otherguest@example.test", password });
    roomType = await post("/room-types", { hotel: hotel._id, name: "Suite", capacity: 2, nightlyRateMinor: 10000 }, staff);
    room = await post("/rooms", { hotel: hotel._id, roomType: roomType._id, number: "101" }, staff);
    service = await post("/services", { hotel: hotel._id, name: "Laundry", priceMinor: 400 }, staff);
}, 60000);

afterAll(async () => {
    if (server) {
        server.closeAllConnections();
        await new Promise(resolve => server.close(resolve));
    }
    await mongoose.disconnect();
    if (mongo) {
        mongo.kill();
        await mongo.exited;
    }
    if (database && dirname(resolve(database)) === resolve(tmpdir()) && basename(database).startsWith("hms-api-test-")) {
        await rm(database, { recursive: true, force: true, maxRetries: 3 });
    }
}, 15000);

test("authentication, dynamic permissions, hotel scoping, and invalid input", async () => {
    expect(guest.user.roles).toEqual([]);
    expect(guest.user.passwordHash).toBeUndefined();
    await api("/users", { status: 401 });
    await api("/users", { token: guest.token, status: 403 });
    expect(await api("/users", { token: admin })).toHaveLength(4);
    expect((await api("/auth/me", { token: guest.token })).isCustomer).toBe(true);
    expect((await api("/auth/me", { token: staff })).isCustomer).toBe(false);
    expect((await api("/auth/me", { token: admin })).isCustomer).toBe(false);
    await post("/users", { fullName: "Unassigned staff", email: "unassigned@example.test", password }, admin);
    const unassigned = await post("/auth/login", { email: "unassigned@example.test", password }, undefined, 200);
    expect((await api("/auth/me", { token: unassigned.token })).isCustomer).toBe(false);
    await post("/auth/login", { email: "staff@example.test", password: "wrong" }, undefined, 401);
    await post("/auth/register", { fullName: "Duplicate", email: "GUEST@example.test", password }, undefined, 409);
    const permission = await post("/permissions", { key: "custom.audit", name: "Audit" }, admin);
    const role = await post("/roles", { name: "Custom role", permissions: [permission._id] }, admin);
    await post("/roles", { name: "CUSTOM ROLE" }, admin, 409);
    expect((await api("/roles/" + role._id, { token: admin })).permissions[0].key).toBe("custom.audit");
    await api("/permissions/" + permission._id, { method: "DELETE", token: admin, status: 409 });
    await api("/roles/" + role._id, { method: "DELETE", token: admin });
    await api("/permissions/" + permission._id, { method: "DELETE", token: admin });
    expect(await api("/hotels")).toHaveLength(2);
    await post("/rooms", { hotel: otherHotel._id, roomType: roomType._id, number: "101" }, staff, 403);
    await post("/rooms", { hotel: otherHotel._id, roomType: roomType._id, number: "101" }, admin, 404);
    await post("/rooms", { hotel: hotel._id, roomType: roomType._id, number: "101" }, staff, 409);
    await api("/rooms?hotel=" + otherHotel._id, { token: staff, status: 403 });
    const originalRole = await api("/roles/" + staffRole._id, { token: admin });
    const permissions = originalRole.permissions.map(item => item._id);
    const withoutRooms = originalRole.permissions.filter(item => !item.key.startsWith("rooms.")).map(item => item._id);
    await patch("/roles/" + staffRole._id, { permissions: withoutRooms }, admin);
    await api("/rooms?hotel=" + hotel._id, { token: staff, status: 403 });
    await api("/hotels/workspace", { token: guest.token, status: 403 });
    expect((await api("/hotels/workspace", { token: staff })).map(item => item._id)).toEqual([hotel._id]);
    expect(await api("/hotels/workspace", { token: admin })).toHaveLength(2);
    await api("/hotels/" + otherHotel._id + "/room-directory", { token: staff, status: 403 });
    expect((await api("/hotels/" + hotel._id + "/room-directory", { token: staff }))[0].number).toBe("101");
    const directory = await api("/hotels/" + hotel._id + "/staff-directory", { token: staff });
    expect(directory[0].fullName).toBe("Hotel Staff");
    expect(directory[0].email).toBeUndefined();
    await api("/hotels/" + hotel._id + "/guest-directory", { token: guest.token, status: 403 });
    const viewRooms = originalRole.permissions.find(item => item.key === "rooms.view")._id;
    await patch("/roles/" + staffRole._id, { permissions: [...withoutRooms, viewRooms] }, admin);
    expect(await api("/rooms?hotel=" + hotel._id, { token: staff })).toHaveLength(1);
    expect(await api("/room-types/manage?hotel=" + hotel._id, { token: staff })).toHaveLength(1);
    await patch("/rooms/" + room._id, { floor: "1" }, staff, 403);
    await patch("/roles/" + staffRole._id, { permissions }, admin);
    expect(await api("/rooms?hotel=" + hotel._id, { token: staff })).toHaveLength(1);
    const overridden = await patch("/rooms/" + room._id, { nightlyRateOverrideMinor: 12500 }, staff);
    expect(overridden.nightlyRateOverrideMinor).toBe(12500);
    const restored = await patch("/rooms/" + room._id, { nightlyRateOverrideMinor: null }, staff);
    expect(restored.nightlyRateOverrideMinor).toBeUndefined();
    await api("/rooms/not-an-id", { token: staff, status: 400 });
    await api("/room-types?hotel=" + hotel._id + "&limit=101", { status: 400 });
    expect((await api("/room-types?hotel=" + hotel._id))[0].name).toBe("Suite");
    expect((await api("/services?hotel=" + hotel._id))[0].name).toBe("Laundry");
    await api("/guests/" + guest.guest._id, { token: secondGuest.token, status: 404 });
    const profile = await patch("/guests/" + guest.guest._id,
        { preferences: ["Quiet room"], dataProcessingConsent: true, user: secondGuest.user._id }, guest.token);
    expect(profile.user).toBe(guest.user._id);
    expect(profile.dataProcessingConsentAt).toBeTruthy();
    const result = await post("/auth/login", { email: "guest@example.test", password }, undefined, 200);
    await post("/auth/logout", undefined, result.token, 200);
    await api("/auth/me", { token: result.token, status: 401 });
    const invalidJson = await fetch(base + "/auth/login", {
        method: "POST", headers: { "Content-Type": "application/json" }, body: "{"
    });
    expect(invalidJson.status).toBe(400);
    await invalidJson.text();
});

test("concurrent guest and staff bookings, holds, cancellation, and same-day turnover", async () => {
    const dates = { checkInDate: stayDate(5), checkOutDate: stayDate(7) };
    const booking = { ...dates, hotel: hotel._id, roomType: roomType._id, guestCount: 2 };
    const availability = "/rooms/availability?" + new URLSearchParams({
        ...dates, hotel: hotel._id, roomType: roomType._id
    });
    expect((await api(availability)).available).toBe(1);
    await post("/reservations", { ...booking, room: room._id }, guest.token, 403);
    await post("/reservations", { ...booking, guestCount: 3 }, guest.token, 400);
    await post("/reservations", { ...booking, checkOutDate: booking.checkInDate }, guest.token, 400);
    const walkIn = await post("/guests", { hotel: hotel._id, fullName: "Walk-in" }, staff);
    const results = await Promise.all([
        [guest.token, booking],
        [staff, { ...booking, guest: walkIn._id, room: room._id }]
    ].map(async ([token, body]) => {
        const response = await fetch(base + "/reservations", { method: "POST",
            headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" }, body: JSON.stringify(body) });
        return { status: response.status, data: (await response.json()).message };
    }));
    expect(results.map(item => item.status).sort()).toEqual([201, 409]);
    const reservation = results.find(item => item.status === 201).data;
    expect(reservation.heldRoom).toBeUndefined();
    expect((await api(availability)).available).toBe(0);
    await api("/reservations/" + reservation._id, { token: secondGuest.token, status: 404 });
    await post("/reservations/" + reservation._id + "/check-in", {}, staff, 409);
    expect((await post("/reservations/" + reservation._id + "/cancel", undefined, staff, 200)).status).toBe("cancelled");
    expect((await api(availability)).available).toBe(1);

    const explicit = await post("/reservations", { ...booking, guest: walkIn._id, room: room._id }, staff);
    expect(explicit.source).toBe("staff");
    const bookingDirectory = await api("/reservations/service-stays?hotel=" + hotel._id, { token: staff });
    expect(bookingDirectory[0].confirmationCode).toBe(explicit.confirmationCode);
    expect(bookingDirectory[0].guest).toBeUndefined();
    await api("/reservations/service-stays?hotel=" + hotel._id, { token: secondGuest.token, status: 403 });
    const turnover = await post("/reservations", { ...booking, checkInDate: dates.checkOutDate,
        checkOutDate: stayDate(8) }, secondGuest.token);
    expect(turnover.room).toBeUndefined();
    const assigned = await patch("/reservations/" + turnover._id, { room: room._id }, staff);
    expect(assigned.room).toBe(room._id);
    await post("/reservations/" + explicit._id + "/cancel", undefined, staff, 200);
    await post("/reservations/" + turnover._id + "/cancel", undefined, secondGuest.token, 200);
}, 15000);

test("live notifications, room lifecycle, service billing, feedback, and reporting", async () => {
    const controller = new AbortController();
    const roomController = new AbortController();
    const hotelStream = "/notifications/stream?hotel=" + hotel._id;
    await api(hotelStream, { token: guest.token, status: 403 });
    await api("/notifications/stream?hotel=" + otherHotel._id, { token: staff, status: 403 });
    const roomStream = sseReader(await fetch(base + hotelStream, {
        headers: { Authorization: "Bearer " + staff }, signal: roomController.signal
    }), roomController);
    const stream = await fetch(base + "/notifications/stream", {
        headers: { Authorization: "Bearer " + guest.token }, signal: controller.signal
    });
    expect(stream.headers.get("content-type")).toContain("text/event-stream");
    const reader = stream.body.getReader();
    try {
        expect(await roomStream.event("rooms.sync")).toEqual({ hotel: hotel._id });
        const setting = await api("/hotels/" + hotel._id + "/settings", {
            method: "PUT", token: staff, body: { taxes: [{ name: "Sales tax", ratePercent: 10 }] }
        });
        expect(setting.taxes[0].ratePercent).toBe(10);
        const quoteQuery = "/rooms/availability/quote?" + new URLSearchParams({ hotel: hotel._id, roomType: roomType._id,
            checkInDate: stayDate(0), checkOutDate: stayDate(2), guestCount: 1 });
        expect(await api(quoteQuery)).toMatchObject({ hotelName: hotel.name, roomTypeName: roomType.name,
            currency: hotel.currency, nights: 2, subtotalMinor: 20000, taxes: [{ name: "Sales tax", amountMinor: 2000 }], totalMinor: 22000 });
        const reservation = await post("/reservations", { hotel: hotel._id, roomType: roomType._id,
            checkInDate: stayDate(0), checkOutDate: stayDate(1), guestCount: 1 }, guest.token);
        await api(quoteQuery, { status: 409 });
        const decoder = new TextDecoder();
        let received = "";
        while (!received.includes("reservation.created")) {
            const chunk = await Promise.race([reader.read(), Bun.sleep(3000).then(() => { throw new Error("No live notification."); })]);
            expect(chunk.done).toBe(false);
            received += decoder.decode(chunk.value, { stream: true });
        }
        expect(received).toContain(reservation._id);
        const notifications = await api("/notifications?unread=true", { token: guest.token });
        const notice = notifications.find(item => item.reservation === reservation._id);
        expect(notice.type).toBe("reservation.created");
        await patch("/notifications/" + notice._id + "/read", undefined, secondGuest.token, 404);
        expect((await patch("/notifications/" + notice._id + "/read", undefined, guest.token)).readAt).toBeTruthy();

        await post("/reservations/" + reservation._id + "/check-in", {}, guest.token, 403);
        const checkedIn = await post("/reservations/" + reservation._id + "/check-in", { keysIssued: 2 }, staff, 200);
        expect(checkedIn.room).toBe(room._id);
        expect(checkedIn.keysIssued).toBe(2);
        expect(checkedIn.keyBatch.mode).toBe("simulated");
        expect(checkedIn.keyBatch.reference).toBeTruthy();
        const firstRoomEvent = await roomStream.event("room.status");
        expect(firstRoomEvent).toMatchObject({ room: room._id, previousStatus: "available", status: "occupied" });
        const repeatedCheckin = await post("/reservations/" + reservation._id + "/check-in", {}, staff, 200);
        expect(repeatedCheckin.keyBatch.reference).toBe(checkedIn.keyBatch.reference);
        expect((await api("/rooms/" + room._id, { token: staff })).status).toBe("occupied");

        const maintenance = await post("/maintenance", { room: room._id, title: "Tap", description: "Tap is leaking" }, guest.token);
        expect(await api("/maintenance/" + maintenance._id, { token: staff })).toMatchObject({ hotel: hotel._id, room: room._id });
        await api("/maintenance/" + maintenance._id, { token: secondGuest.token, status: 404 });
        const resolved = await patch("/maintenance/" + maintenance._id, { status: "resolved", resolutionNotes: "Repaired" }, staff);
        expect(resolved.resolvedAt).toBeTruthy();
        const requestedFor = new Date(Date.now() + 3600000).toISOString();
        const extra = await post("/service-requests", { reservation: reservation._id, service: service._id, quantity: 2,
            unitPriceMinor: 1, requestedFor }, guest.token);
        expect(extra.requestedFor).toBe(requestedFor);
        expect(extra.unitPriceMinor).toBe(400);
        const rescheduledFor = new Date(Date.now() + 7200000).toISOString();
        expect((await patch("/service-requests/" + extra._id, { requestedFor: rescheduledFor }, staff)).requestedFor).toBe(rescheduledFor);
        expect((await api("/service-requests/" + extra._id, { token: guest.token })).requestedFor).toBe(rescheduledFor);
        expect(await api("/notifications?unread=true", { token: guest.token })).toContainEqual(expect.objectContaining({
            type: "service.updated", reservation: reservation._id
        }));
        await patch("/services/" + service._id, { name: "Laundry Plus", priceMinor: 700 }, staff);
        const blockedCheckout = await fetch(base + "/reservations/" + reservation._id + "/check-out", {
            method: "POST", headers: { Authorization: "Bearer " + staff }
        });
        expect(blockedCheckout.status).toBe(409);
        expect(await blockedCheckout.json()).toEqual({
            message: "Complete or cancel outstanding service requests before check-out.",
            details: { code: "outstanding_service_requests", requests: [
                { id: extra._id, name: "Laundry", status: "requested" }
            ] }
        });
        expect((await api("/rooms/" + room._id, { token: staff })).status).toBe("occupied");
        expect((await api("/reservations/" + reservation._id, { token: staff })).keyBatch.revokedAt).toBeUndefined();
        await patch("/service-requests/" + extra._id, { status: "completed" }, staff);
        const checkout = "/reservations/" + reservation._id + "/check-out";
        const [first, second] = await Promise.all([post(checkout, undefined, staff, 200), post(checkout, undefined, staff, 200)]);
        expect(first.invoice._id).toBe(second.invoice._id);
        expect(first.invoice.totalMinor).toBe(11880);
        expect(first.invoice.lines[1].description).toBe("Laundry");
        expect(first.reservation.status).toBe("checkedOut");
        expect(first.reservation.keyBatch.revokedAt).toBeTruthy();
        expect(second.reservation.keyBatch).toEqual(first.reservation.keyBatch);
        const secondRoomEvent = await roomStream.event("room.status");
        expect(secondRoomEvent).toMatchObject({ room: room._id, previousStatus: "occupied", status: "cleaning" });
        expect(secondRoomEvent.revision).toBeGreaterThan(firstRoomEvent.revision);
        expect((await api("/invoices/" + first.invoice._id, { token: guest.token })).subtotalMinor).toBe(10800);
        await api("/invoices/" + first.invoice._id, { token: secondGuest.token, status: 404 });
        const printed = await fetch(base + "/invoices/" + first.invoice._id + "/print", {
            headers: { Authorization: "Bearer " + guest.token }
        });
        expect(printed.status).toBe(200);
        expect(printed.headers.get("content-type")).toContain("text/html");
        expect(await printed.text()).toContain("Sales tax");

        const previous = Object.fromEntries(["INVOICE_MAIL_URL", "INVOICE_MAIL_TOKEN"].map(key => [key, process.env[key]]));
        let delivered;
        const mail = Bun.serve({ port: 0, hostname: "127.0.0.1", async fetch(request) {
            if (request.headers.get("Authorization") !== "Bearer fake-adapter-key") return new Response(null, { status: 401 });
            delivered = await request.json();
            return new Response(null, { status: 204 });
        } });
        try {
            process.env.INVOICE_MAIL_URL = mail.url.href;
            process.env.INVOICE_MAIL_TOKEN = "fake-adapter-key";
            await post("/invoices/" + first.invoice._id + "/email", undefined, secondGuest.token, 404);
            expect(delivered).toBeUndefined();
            await post("/invoices/" + first.invoice._id + "/email", { to: "override@example.test" }, guest.token, 200);
            expect(delivered.to).toBe("guest@example.test");
            expect(delivered.subject).toContain(first.invoice.invoiceNumber);
            expect(delivered.text).toContain("Laundry");
        } finally {
            mail.stop(true);
            for (const [key, value] of Object.entries(previous)) {
                if (value === undefined) delete process.env[key];
                else process.env[key] = value;
            }
        }

        const tasks = await api("/housekeeping?hotel=" + hotel._id, { token: staff });
        expect(tasks).toHaveLength(1);
        expect((await api("/rooms/" + room._id, { token: staff })).status).toBe("cleaning");
        await patch("/housekeeping/" + tasks[0]._id, { status: "completed" }, staff);
        expect((await api("/rooms/" + room._id, { token: staff })).status).toBe("available");
        expect(await roomStream.event("room.status")).toMatchObject({ previousStatus: "cleaning", status: "available" });
        await patch("/rooms/" + room._id, { status: "maintenance" }, staff);
        expect(await roomStream.event("room.status")).toMatchObject({ previousStatus: "available", status: "maintenance" });
        await patch("/rooms/" + room._id, { status: "available" }, staff);

        const feedback = await post("/feedback", { reservation: reservation._id, rating: 5, comments: "Good" }, guest.token);
        expect(feedback.rating).toBe(5);
        await post("/feedback", { reservation: reservation._id, rating: 5 }, guest.token, 409);
        await api("/feedback/" + feedback._id, { token: secondGuest.token, status: 404 });
        const report = "/reports?" + new URLSearchParams({ hotel: hotel._id, from: stayDate(0), to: stayDate(2) });
        await api(report, { token: guest.token, status: 403 });
        const metrics = await api(report, { token: staff });
        expect(metrics.revenueMinor).toBe(first.invoice.totalMinor);
        expect(metrics.averageRating).toBe(5);
        expect(metrics.occupiedRoomNights).toBe(1);
        expect(metrics.serviceSales).toEqual([{ name: "Laundry", quantity: 2, revenueMinor: 800 }]);
        expect(metrics.daily[1].estimatedDemand).toBe(0);
    } finally {
        await roomStream.close();
        controller.abort();
        await reader.cancel().catch(() => {});
    }
}, 20000);

test("staff availability lists bookable room IDs and scopes edit exclusions", async () => {
    const dates = { checkInDate: stayDate(10), checkOutDate: stayDate(12) };
    const booking = { ...dates, hotel: hotel._id, roomType: roomType._id, guestCount: 1 };
    const query = "/rooms/availability?" + new URLSearchParams({
        ...dates, hotel: hotel._id, roomType: roomType._id
    });
    const anonymous = await api(query);
    expect(anonymous).toEqual({ hotel: hotel._id, roomType: roomType._id, available: 1 });
    await api(query + "&includeRooms=true", { status: 401 });
    await api(query + "&includeRooms=true", { token: guest.token, status: 403 });
    const eligible = await api(query + "&includeRooms=true", { token: staff });
    expect(eligible.rooms).toEqual([{ _id: room._id, number: room.number }]);

    const stay = await post("/reservations", booking, guest.token);
    try {
        expect((await api(query + "&includeRooms=true", { token: staff })).rooms).toEqual([]);
        const exclude = "&excludeReservation=" + stay._id;
        await api(query + exclude, { status: 401 });
        const forEdit = await api(query + "&includeRooms=true" + exclude, { token: staff });
        expect(forEdit.rooms).toEqual([{ _id: room._id, number: room.number }]);
        expect(forEdit.available).toBe(1);
        const alternateType = await post("/room-types", {
            hotel: hotel._id, name: "Other availability type", capacity: 1, nightlyRateMinor: 8000
        }, admin);
        const otherTypeQuery = query.replace(roomType._id, alternateType._id);
        await api(otherTypeQuery + "&includeRooms=true" + exclude, { token: staff, status: 404 });
        const remoteType = await post("/room-types", {
            hotel: otherHotel._id, name: "Other availability hotel", capacity: 1, nightlyRateMinor: 8000
        }, admin);
        const remoteQuery = query.replace(hotel._id, otherHotel._id).replace(roomType._id, remoteType._id);
        await api(remoteQuery + "&includeRooms=true", { token: staff, status: 403 });
        await api(remoteQuery + "&includeRooms=true" + exclude, { token: admin, status: 404 });
        expect((await api(query)).rooms).toBeUndefined();
    } finally {
        await post("/reservations/" + stay._id + "/cancel", undefined, guest.token, 200);
    }
});

test("public availability summary counts bookable active room types in one response", async () => {
    const property = await post("/hotels", { ...hotelData, code: "SUM", name: "Availability Summary Hotel" }, admin);
    async function type(name, capacity, rooms, overrides = {}) {
        const catalog = await post("/room-types", {
            hotel: property._id, name, capacity, nightlyRateMinor: 15500, ...overrides
        }, admin);
        const inventory = [];
        for (const number of rooms) {
            inventory.push(await post("/rooms", { hotel: property._id, roomType: catalog._id, number }, admin));
        }
        return { ...catalog, inventory };
    }

    const standard = await type("Summary Standard", 2, ["101", "102", "103"]);
    const family = await type("Summary Family", 4, ["201"], { description: "Family room" });
    const single = await type("Summary Single", 1, ["301"]);
    const inactive = await type("Summary Inactive", 4, ["401"]);
    await type("Summary Empty", 4, []);
    await patch("/rooms/" + standard.inventory[2]._id, { status: "maintenance" }, admin);
    await patch("/rooms/" + family.inventory[0]._id, { status: "cleaning" }, admin);
    await patch("/room-types/" + inactive._id, { isActive: false }, admin);

    const dates = { checkInDate: stayDate(7), checkOutDate: stayDate(9) };
    const booking = { ...dates, hotel: property._id, roomType: standard._id, guestCount: 2 };
    const held = await post("/reservations", booking, guest.token);
    expect(held.room).toBeUndefined();
    const assigned = await post("/reservations", { ...booking, guest: guest.guest._id, room: standard.inventory[1]._id }, admin);
    expect(assigned.room).toBe(standard.inventory[1]._id);

    const search = (options = {}) => "/rooms/availability/summary?" + new URLSearchParams({
        hotel: property._id, ...dates, guestCount: 2, ...options
    });
    const summary = await api(search());
    expect(summary).toEqual([{
        _id: family._id, name: family.name, description: "Family room", capacity: 4,
        nightlyRateMinor: 15500, available: 1
    }]);
    const singleTypeQuery = "/rooms/availability?" + new URLSearchParams({
        ...dates, roomType: standard._id, hotel: property._id
    });
    expect((await api(singleTypeQuery)).available).toBe(0);
    const boundary = await api(search({ checkInDate: dates.checkOutDate, checkOutDate: stayDate(10) }));
    expect(boundary.find(row => row._id === standard._id)?.available).toBe(2);
    const priorBoundary = await api(search({ checkInDate: stayDate(6), checkOutDate: dates.checkInDate }));
    expect(priorBoundary).toContainEqual({
        _id: standard._id, name: standard.name, description: "", capacity: 2,
        nightlyRateMinor: 15500, available: 2
    });
    expect((await api(search({ guestCount: 1 }))).map(row => row._id)).toContain(single._id);
    expect(await api(search({ guestCount: 5 }))).toEqual([]);

    await post("/reservations/" + held._id + "/cancel", undefined, guest.token, 200);
    expect((await api(search())).find(row => row._id === standard._id)?.available).toBe(1);
    expect((await api(singleTypeQuery)).available).toBe(1);
    await api(search({ guestCount: 0 }), { status: 400 });
    await api(search({ guestCount: "1.5" }), { status: 400 });
    await api(search({ checkInDate: stayDate(-1) }), { status: 400 });
    await api(search({ checkOutDate: dates.checkInDate }), { status: 400 });
    await post("/reservations/" + assigned._id + "/cancel", undefined, guest.token, 200);
    await patch("/hotels/" + property._id, { isActive: false }, admin);
    await api(search(), { status: 404 });
});

test("booking labels survive rename and deactivation and legacy stays resolve inactive references", async () => {
    const property = await post("/hotels", { ...hotelData, name: "Historical Hotel", code: "HST" }, admin);
    const type = await post("/room-types", {
        hotel: property._id, name: "Historic Suite", capacity: 1, nightlyRateMinor: 9000
    }, admin);
    await post("/rooms", { hotel: property._id, roomType: type._id, number: "201" }, admin);
    const booking = { hotel: property._id, roomType: type._id, guestCount: 1 };
    const creation = await post("/reservations", {
        ...booking, checkInDate: stayDate(8), checkOutDate: stayDate(9)
    }, guest.token);
    expect(creation).toMatchObject({
        hotel: property._id, roomType: type._id, hotelName: "Historical Hotel", roomTypeName: "Historic Suite", currency: "PKR"
    });
    const legacy = await post("/reservations", {
        ...booking, checkInDate: stayDate(9), checkOutDate: stayDate(10)
    }, guest.token);
    await mongoose.connection.db.collection("reservations").updateOne(
        { _id: new mongoose.Types.ObjectId(legacy._id) },
        { $unset: { hotelName: "", roomTypeName: "", currency: "" } }
    );
    await patch("/room-types/" + type._id, { name: "Renamed Suite", isActive: false }, admin);
    await patch("/hotels/" + property._id, { name: "Renamed Hotel", isActive: false }, admin);
    await api("/hotels/" + property._id, { status: 404 });
    await api("/room-types/" + type._id, { status: 404 });
    const [saved, fallback] = await Promise.all([
        api("/reservations/" + creation._id, { token: guest.token }),
        api("/reservations/" + legacy._id, { token: guest.token })
    ]);
    expect(saved).toMatchObject({ hotelName: "Historical Hotel", roomTypeName: "Historic Suite", currency: "PKR" });
    expect(fallback).toMatchObject({ hotelName: "Renamed Hotel", roomTypeName: "Renamed Suite", currency: "PKR" });
    expect(fallback.heldRoom).toBeUndefined();
    const listed = await api("/reservations?hotel=" + property._id, { token: guest.token });
    expect(listed.map(item => item.hotelName).sort()).toEqual(["Historical Hotel", "Renamed Hotel"]);
    const serviceStays = await api("/reservations/service-stays?hotel=" + property._id, { token: admin });
    expect(serviceStays.find(item => item._id === legacy._id)).toMatchObject({ roomTypeName: "Renamed Suite", currency: "PKR" });
    expect(serviceStays[0].guest).toBeUndefined();
    await post("/reservations/" + creation._id + "/cancel", undefined, guest.token, 200);
    await post("/reservations/" + legacy._id + "/cancel", undefined, guest.token, 200);
});

test("administrators publish and withdraw public maintenance announcements", async () => {
    const start = new Date(Date.now() + 3600000).toISOString();
    const end = new Date(Date.now() + 7200000).toISOString();
    const input = { title: "Water service maintenance", message: "Water service will be briefly interrupted.", startsAt: start, endsAt: end };
    expect(await api("/announcements")).toEqual([]);
    await post("/announcements", input, undefined, 401);
    await post("/announcements", input, staff, 403);
    await post("/announcements", { ...input, endsAt: start }, admin, 400);
    await post("/announcements", { ...input, startsAt: start.slice(0, -1) }, admin, 400);
    await post("/announcements", { ...input, startsAt: "2040-02-30T10:00:00Z", endsAt: "2040-04-01T10:00:00Z" }, admin, 400);
    await post("/announcements", { ...input, startsAt: new Date(0).toISOString() }, admin, 400);
    const announcement = await post("/announcements", input, admin);
    expect(announcement).toEqual({ _id: announcement._id, ...input });
    expect(await api("/announcements")).toEqual([announcement]);
    expect(await api("/announcements", { token: guest.token })).toEqual([announcement]);
    const url = "/announcements/" + announcement._id;
    await api(url, { method: "DELETE", token: guest.token, status: 403 });
    expect(await api(url, { method: "DELETE", token: admin })).toEqual({ _id: announcement._id });
    expect(await api(url, { method: "DELETE", token: admin })).toEqual({ _id: announcement._id });
    expect(await api("/announcements")).toEqual([]);

    const expired = await post("/announcements", input, admin);
    await mongoose.connection.db.collection("announcements").updateOne({ _id: new mongoose.Types.ObjectId(expired._id) },
        { $set: { startsAt: new Date(0), endsAt: new Date(3600000) } });
    expect(await api("/announcements")).toEqual([]);
});

test("walk-in portal credentials preserve the guest and require password change", async () => {
    const walkIn = await post("/guests", { hotel: hotel._id, fullName: "Portal Walk-in" }, staff);
    const outside = await post("/guests", { hotel: otherHotel._id, fullName: "Other Hotel Walk-in" }, admin);
    const stay = await post("/reservations", {
        hotel: hotel._id, roomType: roomType._id, guest: walkIn._id, guestCount: 1,
        checkInDate: stayDate(29), checkOutDate: stayDate(30)
    }, staff);
    const credentialsUrl = "/guests/" + walkIn._id + "/portal-credentials";
    const body = { hotel: hotel._id };
    await post(credentialsUrl, body, undefined, 401);
    await post(credentialsUrl, body, guest.token, 403);
    await post(credentialsUrl, { hotel: otherHotel._id }, staff, 403);
    await post("/guests/" + outside._id + "/portal-credentials", body, staff, 404);
    await post("/guests/" + guest.guest._id + "/portal-credentials", body, admin, 409);
    const issuedAt = Date.now();
    const response = await fetch(base + credentialsUrl, { method: "POST",
        headers: { Authorization: "Bearer " + staff, "Content-Type": "application/json" },
        body: JSON.stringify(body) });
    expect(response.status).toBe(201);
    expect(response.headers.get("cache-control")).toBe("no-store");
    const { message: first } = await response.json();
    expect(Object.keys(first).sort()).toEqual(["expiresAt", "guestId", "identifier", "temporaryPassword"]);
    expect(first.guestId).toBe(walkIn._id);
    expect(first.identifier).toMatch(/^LS-[A-F0-9]{16}$/);
    expect(first.temporaryPassword.length).toBeGreaterThanOrEqual(16);
    expect(+new Date(first.expiresAt)).toBeGreaterThanOrEqual(issuedAt + 24 * 60 * 60 * 1000);
    expect(+new Date(first.expiresAt)).toBeLessThanOrEqual(Date.now() + 24 * 60 * 60 * 1000);
    const linked = await api("/guests/" + walkIn._id, { token: staff });
    expect(linked.user).toBeTruthy();
    expect(linked.temporaryPassword).toBeUndefined();
    expect(linked.email).toBeUndefined();
    const users = mongoose.connection.db.collection("users");
    const accountId = new mongoose.Types.ObjectId(linked.user);
    const stored = await users.findOne({ _id: accountId });
    expect(stored.passwordHash).toMatch(/^\$2/);
    expect(stored.passwordHash).not.toBe(first.temporaryPassword);
    expect(stored.email).toBeUndefined();
    const adminRead = await api("/users/" + linked.user, { token: admin });
    expect(adminRead.passwordHash).toBeUndefined();
    expect(adminRead.temporaryPassword).toBeUndefined();
    await post(credentialsUrl, body, staff, 409);
    await post(credentialsUrl + "/reissue", { hotel: otherHotel._id }, staff, 403);

    async function login(credentials, status = 200) {
        return post("/auth/login", { identifier: credentials.identifier.toLowerCase(), password: credentials.temporaryPassword },
            undefined, status);
    }

    const pending = await login(first);
    expect(pending.mustChangePassword).toBe(true);
    expect(pending.user._id).toBe(linked.user);
    expect(pending.user.passwordHash).toBeUndefined();
    const sessions = mongoose.connection.db.collection("authsessions");
    const jwtClaims = JSON.parse(Buffer.from(pending.token.split(".")[1], "base64url").toString());
    const storedSession = await sessions.findOne({ _id: new mongoose.Types.ObjectId(jwtClaims.sid) });
    expect(storedSession.scope).toBe("password-change");
    const lifetime = +storedSession.expiresAt - +storedSession.createdAt;
    expect(lifetime).toBeGreaterThan(14 * 60 * 1000);
    expect(lifetime).toBeLessThanOrEqual(15 * 60 * 1000);
    expect(await api("/auth/me", { token: pending.token })).toMatchObject({
        isCustomer: true, mustChangePassword: true, permissions: []
    });
    for (const [path, method] of [
        ["/reservations", "GET"], ["/service-requests?reservation=" + stay._id, "GET"],
        ["/service-requests", "POST"], ["/maintenance", "POST"], ["/invoices?reservation=" + stay._id, "GET"],
        ["/chat/threads", "GET"]
    ]) {
        const denied = await fetch(base + path, { method, headers: { Authorization: "Bearer " + pending.token } });
        expect(denied.status).toBe(403);
        expect(await denied.json()).toMatchObject({ code: "PASSWORD_CHANGE_REQUIRED" });
    }

    const reissue = await fetch(base + credentialsUrl + "/reissue", { method: "POST",
        headers: { Authorization: "Bearer " + staff, "Content-Type": "application/json" },
        body: JSON.stringify(body) });
    expect(reissue.status).toBe(200);
    expect(reissue.headers.get("cache-control")).toBe("no-store");
    const { message: second } = await reissue.json();
    expect(second.identifier).toBe(first.identifier);
    expect(second.temporaryPassword).not.toBe(first.temporaryPassword);
    await login(first, 401);
    await api("/auth/me", { token: pending.token, status: 401 });

    const expired = new Date(Date.now() - 1000);
    await users.updateOne({ _id: accountId }, { $set: { temporaryPasswordExpiresAt: expired } });
    await login(second, 401);
    const reset = await post(credentialsUrl + "/reissue", body, staff, 200);
    const nearExpiry = new Date(Date.now() + 5 * 60 * 1000);
    await users.updateOne({ _id: accountId }, { $set: { temporaryPasswordExpiresAt: nearExpiry } });
    const next = await login(reset);
    const cappedClaims = JSON.parse(Buffer.from(next.token.split(".")[1], "base64url").toString());
    const cappedSession = await sessions.findOne({ _id: new mongoose.Types.ObjectId(cappedClaims.sid) });
    expect(cappedSession.expiresAt).toEqual(nearExpiry);
    const otherPending = await login(reset);
    const loggedOut = await login(reset);
    await post("/auth/logout", undefined, loggedOut.token, 200);
    await api("/auth/me", { token: loggedOut.token, status: 401 });

    await post("/auth/change-password", { newPassword: reset.temporaryPassword }, next.token, 400);
    const permanent = "a-new-private-walk-in-password";
    const [rotation, competingRotation] = await Promise.all([next.token, otherPending.token].map(token => fetch(base + "/auth/change-password", {
        method: "POST", headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
        body: JSON.stringify({ newPassword: permanent })
    })));
    expect([rotation.status, competingRotation.status].sort()).toEqual([200, 401]);
    const accepted = rotation.ok ? rotation : competingRotation;
    const expiredRotation = rotation.ok ? competingRotation : rotation;
    await expiredRotation.text();
    expect(accepted.headers.get("cache-control")).toBe("no-store");
    const { message: full } = await accepted.json();
    expect(full.mustChangePassword).toBe(false);
    expect(full.user._id).toBe(linked.user);
    expect(await api("/auth/me", { token: full.token })).toMatchObject({ isCustomer: true, mustChangePassword: false });
    await api("/auth/me", { token: next.token, status: 401 });
    await api("/auth/me", { token: otherPending.token, status: 401 });
    await login(reset, 401);
    expect((await post("/auth/login", { identifier: reset.identifier, password: permanent }, undefined, 200)).mustChangePassword).toBe(false);
    expect(await api("/reservations", { token: full.token })).toEqual([expect.objectContaining({ _id: stay._id, guest: walkIn._id })]);
    expect(await api("/invoices?reservation=" + stay._id, { token: full.token })).toEqual([]);
    await post(credentialsUrl + "/reissue", body, staff, 409);
    await post("/auth/change-password", { newPassword: permanent }, full.token, 409);
}, 30000);

test("walk-in contact email collisions preserve independent email sign-in", async () => {
    const contact = "guest@example.test";
    const walkIn = await post("/guests", { hotel: hotel._id, fullName: "Email Collision", email: contact }, staff);
    const result = await post("/guests/" + walkIn._id + "/portal-credentials", { hotel: hotel._id }, staff);
    const portal = await post("/auth/login", { identifier: result.identifier, password: result.temporaryPassword }, undefined, 200);
    const legacy = await post("/auth/login", { email: contact, password }, undefined, 200);
    const modern = await post("/auth/login", { identifier: contact, password }, undefined, 200);
    expect(portal.user._id).not.toBe(legacy.user._id);
    expect(legacy.user._id).toBe(guest.user._id);
    expect(legacy.mustChangePassword).toBe(false);
    expect(modern.user._id).toBe(legacy.user._id);
    expect((await api("/guests/" + walkIn._id, { token: staff })).email).toBe(contact);
    await post("/auth/login", { email: contact, password: result.temporaryPassword }, undefined, 401);
}, 20000);

test("guest chat streams a proposal and confirms it once under the existing booking rules", async () => {
    const realGuest = guest;
    const discovery = { hotel: hotel._id, guestCount: 1 };
    function completion(delta, reason) {
        return { id: "mock-chat", object: "chat.completion.chunk", created: 1760000000, model: "deepseek-flash",
            choices: [{ index: 0, delta, finish_reason: reason }] };
    }
    const calls = [];
    const selections = {
        "Prepare the first room": [stayDate(31), stayDate(32)],
        "Prepare a different stay": [stayDate(32), stayDate(33)],
        "Prepare an expiring stay": [stayDate(33), stayDate(34)],
        "Prepare a room that sells out": [stayDate(35), stayDate(36)]
    };
    const provider = createDeepSeek({
        apiKey: "mock-guest-agent-key",
        async fetch(_url, options) {
            const input = JSON.parse(options.body);
            expect(input.thinking.type).toBe("disabled");
            const latest = input.messages.findLast(item => item.role === "user");
            const [checkInDate, checkOutDate] = selections[latest.content];
            const search = { ...discovery, checkInDate, checkOutDate };
            const results = input.messages.filter(item => item.role === "tool");
            const outbound = [];
            if (results.length < 2) {
                const name = results.length === 0 ? "searchRooms" : "prepareBooking";
                calls.push(name);
                const args = name === "searchRooms" ? search : { ...search, roomType: roomType._id };
                outbound.push(completion({
                    role: "assistant",
                    tool_calls: [{ index: 0, id: "mock-" + name, type: "function", function: { name, arguments: JSON.stringify(args) } }]
                }, null), completion({}, "tool_calls"));
            } else {
                outbound.push(completion({ role: "assistant", content: "Review your booking preview." }, null), completion({}, "stop"));
            }
            return new Response(outbound.map(chunk => "data: " + JSON.stringify(chunk) + "\n\n").join("") + "data: [DONE]\n\n",
                { headers: { "Content-Type": "text/event-stream" } });
        }
    });
    app.locals.chatModel = provider("deepseek-flash");
    try {
        await api("/chat/threads", { status: 401 });
        await api("/chat/threads", { token: staff, status: 403 });
        const thread = await post("/chat/threads", undefined, realGuest.token);
        const path = "/chat/threads/" + thread._id;
        await api(path, { token: secondGuest.token, status: 404 });
        await post(path + "/messages", { content: "" }, realGuest.token, 400);
        const before = await api("/reservations", { token: realGuest.token });
        async function chat(content) {
            const response = await fetch(base + path + "/messages", { method: "POST",
                headers: { Authorization: "Bearer " + realGuest.token, "Content-Type": "application/json" },
                body: JSON.stringify({ content }) });
            expect(response.status).toBe(200);
            expect(response.headers.get("content-type")).toContain("text/event-stream");
            const raw = await response.text();
            expect(raw).toContain("event: done");
            expect(raw).not.toContain("event: error");
            const line = raw.split("\n\n").find(frame => frame.startsWith("event: booking_proposal\n")).split("\n")[1];
            return JSON.parse(line.slice(6));
        }
        const proposed = await chat("Prepare the first room");
        expect(calls.slice(0, 2)).toEqual(["searchRooms", "prepareBooking"]);
        expect(proposed).toMatchObject({ hotel: hotel._id, roomType: roomType._id, currency: "PKR", nightlyRateMinor: 10000 });
        expect(await api("/reservations", { token: realGuest.token })).toEqual(before);
        const snap = await api(path, { token: realGuest.token });
        expect(snap.messages).toHaveLength(2);
        expect(snap.messages[1].proposal.actionId).toBe(proposed.actionId);

        const confirm = value => path + "/actions/" + value.actionId + "/confirm";
        await post(confirm(proposed), { confirm: true }, secondGuest.token, 404);
        await post(confirm(proposed), { confirm: false }, realGuest.token, 400);
        const [first, second] = await Promise.all([1, 2].map(() =>
            post(confirm(proposed), { confirm: true }, realGuest.token, 200)));
        expect(first.reservation._id).toBe(second.reservation._id);
        expect(first.reservation).toMatchObject({ guest: realGuest.guest._id, status: "confirmed", nightlyRateMinor: 10000 });
        expect((await api("/reservations", { token: realGuest.token }))
            .filter(item => item._id === first.reservation._id)).toHaveLength(1);

        const stale = await chat("Prepare a different stay");
        await patch("/room-types/" + roomType._id, { nightlyRateMinor: 12500 }, staff);
        const changed = await fetch(base + confirm(stale), { method: "POST",
            headers: { Authorization: "Bearer " + realGuest.token, "Content-Type": "application/json" },
            body: JSON.stringify({ confirm: true }) });
        expect(changed.status).toBe(409);
        expect((await changed.json()).details).toMatchObject({ code: "QUOTE_CHANGED", quote: { nightlyRateMinor: 12500 } });
        await patch("/room-types/" + roomType._id, { nightlyRateMinor: 10000 }, staff);

        const expired = await chat("Prepare an expiring stay");
        await mongoose.connection.db.collection("chatbookings").updateOne({ _id: new mongoose.Types.ObjectId(expired.actionId) },
            { $set: { expiresAt: new Date(0) } });
        await post(confirm(expired), { confirm: true }, realGuest.token, 409);

        const soldOut = await chat("Prepare a room that sells out");
        const taken = await post("/reservations", {
            ...discovery, roomType: roomType._id, checkInDate: soldOut.checkInDate, checkOutDate: soldOut.checkOutDate
        }, secondGuest.token);
        await post(confirm(soldOut), { confirm: true }, realGuest.token, 409);
        await post("/reservations/" + taken._id + "/cancel", undefined, secondGuest.token, 200);

        await api(path, { method: "DELETE", token: secondGuest.token, status: 404 });
        const exported = await api("/guests/me/export", { token: realGuest.token });
        expect(exported.chatThreads.map(item => item._id)).toContain(thread._id);
        await api(path, { method: "DELETE", token: realGuest.token });
        await post(confirm(proposed), { confirm: true }, realGuest.token, 404);
        expect((await api("/reservations/" + first.reservation._id, { token: realGuest.token })).status).toBe("confirmed");
        await post("/reservations/" + first.reservation._id + "/cancel", undefined, realGuest.token, 200);
    } finally {
        delete app.locals.chatModel;
    }
}, 30000);

test("updates and reactivation invalidate previous staff sessions", async () => {
    const original = await api("/users/" + staffAccount._id, { token: admin });
    expect(original.email).toBe("staff@example.test");
    const replacement = "replacement-password-123";
    const updated = await patch("/users/" + staffAccount._id, { password: replacement }, admin);
    expect(updated.passwordHash).toBeUndefined();
    await api("/auth/me", { token: staff, status: 401 });
    await post("/auth/login", { email: original.email, password }, undefined, 401);
    const login = await post("/auth/login", { email: original.email, password: replacement }, undefined, 200);
    await patch("/users/" + staffAccount._id, { isActive: false }, admin);
    await api("/auth/me", { token: login.token, status: 401 });
    await patch("/users/" + staffAccount._id, { isActive: true }, admin);
    await api("/auth/me", { token: login.token, status: 401 });
}, 15000);

test("pricing approval is hotel scoped and preserves booked prices", async () => {
    const type = await post("/room-types", {
        hotel: otherHotel._id, name: "Demand test room", capacity: 2, nightlyRateMinor: 10000
    }, admin);
    await post("/rooms", { hotel: otherHotel._id, roomType: type._id, number: "201" }, admin);
    const stay = await post("/reservations", {
        hotel: otherHotel._id, roomType: type._id, guestCount: 1, checkInDate: stayDate(1), checkOutDate: stayDate(15)
    }, secondGuest.token);
    const previews = "/pricing/recommendations?hotel=" + otherHotel._id;
    const reactivated = await post("/auth/login", {
        email: "staff@example.test", password: "replacement-password-123"
    }, undefined, 200);
    await api(previews, { token: reactivated.token, status: 403 });
    await api(previews, { token: secondGuest.token, status: 403 });
    const [preview] = await api(previews, { token: admin });
    expect(preview.recommendedRateMinor).toBe(11000);
    const approval = "/pricing/recommendations/" + type._id + "/approve";
    const input = { hotel: otherHotel._id, currentRateMinor: 10000, recommendedRateMinor: 11000 };
    await post(approval, { ...input, currentRateMinor: 9999 }, admin, 409);
    expect((await post(approval, input, admin, 200)).rateMinor).toBe(11000);
    await post(approval, input, admin, 409);
    expect((await api("/reservations/" + stay._id, { token: secondGuest.token })).nightlyRateMinor).toBe(10000);
    expect((await api("/room-types/" + type._id)).nightlyRateMinor).toBe(11000);
});

test("guest export and irreversible anonymization protect operational records", async () => {
    await post("/guests/me/anonymize", { confirm: true }, secondGuest.token, 409);
    await api("/guests/me/export", { token: admin, status: 404 });
    const exportPath = "/guests/me/export";
    const exported = await api(exportPath, { token: guest.token });
    expect(exported.account.email).toBe("guest@example.test");
    expect(exported.account.passwordHash).toBeUndefined();
    expect(exported.reservations.every(item => item.guest === guest.guest._id)).toBe(true);
    expect(exported.invoices[0].totalMinor).toBe(11880);
    expect(exported.feedback[0].comments).toBe("Good");
    expect(exported.maintenanceRequests[0].description).toBe("Tap is leaking");
    expect(exported.reservations.every(item => item.keyBatch === undefined)).toBe(true);
    await post("/guests/me/anonymize", { confirm: false }, guest.token, 400);
    expect((await post("/guests/me/anonymize", { confirm: true }, guest.token, 200)).anonymizedAt).toBeTruthy();
    await api(exportPath, { token: guest.token, status: 401 });
    await post("/auth/login", { email: "guest@example.test", password }, undefined, 401);
    await patch("/guests/" + guest.guest._id, { fullName: "Restored name" }, admin, 404);
    await patch("/users/" + guest.user._id, { isActive: true }, admin, 409);
    const stored = await api("/guests/" + guest.guest._id, { token: admin });
    expect(stored.fullName).toBe("Anonymized guest");
    expect(stored.email).toBeUndefined();
    expect((await api("/invoices/" + exported.invoices[0]._id, { token: admin })).totalMinor).toBe(11880);
    expect((await api("/feedback/" + exported.feedback[0]._id, { token: admin })).comments).toBeUndefined();
    expect((await api("/maintenance/" + exported.maintenanceRequests[0]._id, { token: admin })).description)
        .toBe("Guest report removed.");
    const walkIn = await post("/guests", { hotel: hotel._id, fullName: "Temporary visitor", email: "walk-in@example.test" }, admin);
    await post("/guests/" + walkIn._id + "/anonymize", { confirm: true }, secondGuest.token, 403);
    await post("/guests/" + secondGuest.guest._id + "/anonymize", { confirm: true }, admin, 404);
    expect((await post("/guests/" + walkIn._id + "/anonymize", { confirm: true }, admin, 200)).anonymizedAt).toBeTruthy();
    const walkInCopy = await api("/guests/" + walkIn._id, { token: admin });
    expect(walkInCopy.fullName).toBe("Anonymized guest");
    expect(walkInCopy.email).toBeUndefined();
});

test("backup restores records and indexes to an isolated database and rejects corruption", async () => {
    const client = mongoose.connection.getClient();
    const source = mongoose.connection.db;
    const archive = await backupDatabase(client, source.databaseName, join(database, "backups"));
    expect(archive.manifest.collections.find(entry => entry.name === "authsessions").count).toBe(0);
    await expect(restoreDatabase(client, archive.path, source.databaseName)).rejects.toThrow("separate");
    const target = "hms_restore_verification";
    await restoreDatabase(client, archive.path, target, source.databaseName);
    const copy = client.db(target);
    expect(await copy.collection("reservations").countDocuments()).toBe(await source.collection("reservations").countDocuments());
    const invoice = await copy.collection("invoices").findOne();
    expect(invoice.issuedAt).toBeInstanceOf(Date);
    expect(invoice.lines[0].unitPriceMinor).toBe(10000);
    expect(await copy.collection("authsessions").countDocuments()).toBe(0);
    const indexes = await copy.collection("roomtypes").indexes();
    expect(indexes.some(index => index.unique && index.key.hotel === 1 && index.key.name === 1)).toBe(true);
    await expect(restoreDatabase(client, archive.path, target, source.databaseName)).rejects.toThrow("must be empty");
    await appendFile(join(archive.path, archive.manifest.collections[0].file), "\n");
    await expect(restoreDatabase(client, archive.path, "hms_invalid_restore", source.databaseName)).rejects.toThrow("integrity");
    expect(await client.db("hms_invalid_restore").listCollections().toArray()).toHaveLength(0);
}, 25000);

test("local load covers availability and protected staff reads", async () => {
    expect(await api("/health")).toEqual({ status: "ready" });
    const dates = { checkInDate: stayDate(5), checkOutDate: stayDate(7) };
    const availability = new URLSearchParams({ ...dates, hotel: hotel._id, roomType: roomType._id });
    const summary = new URLSearchParams({ ...dates, hotel: hotel._id, guestCount: 2 });
    const report = new URLSearchParams({ hotel: hotel._id, from: stayDate(0), to: stayDate(7) });
    const options = { headers: { Authorization: "Bearer " + admin } };
    const results = await measureRequests({
        origin: new URL(base).origin, count: 400, concurrency: 200,
        routes: [
            { path: "/api/rooms/availability?" + availability },
            { path: "/api/rooms/availability/summary?" + summary },
            { path: "/api/reservations?hotel=" + hotel._id, options },
            { path: "/api/reports?" + report, options }
        ]
    });
    console.log("Local load:", JSON.stringify(results));
    expect(results.failures).toBe(0);
    if (process.env.HMS_LOAD_TARGET_MS) {
        expect(results.p95Ms).toBeLessThan(Number(process.env.HMS_LOAD_TARGET_MS));
    }
}, 25000);
