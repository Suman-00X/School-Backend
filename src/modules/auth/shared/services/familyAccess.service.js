import { consentService } from "../../../privacy/consents/index.js";
import { privacySettingsService } from "../../../privacy/settings/index.js";
import { studentService } from "../../../users/students/index.js";

/* May a student sign in themselves (AUD-013, PRIV-011)? Young children are followed through a
   parent's account only. In order:
   1. the student's own setting: NONE (never) or ALLOWED (always); CLASS follows
   2. the current class's setting (classes.student_login; no current class: allowed)
   3. the parents: a refused or withdrawn consent STUDENT_LOGIN stops it; with the school's
      studentLoginNeedsConsent, it must have been given.
   Accounts of other roles are not concerned. */
export const NO_STUDENT_LOGIN =
  "Students of this class do not have their own sign-in: a parent follows them through the parent's account.";

const REASONS = {
  STUDENT: "This student does not have their own sign-in: a parent follows them through the parent's account.",
  CLASS: NO_STUDENT_LOGIN,
  CONSENT_REFUSED: "The student's parents turned off the student's own sign-in.",
  CONSENT_MISSING: "The student's own sign-in needs a parent's consent first (Privacy: The child's own sign-in)."
};

export const familyAccess = {
  /* users (any roles) -> Map userId -> { allowed, reason } for the student accounts among them */
  studentLogins: async (ctx, accounts) => {
    const studentUsers = accounts.filter(account => account.role === "STUDENT").map(account => account.id);
    const result = new Map();
    if (!studentUsers.length) return result;
    const settings = await studentService.loginSettings(ctx, studentUsers);
    const consents = await consentService.statuses(
      ctx,
      settings.map(s => s.studentId)
    );
    const { studentLoginNeedsConsent } = await privacySettingsService.options(ctx.tenantId);
    for (const { userId, studentId, mode, classAllows } of settings) {
      const consent = consents.get(studentId)?.STUDENT_LOGIN ?? "NOT_RECORDED";
      let reason = null;
      if (mode === "NONE") reason = "STUDENT";
      else if (mode === "CLASS" && classAllows === false) reason = "CLASS";
      if (!reason && (consent === "REFUSED" || consent === "WITHDRAWN")) reason = "CONSENT_REFUSED";
      if (!reason && studentLoginNeedsConsent && consent !== "GIVEN") reason = "CONSENT_MISSING";
      result.set(userId, { allowed: !reason, reason: reason && REASONS[reason], code: reason });
    }
    return result;
  },

  /* One account -> { allowed, reason } (allowed for every role but a blocked student) */
  canSignIn: async (ctx, account) => {
    if (account?.role !== "STUDENT") return { allowed: true, reason: null };
    return (await familyAccess.studentLogins(ctx, [account])).get(account.id) ?? { allowed: true, reason: null };
  }
};
