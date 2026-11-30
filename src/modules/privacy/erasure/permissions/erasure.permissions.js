import { definePermissions } from "../../../../common/auth/authorize.middleware.js";
import { ROLES } from "../../../../common/auth/roles.js";

/* Erasure is the school administrator's alone: never a module owner's or an operator's */
export const ERASURE_PERMISSIONS = definePermissions("privacy.erasures", {
  read: { roles: [ROLES.ADMIN], adminOnly: true, label: "View erasures and statutory records" },
  erase: { roles: [ROLES.ADMIN], adminOnly: true, label: "Erase a person's data" }
});
