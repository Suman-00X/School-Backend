import env from "../../../../common/config/env.config.js";
import { plural } from "../../../../common/utils/format.util.js";

/* Links point at the web app, which posts the token back to /auth/password-resets. The token
   is in the fragment (#token=), which browsers never send to a server, so it stays out of
   access logs and proxies; the page also removes it from the address bar and history as it
   opens (AUD-125). Links sent before used ?token=, which the page still accepts. */
const link = (path, token, schoolCode) =>
  `${env.webAppUrl.replace(/\/$/, "")}/${path}?school=${encodeURIComponent(schoolCode)}#token=${encodeURIComponent(token)}`;

export const authEmails = {
  invite: ({ user, school, token, hours }) => ({
    to: user.email,
    subject: `Your ${school.name} account`,
    text: [
      `Hello ${user.firstName},`,
      "",
      `${school.name} has created an account for you. Set your password to sign in:`,
      link("set-password", token, school.code),
      "",
      `School code: ${school.code}`,
      `Email: ${user.email}`,
      "",
      `This link works once and expires in ${Math.round(hours / 24)} days.`
    ].join("\n")
  }),

  reset: ({ user, school, token, hours }) => ({
    to: user.email,
    subject: `Reset your ${school.name} password`,
    text: [
      `Hello ${user.firstName},`,
      "",
      `We received a request to reset your ${school.name} password. Choose a new one here:`,
      link("reset-password", token, school.code),
      "",
      `School: ${school.name} (${school.code})`,
      `Email: ${user.email}`,
      "",
      `This link works once and expires in ${plural(hours, "hour")}. If you did not ask for this, ignore this email; your password stays the same.`
    ].join("\n")
  }),
  emailChanged: ({ user, school, oldEmail, newEmail }) => ({
    to: oldEmail,
    subject: `The email on your ${school.name} account was changed`,
    text: [
      `Hello ${user.firstName},`,
      "",
      `The sign-in email of your ${school.name} account was changed from ${oldEmail} to ${newEmail}, and every device was signed out.`,
      "If you did not ask the school for this, contact the school office right away."
    ].join("\n")
  })
};
