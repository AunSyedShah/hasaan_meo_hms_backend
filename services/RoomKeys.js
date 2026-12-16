import { randomUUID } from "node:crypto";

// The simulator changes only the reservation document, so transaction retries have no external side effects.
export const simulatedRoomKeys = {
    issue(reservation) {
        if (!Number.isSafeInteger(reservation.keysIssued) || reservation.keysIssued <= 0 || reservation.keyBatch) return;
        reservation.keyBatch = {
            reference: randomUUID(),
            mode: "simulated",
            issuedAt: reservation.checkedInAt
        };
    },

    revoke(reservation) {
        if (!reservation.keyBatch || reservation.keyBatch.revokedAt) return;
        reservation.keyBatch.revokedAt = reservation.checkedOutAt;
    }
};
