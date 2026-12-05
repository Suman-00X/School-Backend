/* administration/access: the permission catalogue, module owners and school-defined operator roles */
/* The grants resolver, registered with the framework in src/routes.js */
export { accessGrants } from "./services/grants.service.js";
export { rolePolicyService } from "./services/rolePolicy.service.js";
export { accessService } from "./services/userAccess.service.js";
