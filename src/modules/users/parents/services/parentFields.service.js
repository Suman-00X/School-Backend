import { hasPermission } from "../../../../common/auth/grants.js";
import { omitFields } from "../../shared/utils/fields.util.js";
import { PARENT_PERMISSIONS } from "../permissions/parent.permissions.js";

/* What a parent record shows to whom (AR-C2A-1): name, code and contact for whoever may read
   it; occupation, annual income and notes only with users.parents.readSensitive */
export const PARENT_SENSITIVE_FIELDS = ["occupation", "annualIncome", "description"];

export const parentFields = {
  accessOf: async ctx => ({ sensitive: await hasPermission(ctx, PARENT_PERMISSIONS.readSensitive) }),

  view: (parent, { sensitive }) => (sensitive || !parent ? parent : omitFields(parent, PARENT_SENSITIVE_FIELDS))
};
