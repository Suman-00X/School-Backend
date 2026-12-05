import { definePermissions } from "../../../../common/auth/authorize.middleware.js";
import { TRANSPORT_MANAGERS, TRANSPORT_READERS } from "../../shared/constants/transport.permissions.js";

export const FEE_SLAB_PERMISSIONS = definePermissions("transport.feeSlabs", {
  manage: { roles: TRANSPORT_MANAGERS, label: "Add, edit and remove transport fee slabs" },
  read: { roles: TRANSPORT_READERS, label: "View transport fee slabs" }
});
