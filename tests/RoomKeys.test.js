import { expect, test } from "bun:test";
import { Reservation } from "../models/index.js";
import { simulatedRoomKeys } from "../services/RoomKeys.js";

test("simulated key issuance and revocation preserve the original batch on retries", () => {
    const checkedInAt = new Date("2026-12-03T10:00:00Z");
    const checkedOutAt = new Date("2026-12-04T10:00:00Z");
    const reservation = new Reservation({ keysIssued: 2, checkedInAt });

    simulatedRoomKeys.issue(reservation);
    const { reference } = reservation.keyBatch;
    expect(reference).toBeTruthy();
    expect(reservation.keyBatch.mode).toBe("simulated");
    expect(reservation.keyBatch.issuedAt).toEqual(checkedInAt);
    simulatedRoomKeys.issue(reservation);
    expect(reservation.keyBatch.reference).toBe(reference);

    reservation.checkedOutAt = checkedOutAt;
    simulatedRoomKeys.revoke(reservation);
    reservation.checkedOutAt = new Date("2026-12-05T10:00:00Z");
    simulatedRoomKeys.revoke(reservation);
    expect(reservation.keyBatch.reference).toBe(reference);
    expect(reservation.keyBatch.revokedAt).toEqual(checkedOutAt);
});

test("zero-key check-in and pre-simulator stays can check out without a key batch", () => {
    const reservation = new Reservation({ keysIssued: 0, checkedInAt: new Date() });
    simulatedRoomKeys.issue(reservation);
    expect(reservation.keyBatch).toBeUndefined();

    const legacy = new Reservation({ keysIssued: 2, checkedOutAt: new Date() });
    simulatedRoomKeys.revoke(legacy);
    expect(legacy.keyBatch).toBeUndefined();
});
