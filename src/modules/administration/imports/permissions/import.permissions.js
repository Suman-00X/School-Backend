import { definePermissions } from "../../../../common/auth/authorize.middleware.js";
import { ROLE_GROUPS, ROLES } from "../../../../common/auth/roles.js";

/* Everyone who may run some kind of import */
const IMPORTERS = [...ROLE_GROUPS.OFFICE, ROLES.ACCOUNTANT, ROLES.LIBRARIAN, ROLES.INVENTORY_MANAGER];

/* Who may run which import (AUD-031). Uploading checks the kind's permission on its route;
   one import's own routes (mapping, dry run, start, delete) need `run`, and the service
   checks the permission of the import's kind as well. */
export const IMPORT_PERMISSIONS = definePermissions("administration.imports", {
  create: { roles: ROLE_GROUPS.OFFICE, label: "Import students" },
  read: { roles: IMPORTERS, label: "View imports" },
  run: { roles: IMPORTERS, label: "Map, check and start imports" },
  staff: { roles: [ROLES.ADMIN], label: "Import teachers and staff" },
  finance: { roles: [ROLES.ADMIN, ROLES.ACCOUNTANT], label: "Import opening fee balances and past payments" },
  library: { roles: [ROLES.ADMIN, ROLES.LIBRARIAN], label: "Import library books and copies" },
  inventory: { roles: [ROLES.ADMIN, ROLES.INVENTORY_MANAGER], label: "Import stock items with their opening stock" }
});

/* The permission behind each kind of import (a definition's `permission`) */
export const IMPORT_TYPE_PERMISSIONS = {
  students: IMPORT_PERMISSIONS.create,
  staff: IMPORT_PERMISSIONS.staff,
  finance: IMPORT_PERMISSIONS.finance,
  library: IMPORT_PERMISSIONS.library,
  inventory: IMPORT_PERMISSIONS.inventory
};
