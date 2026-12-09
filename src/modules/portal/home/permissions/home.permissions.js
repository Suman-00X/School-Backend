import { definePermissions } from "../../../../common/auth/authorize.middleware.js";
import { ALL_ROLES } from "../../../../common/auth/roles.js";

/* Everyone may ask; each count is answered only with the permission of the list it counts */
export const HOME_PERMISSIONS = definePermissions("portal.home", {
  counts: { roles: ALL_ROLES, selfService: true, label: "See the counts on the home page" }
});
