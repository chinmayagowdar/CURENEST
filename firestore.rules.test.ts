/**
 * CureNest Firestore Security Rules Test Cases (Reference Suite)
 * Run with @firebase/rules-unit-testing against the Firebase Emulator Suite:
 *
 *   firebase emulators:exec --only firestore "npx vitest run firestore.rules.test.ts"
 *
 * Manual verification checklist in Firebase Console -> Firestore -> Rules Playground:
 *  1. Unauthenticated GET /members/userA -> DENY
 *  2. userB GET /members/userA/private/profile -> DENY (owner only)
 *  3. userB GET /members/userA/settings/preferences -> DENY (owner only)
 *  4. userB CREATE /members/userA/records/manual_1 -> DENY (viewers can never write)
 *  5. userB (viewers.userB.categories.heart=true, sleep=false) GET /members/userA/records/hr_1 -> ALLOW
 *  6. userB (heart=true, sleep=false) GET /members/userA/records/sleep_1 -> DENY
 *  7. userB (heart=true, medical_records=false) GET /members/userA/medicalRecords/med_1 -> DENY
 *  8. userB (medical_records=true) GET soft-deleted medicalRecord (deleted=true) -> DENY
 *  9. userB (heart=true, alerts=false) GET /members/userA/alerts/a1 -> DENY
 * 10. userB (heart=true, alerts=true) GET /members/userA/alerts/a1 (category='heart') -> ALLOW
 * 11. userA CREATE healthRecord with shadow field { isAdmin: true } -> DENY
 * 12. userA CREATE healthRecord with ownerId='userB' -> DENY
 * 13. userA CREATE healthRecord with 150-char document ID -> DENY
 * 14. Unverified token (email_verified: false) CREATE /members/userA/records/manual_2 -> DENY
 * 15. userC (not toEmail) UPDATE /invites/inv_1 status='accepted' -> DENY
 * 16. userA CREATE /members/userA/records/dup with unit='invalid' -> DENY
 */

export const CURENEST_RULE_ASSERTIONS = [
  'Owner can read/write own private profile, settings, records, medical records, medications, and alerts',
  'Viewer cannot read private profile, settings, medications, medicationLogs, auditLog, or deviceHistory',
  'Viewer can read ONLY record categories explicitly enabled in members/{uid}.viewers[viewerUid].categories',
  'Viewer can NEVER create, update, or delete any document inside another member tree',
  'Medical records require separate medical_records permission and hide soft-deleted records',
  'Alerts require BOTH alerts permission and the matching metric category permission',
  'Shadow fields, ownerId mismatches, invalid IDs, invalid units, and unverified emails are all rejected',
  'Invites can only be read by sender or matching verified recipient email, and only sender can revoke'
];
