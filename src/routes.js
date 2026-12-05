import { createRouter } from "./common/http/router.js";
import { authenticate } from "./common/auth/authenticate.middleware.js";
import { userRateLimit } from "./common/http/security.js";
import { auditTrail, registerAuditActor } from "./common/audit/audit.middleware.js";
import { registerAuditRetention } from "./common/audit/auditLog.model.js";
import { tenantContext } from "./common/tenancy/tenantContext.middleware.js";
import { registerGrantsResolver, registerRolePolicyResolver } from "./common/auth/grants.js";
import { registerModuleResolver } from "./common/tenancy/moduleSwitches.js";
import { registerAccountStateResolver } from "./common/auth/accountState.js";
import { registerHandover } from "./common/handover/handovers.js";
import usersModule from "./modules/users/index.js";
import academicsModule from "./modules/academics/index.js";
import portalModule from "./modules/portal/index.js";
import administrationModule from "./modules/administration/index.js";
import financeModule from "./modules/finance/index.js";
import communicationModule from "./modules/communication/index.js";
import reportsModule from "./modules/reports/index.js";
import filesModule from "./modules/files/index.js";
import hostelModule from "./modules/hostel/index.js";
import libraryModule from "./modules/library/index.js";
import hrModule from "./modules/hr/index.js";
import transportModule from "./modules/transport/index.js";
import inventoryModule from "./modules/inventory/index.js";
import helpdeskModule from "./modules/helpdesk/index.js";
import privacyModule from "./modules/privacy/index.js";
import platformModule, { moduleOfPermission } from "./modules/platform/index.js";
import { authRoutes, publicAuthRoutes, sessionService } from "./modules/auth/index.js";
import { paymentWebhookRoutes } from "./modules/finance/payments/index.js";
import { messagingWebhookRoutes } from "./modules/communication/messaging/index.js";
import { accessGrants, rolePolicyService } from "./modules/administration/access/index.js";
import { accountService } from "./modules/users/accounts/index.js";
import { wardenHandover } from "./modules/hostel/hostels/index.js";
import { privacySettingsService } from "./modules/privacy/settings/index.js";
import agentToolRoutes from "./common/agent-tools/agentTools.routes.js";
import mcpRoutes from "./common/agent-tools/mcp.routes.js";
/* Registers every module's agent tools */
import "./agentTools.js";

/* authorize() also honours operator roles and module ownership (administration/access) */
registerGrantsResolver(accessGrants.resolve);
/* ...and the school's role policies (what it took from or added to a built-in role) */
registerRolePolicyResolver(rolePolicyService.resolve);

/* A school uses only the modules switched on for it (platform onboarding) */
registerModuleResolver(moduleOfPermission);

/* Handovers (administration/access) also pass on the records a person is responsible for */
registerHandover("hostel", wardenHandover);

/* Every authenticated request checks the account (status, role) and, when the shared cache
   is down, the session itself (common/auth/accountState.js) */
registerAccountStateResolver({
  account: (ctx, userId) => accountService.liveState(ctx, userId),
  sessionLive: (ctx, sessionId) => sessionService.isLive(ctx, sessionId)
});

/* Audit entries keep a snapshot of who acted */
registerAuditActor(ctx => accountService.actorOf(ctx, ctx.userId));

/* ...and are kept for the school's audit retention (privacy settings) */
registerAuditRetention(tenantId => privacySettingsService.retentionDays(tenantId, "auditLog"));

/* API v1, mounted at /api/v1. Every route needs a valid token,
   and every successful write is recorded in the audit trail. */
const v1 = createRouter();

/* Public endpoints (no token): verified by other means, e.g. webhook signatures */
v1.use("/public/payments", paymentWebhookRoutes);
v1.use("/public/messaging", messagingWebhookRoutes);
v1.use("/auth", publicAuthRoutes);
/* The onboarding portal: operator tokens, not school tokens (see modules/platform) */
v1.use("/platform", platformModule);

v1.use(authenticate);
/* Signed-in requests are counted per school and user, not per IP (AUD-008) */
v1.use(userRateLimit());
/* Database per school: everything below runs in the signed-in user's school databases */
v1.use(tenantContext);
v1.use(auditTrail);

v1.use("/auth", authRoutes);
v1.use("/users", usersModule);
v1.use("/academics", academicsModule);
v1.use("/me", portalModule);
v1.use("/administration", administrationModule);
v1.use("/finance", financeModule);
v1.use("/communication", communicationModule);
v1.use("/reports", reportsModule);
v1.use("/files", filesModule);
v1.use("/hostel", hostelModule);
v1.use("/library", libraryModule);
v1.use("/hr", hrModule);
v1.use("/transport", transportModule);
v1.use("/inventory", inventoryModule);
v1.use("/helpdesk", helpdeskModule);
v1.use("/privacy", privacyModule);

/* AI agents: the modules' tools over REST and MCP, as the signed-in user */
v1.use("/agent-tools", agentToolRoutes);
v1.use("/mcp", mcpRoutes);

export default v1;
