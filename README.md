# Hotel Management System API

The backend uses Bun, Express, and MongoDB. Routes use `/api`, and JSON responses use the existing `{ "message": ... }` format.

## Local setup

Install dependencies with `bun install` if needed. Use a MongoDB replica set because reservations, billing, and room updates commit together.

For a fresh one-node development replica set, run MongoDB from PowerShell.

```powershell
New-Item -ItemType Directory -Force .mongo-data
mongod --dbpath .mongo-data --bind_ip 127.0.0.1 --port 27018 --replSet hms
```

In another terminal, initialize the replica set once.

```powershell
mongosh "mongodb://127.0.0.1:27018/admin?directConnection=true" --eval "rs.initiate({_id: 'hms', members: [{_id: 0, host: '127.0.0.1:27018'}]})"
```

When the node becomes primary, seed an administrator and start the API.

```powershell
$env:MONGODB_URI = "mongodb://127.0.0.1:27018/hms?replicaSet=hms"
$env:JWT_SECRET = bun -e "console.log(crypto.randomUUID() + crypto.randomUUID())"
$env:ADMIN_EMAIL = "admin@example.test"
$env:ADMIN_PASSWORD = "replace-this-local-password"
bun run seedAdmin.js
Remove-Item Env:ADMIN_PASSWORD
bun run dev
```

Guests can register on their own. An administrator can create staff accounts and assign them roles and hotels. Permission grants take effect on the next request. Log in to obtain a token and send it as `Authorization: Bearer <token>`. The API listens on `127.0.0.1` on port 3000 by default and accepts `PORT`.

## Routes

| API path | Operations |
| --- | --- |
| `/api/health` | `GET` for API readiness and MongoDB primary status |
| `/api/announcements` | Public `GET` for upcoming and active maintenance notices, administrator-only `POST` to publish and `DELETE /:id` to withdraw |
| `/api/auth` | `POST /register`, `POST /login`, `POST /change-password` for temporary portal credentials, `POST /logout`, `GET /me` |
| `/api/chat` | Guest-only conversation history, streamed agent replies, booking previews and confirmation |
| `/api/users`, `/api/roles`, `/api/permissions` | `GET` list/details, `POST` create, `PATCH /:id` edit. Deactivate users with `isActive: false`. Delete unused roles and custom permissions with `DELETE /:id`. |
| `/api/hotels` | Public list/details, admin create/edit, `GET` or `PUT /:id/settings` |
| `/api/guests` | `GET` own profile or staff list by `hotel`, `POST` walk-in profiles, `GET` or `PATCH /:id`, walk-in portal credentials, `GET /me/export`, `POST /me/anonymize`, administrator-only `POST /:id/anonymize` for walk-ins |
| `/api/room-types`, `/api/services` | Public active list by `hotel` and details, `GET /manage?hotel=...` for staff, `POST` create, `PATCH /:id` edit or deactivate |
| `/api/rooms` | Staff list by `hotel`, details, create and edit. Public `GET /availability?hotel=...&roomType=...&checkInDate=YYYY-MM-DD&checkOutDate=YYYY-MM-DD`. |
| `/api/reservations` | List, details, create, staff edit, then `POST /:id/check-in`, `/check-out`, `/cancel`, or `/no-show` |
| `/api/housekeeping`, `/api/maintenance` | List, details, create and update. Pass `hotel` for staff lists. |
| `/api/service-requests` | List by `reservation`, details, create and update |
| `/api/invoices` | List by `reservation` or `hotel`, details, `GET /:id/print` for HTML, `POST /:id/email` |
| `/api/feedback` | List by `reservation` or `hotel`, details, create after checkout |
| `/api/notifications` | List, `GET /stream` for new events, `PATCH /:id/read` |
| `/api/reports` | `GET ?hotel=...&from=YYYY-MM-DD&to=YYYY-MM-DD` for occupancy, revenue, service sales, feedback, and upcoming room demand |
| `/api/pricing` | `GET /recommendations?hotel=...` to preview, `POST /recommendations/:roomType/approve` to apply |

Booking inputs use hotel-local calendar dates. Checkout dates are exclusive in availability searches, so a room can be booked for a new stay on the same date. Monetary amounts ending in `Minor` use the smallest unit of the hotel's currency.

Public availability returns `{ hotel, roomType, available }`. Staff with `reservations.manage` for the selected hotel can add `includeRooms=true` to include `rooms: [{ _id, number }]`. An optional `excludeReservation` requires the same permission and must reference a reservation for that hotel and room type. Use it when editing a stay so the stay's own hold does not block the room. Booking changes still recheck availability.

Use public `GET /api/rooms/availability/summary?hotel=…&checkInDate=YYYY-MM-DD&checkOutDate=YYYY-MM-DD&guestCount=…` for guest search. The response contains active room types with capacity for the requested positive whole number of guests and at least one bookable room. Each record contains `{ _id, name, description, capacity, nightlyRateMinor, available }`. Both availability routes apply the same room maintenance, reservation hold, and exclusive checkout rules.

Use `GET /api/rooms/availability/quote` with the same query and a `roomType` ID to estimate the cost of the selected stay. The quote includes planned room nights, current nightly rate, tax lines, and estimated total. A quote does not hold a room. The final invoice uses actual room nights and completed services.

Reservation responses include `hotelName`, `roomTypeName`, and `currency` alongside the existing identifiers. New reservations preserve the values from booking. Older stays resolve their current references even if a hotel or room type is inactive, with `null` for labels that cannot be resolved.

Maintenance announcements are hotel-chain-wide. Administrators publish with `{ title, message, startsAt, endsAt }`. Supply ISO date-times with a time zone. Notices appear immediately and disappear at `endsAt` or when withdrawn. Public list records contain `{ _id, title, message, startsAt, endsAt }`. Announcements describe planned work. Room availability continues to use room status and reservations.

Reports use an exclusive end date. Future demand is the larger of confirmed room bookings and the rounded average occupancy for that weekday over the previous four weeks.

Live notifications use Server-Sent Events. Connect with `fetch` and the bearer token, read events named `notification`, and use the list endpoint to catch up after reconnecting. The stream runs in the same API process as the booking and maintenance routes.

Staff with room-directory access can subscribe to `GET /api/notifications/stream?hotel=<id>`. On `rooms.sync`, refetch `GET /api/hotels/:id/room-directory`. The server sends `room.status` after committed status changes with the hotel, room, old and new statuses, and a revision for ordering updates to the same room.

Pricing approval takes `{ hotel, currentRateMinor, recommendedRateMinor }` from the preview. The API checks the recommendation again at approval and requires `rooms.manage` for the hotel. Approval changes the room type's base rate for future bookings. Room overrides and booked rates keep their stored prices. There is a seven-day review window between approvals on the same room type.

### Local invoice email and keys

Run `bun run scripts/localMail.js` in another terminal with an `INVOICE_MAIL_TOKEN` of at least 16 characters. Set the backend's `INVOICE_MAIL_URL` to `http://127.0.0.1:3025/send` and give it the same token. Read captured messages from `GET http://127.0.0.1:3025/messages` with the bearer token. The inbox holds the most recent 50 messages in memory. For external delivery, configure a mail adapter that accepts a JSON POST containing `to`, `subject`, and `text`.

Check-in creates a simulated key batch when `keysIssued` is positive. Checkout revokes the batch. Retrying either action preserves its established reference. Physical key issuance needs an adapter for the property's lock system.

### Guest privacy and retention

An authenticated guest can export their account, profile, and stay records through `GET /api/guests/me/export`. Anonymization requires `{ "confirm": true }` and settled or cancelled reservations. It removes contact details and credentials, closes sessions, and clears guest-authored text where supported. It retains reservation, invoice, and rating records for operations and reporting. An administrator can anonymize unlinked walk-in profiles using `POST /api/guests/:id/anonymize`.

Keep the MongoDB data directory and backups in a restricted local folder. The JSONL backups are readable files. Old backups may still contain personal data, so include them in your retention process and delete expired copies according to your local policy.

### Walk-in portal credentials

Reception can issue credentials with `POST /api/guests/:id/portal-credentials` and repeat the print flow with `POST /api/guests/:id/portal-credentials/reissue`. Both accept `{ hotel }` and require `guests.manage` for a hotel associated with the guest profile, or `system.admin`. Issuance returns HTTP 201. Reissue returns HTTP 200. Both return `{ message: { guestId, identifier, temporaryPassword, expiresAt } }` with `Cache-Control: no-store`. Use this response for printing. The temporary password is stored only as a hash and expires after 24 hours.

Guests sign in with `POST /api/auth/login` and `{ identifier, password }`. The identifier can be a printed portal ID or an account email. Existing `{ email, password }` requests still work. Portal IDs are separate from contact email, so an absent or shared contact email leaves both sign-in identities independent. The original guest profile and its reservations stay linked to the walk-in account.

Login returns `{ message: { user, token, mustChangePassword } }`. When the flag is true, send the guest to password change. The token expires after 15 minutes or when the temporary password expires, whichever comes first. It can call `GET /api/auth/me`, `POST /api/auth/logout`, and `POST /api/auth/change-password`. Other protected routes return HTTP 403 with `{ message, code: "PASSWORD_CHANGE_REQUIRED" }`.

Send `{ newPassword }` to the change endpoint with the restricted bearer token. Replace the token with the returned normal session token and use its `mustChangePassword: false` flag. Reissue preserves the identifier and invalidates the old temporary password and sessions. Reissue is available until the guest sets a permanent password. An already-linked profile returns HTTP 409 on initial issuance. Outside the selected hotel's guest list, a profile returns HTTP 404 after the permission check.

### Guest chatbot

Set `DEEPSEEK_API_KEY` in the backend environment. The agent uses `DEEPSEEK_MODEL` or defaults to `deepseek-flash`. Express calls DeepSeek directly through the open-source AI SDK. Guest messages and the necessary tool results are sent to DeepSeek. Keep the key on the server.

Use a guest bearer token for all chat requests. A walk-in account must complete its password change first.

- `POST /api/chat/threads` creates a conversation and returns it with HTTP 201. `GET /api/chat/threads` lists conversations. `GET /api/chat/threads/:id` loads their messages, and `DELETE /api/chat/threads/:id` clears the conversation and its proposals.
- `POST /api/chat/threads/:id/messages` takes `{ content }`. Use bearer-authenticated streaming `fetch` with a JSON body to read SSE. The stream emits `start` with `{ threadId }`, `text` with `{ delta }`, an optional `booking_proposal`, and `done` with `{ threadId, message }`. A failed stream emits `error` with `{ message }`. Complete turns are saved to history.
- A `booking_proposal` contains `actionId`, `hotel`, `roomType`, dates, guest count, quote fields and `expiresAt`. Show those exact terms before confirmation. It expires after ten minutes. Proposals estimate room charges and taxes and hold no inventory.
- `POST /api/chat/threads/:id/actions/:actionId/confirm` accepts `{ "confirm": true }`. On success it returns `{ message: { actionId, reservation } }` with HTTP 200. Retrying a confirmed action returns the same reservation. A stale quote gives 409 with `details.code: "QUOTE_CHANGED"` and `details.quote`. An expired preview gives 409 with `details.code: "BOOKING_PREVIEW_EXPIRED"`. Ask for a new preview in either case.

The agent can browse hotels, check availability, prepare booking quotes, list hotel services and maintenance announcements, and read the guest's stays and invoice summaries. Conversation history keeps up to 30 messages per thread and expires after 30 days of inactivity. Chat records are included in guest data export and anonymization. Bookings live in My Stays when chat history is deleted.

### Backup, restore, and health monitoring

```powershell
bun run scripts/databaseBackup.js save
bun run scripts/databaseBackup.js watch 1440
bun run scripts/databaseBackup.js restore ".backups/<backup-folder>" hms_restore_check
bun run scripts/monitorHealth.js http://127.0.0.1:3000
bun run scripts/loadCheck.js http://127.0.0.1:3000 /api/health 400 200
```

Backups use a consistent MongoDB snapshot, preserve application documents and indexes, and exclude active sessions. Set `HMS_BACKUP_DIR` to change the output folder. The watcher backs up on startup and repeats while running. Restore checks file integrity and requires a separate, empty database. If a database error interrupts a restore, use another empty database for the retry. The health monitor logs readiness changes while the script is running.

## Integration tests

Run `bun test` with `mongod` and `mongosh` on PATH, or provide their paths using `MONGOD_BIN` and `MONGOSH_BIN`. Tests start an isolated MongoDB replica set and Express server on temporary ports. They exercise concurrent bookings, the local mail adapter, backup and restore, and 200 concurrent availability, reservation, and reporting requests. Set `HMS_LOAD_TARGET_MS=2000` in the test shell to enforce the 2-second p95 target.
