# Android POS booking calendar

Available only in the installed `com.jujabrewandbites.pos` APK. The Customer Portal APK and browser/PWA installations do not register these widgets.

After updating the APK, open POS and sign in. Long-press an empty area of the Android home screen, choose **Widgets → JUJA Pos**, then add **JUJA Booking Calendar**, **JUJA Outdoor Events**, or **JUJA Advance Orders**. Each can be added separately and resized on phones and tablets.

The Function Room widget shows pending and confirmed function-room bookings at Pasong Tamo. The Outdoor Events widget shows pending and confirmed outdoor events. The Advance Orders widget shows active scheduled web orders and saved quotations for the signed-in branch. All customer names wrap instead of being shortened; tapping a date opens a scrollable agenda with every matching name and event. Widgets keep separate month/day selections while sharing one encrypted, branch-scoped refresh feed. Each uses a Sunday-first month grid and Manila time. Month arrows cover the current month and next three months; Today returns to the current day; refresh requests an update. Cancelled, expired, completed/settled and ended records are excluded.

The app refreshes while POS is open and uses Android JobScheduler for background refresh approximately every 30 minutes. Android battery/network scheduling can delay refresh. The footer shows the last update and labels old data as a saved schedule. Offline data can remain until the next successful refresh; it is not a real-time availability guarantee.

The native bridge is registered only in the POS APK. A scoped opaque device token is encrypted with Android Keystore along with cached booking data, excluded from backup, and never contains the staff Supabase refresh token. Server storage contains only the token hash. Every read rechecks the staff role, cashier branch, POS session and token expiry. Sign-out immediately clears the local cache, cancels jobs and revokes the token when online. Revoking the underlying login session also revokes widget access. Tokens expire after 30 days and reconnect automatically when POS is reopened. The endpoint exposes no contact details, payment proofs or loyalty data.

Verification: signed POS/customer Android builds and unit tests, rollback-only database authorization/projection tests, and API tests. Launcher placement and background timing still require a physical device or emulator check; build success alone does not prove those behaviors.
