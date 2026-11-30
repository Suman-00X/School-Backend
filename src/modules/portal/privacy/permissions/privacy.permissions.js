import { definePermissions } from "../../../../common/auth/authorize.middleware.js";
import { ALL_ROLES, ROLES } from "../../../../common/auth/roles.js";

/* Everyone's own privacy page; families' consents for their children */
export const PORTAL_PRIVACY_PERMISSIONS = definePermissions("portal.privacy", {
  read: { roles: ALL_ROLES, selfService: true, label: "See the privacy notice and my privacy page" },
  acknowledge: { roles: ALL_ROLES, selfService: true, label: "Acknowledge the privacy notice" },
  readConsents: { roles: [ROLES.PARENT, ROLES.STUDENT], selfService: true, label: "See a child's consents" },
  changeConsents: { roles: [ROLES.PARENT], selfService: true, label: "Give or withdraw a consent for my child" },
  readData: { roles: ALL_ROLES, selfService: true, label: "See and download the data held about me" },
  readChildData: {
    roles: [ROLES.PARENT, ROLES.STUDENT],
    selfService: true,
    label: "See and download the data held about my child"
  },
  request: { roles: ALL_ROLES, selfService: true, label: "Ask the school to correct, explain or erase my data" }
});
