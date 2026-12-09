/* Every role a user account can have */
export const ROLES = Object.freeze({
  ADMIN: "ADMIN",
  PRINCIPAL: "PRINCIPAL",
  ACCOUNTANT: "ACCOUNTANT",
  STAFF: "STAFF",
  /* Module administrators for the non-academic modules */
  HR_MANAGER: "HR_MANAGER",
  LIBRARIAN: "LIBRARIAN",
  TRANSPORT_MANAGER: "TRANSPORT_MANAGER",
  HOSTEL_MANAGER: "HOSTEL_MANAGER",
  INVENTORY_MANAGER: "INVENTORY_MANAGER",
  HELPDESK_MANAGER: "HELPDESK_MANAGER",
  TEACHER: "TEACHER",
  STUDENT: "STUDENT",
  PARENT: "PARENT"
});

export const ALL_ROLES = Object.values(ROLES);

/* A role in words, as the app writes it (exports, P6) */
export const ROLE_LABELS = Object.freeze({
  ADMIN: "Admin",
  PRINCIPAL: "Principal",
  ACCOUNTANT: "Accountant",
  STAFF: "Office staff",
  HR_MANAGER: "HR manager",
  LIBRARIAN: "Librarian",
  TRANSPORT_MANAGER: "Transport manager",
  HOSTEL_MANAGER: "Hostel manager",
  INVENTORY_MANAGER: "Inventory manager",
  HELPDESK_MANAGER: "Helpdesk manager",
  TEACHER: "Teacher",
  STUDENT: "Student",
  PARENT: "Parent"
});

const MODULE_MANAGERS = [
  ROLES.HR_MANAGER,
  ROLES.LIBRARIAN,
  ROLES.TRANSPORT_MANAGER,
  ROLES.HOSTEL_MANAGER,
  ROLES.INVENTORY_MANAGER,
  ROLES.HELPDESK_MANAGER
];

/* Convenience groups for permission lists */
export const ROLE_GROUPS = Object.freeze({
  /* Privileged, non-teaching accounts (users/staff) */
  STAFF_ROLES: [ROLES.ADMIN, ROLES.PRINCIPAL, ROLES.ACCOUNTANT, ROLES.STAFF, ...MODULE_MANAGERS],
  MANAGEMENT: [ROLES.ADMIN, ROLES.PRINCIPAL],
  OFFICE: [ROLES.ADMIN, ROLES.STAFF],
  /* The administrator of each non-academic module */
  MODULE_MANAGERS,
  ALL_EMPLOYEES: [ROLES.ADMIN, ROLES.PRINCIPAL, ROLES.ACCOUNTANT, ROLES.STAFF, ...MODULE_MANAGERS, ROLES.TEACHER]
});
