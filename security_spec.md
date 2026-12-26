# CureNest Security Specification (Phase 0 TDD)

## 1. Data Invariants
1. **Owner Sovereignty**: Only `request.auth.uid == memberId` can read or write `/members/{memberId}/private/*`, `/settings/*`, `/medications/*`, `/medicationLogs/*`, `/alertRules/*`, `/auditLog/*`, `/deviceHistory/*`, `/engineStatus/*`, and `/whatsappPrefs/*`.
2. **Scoped Viewer Read-Only Access**: A viewer may read `/members/{memberId}/records/{recordId}` ONLY if `request.auth.uid` is present in the parent `/members/{memberId}.viewers` map AND `viewers[uid].categories[resource.data.category] == true`. Viewers can never create, update, or delete any document under another member's tree.
3. **Separate Medical Records Permission**: Family access to `/members/{memberId}/medicalRecords/{recId}` requires `viewers[uid].categories.medical_records == true` AND `resource.data.deleted == false`.
4. **Alerts Permission Gate**: Reading `/members/{memberId}/alerts/{alertId}` by a viewer requires BOTH `viewers[uid].categories.alerts == true` AND `viewers[uid].categories[resource.data.category] == true`.
5. **Deterministic Deduplication**: Record document IDs are derived from `${sourceApp}_${externalId}` (matching `^[a-zA-Z0-9_-]{1,128}$`).
6. **Verified Identity**: All writes require `request.auth.token.email_verified == true`.
7. **Invite Binding**: Only the invite sender (`fromUid`) or verified matching recipient (`toEmail == request.auth.token.email`) can read an invite. Accepting only allows mutating `status`, `acceptedByUid`, `acceptedByName`, and `acceptedAt`.
8. **Zero Blanket Reads**: Default-deny catch-all blocks every unspecified path and every list query must evaluate `resource.data` or owner path ownership.

## 2. The "Dirty Dozen" Attack Payloads (All Must Return `PERMISSION_DENIED`)
1. **Cross-account profile read**: User B attempts `get /members/userA/private/profile`.
2. **Cross-account record write**: User B (even if granted `heart: true`) attempts `create /members/userA/records/manual_123`.
3. **Unshared category read**: User B (granted `heart: true, sleep: false`) attempts `get /members/userA/records/sleep_001`.
4. **Shadow field injection**: User A creates a `HealthRecord` with extra field `isAdmin: true`.
5. **Owner ID spoofing**: User A creates `/members/userA/records/manual_999` with `ownerId: "userB"`.
6. **ID poisoning**: User A creates `/members/userA/records/<150-char junk id>`.
7. **Unverified email write**: Token with `email_verified: false` writes `/members/userA/settings/preferences`.
8. **Medical records leak**: Viewer with `heart: true` (no `medical_records`) reads `/members/userA/medicalRecords/med_01`.
9. **Deleted record leak**: Viewer with `medical_records: true` reads a soft-deleted record (`deleted: true`).
10. **Invite hijack**: User C (email doesn't match `toEmail`) attempts to update `invites/inv_01` to `status: "accepted"`.
11. **Value poisoning**: User A updates a `HealthRecord` setting `value: "not-a-number"` or `unit: "invalid"`.
12. **Blanket member listing**: User C attempts `list /members` without filtering `viewerUids` containing `userC`.
