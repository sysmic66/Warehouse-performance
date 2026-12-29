# Staff Attendance: secure setup

Attendance records may contain confidential employee information. The Staff Attendance tab is visible only to the app's existing administrator account; storage is intentionally disabled in code until the live security rules have been verified.

## 1. Secure Firestore first

In the Firebase console for the warehouse project, open **Firestore Database → Rules**. Preserve every existing rule and add the following specific match inside the existing `match /databases/{database}/documents { ... }` block:

```text
match /attendanceRecords/{recordId} {
  allow read, write: if request.auth != null
    && request.auth.uid == "INfIWLQPeBPpPbhQW1DKnkJv3Wr2";
}
```

IMPORTANT: Firestore rules are additive. If any overlapping rule (including a recursive wildcard such as `match /{document=**}`) permits other accounts to read or write this collection, adding the match above does **not** restrict it. Narrow any such rule before proceeding, without disrupting existing collections. Do not replace the entire live ruleset with this snippet.

Verify against the complete ruleset:
- The individual administrator UID can read, list, create, update and delete attendance documents.
- A different authenticated UID cannot read, list, create, update or delete attendance documents.
- An unauthenticated user cannot do any of those operations.
- Existing warehouse collections still have their intended permissions.

Use the Rules Playground or Firebase emulator with dummy data; do not put genuine employee absence data into an insecure or untested collection. Ensure the admin account is private, not shared with general users or shared tablets. Consider data retention and access arrangements with your workplace before enabling.

## 2. Enable the feature

After the above tests pass and the live rules are published, change `const STORAGE_ENABLED = false;` to `const STORAGE_ENABLED = true;` within the attendance module in `index.html`. Commit and publish. Do not enable until security is confirmed.

## 3. Workflow

- Select a staff member from the existing list, enter the actual missed shift dates and the reason.
- Record calling-in procedure as Yes, No, Partially or Not confirmed. Optional call time and brief notes.
- Leave return date blank for an ongoing absence, then edit the same episode when further shifts are missed or the employee returns.
- Select whether the episode counts towards the Bradford Factor. Sickness defaults to inclusion; other reasons default to exclusion. Review inclusions using company policy and individual circumstances.
- The rolling 52-week report uses the selected as-of date and counts only included missed shifts falling within that window, with one episode counted per eligible record.
- Calling-in issues are reported independently (No or Partially). History can show all records, including excluded absences.
- The score is a review indicator, not an automatic disciplinary decision.

The new collection is separate from existing staff and performance data; staff links use the stable staff document ID. Keep notes minimal and use a private manager login. Records are fetched directly from the server; this feature does not write attendance data to localStorage. Live database access and permissions must be verified before use.
