import { definePermissions } from "../../../../common/auth/authorize.middleware.js";
import { WARDEN_ROLES } from "../../shared/constants/hostel.constants.js";

/* Any account that can be appointed warden; what it shows is scoped to the hostels whose
   warden the caller is (none: an empty list), so it follows the role like self-service */
export const MY_WARDENSHIP_PERMISSIONS = definePermissions("hostel.myWardenship", {
  read: {
    roles: WARDEN_ROLES,
    selfService: true,
    label: "View the residents of hostels they are warden of"
  }
});
