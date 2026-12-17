/**
 * Role names as stored in the Role table.
 *
 * Roles are rows created at deploy time, so their ids depend on insertion
 * order. Authorization decisions must key on the name, never on the id.
 */
export const ROLE_NAMES = {
  CUSTOMER: 'CUSTOMER',
  EMPLOYEE: 'EMPLOYEE',
  BRANCH_MANAGER: 'BRANCH_MANAGER',
  MULTI_BRANCH_MANAGER: 'MULTI_BRANCH_MANAGER',
  COMPANY_OWNER: 'COMPANY_OWNER',
} as const;

/** The only role that reads data across every branch without a branch assignment. */
export const COMPANY_WIDE_ROLE: string = ROLE_NAMES.COMPANY_OWNER;

/** Roles allowed to read the user directory. */
export const USER_MANAGEMENT_ROLES: readonly string[] = [
  ROLE_NAMES.BRANCH_MANAGER,
  ROLE_NAMES.MULTI_BRANCH_MANAGER,
  ROLE_NAMES.COMPANY_OWNER,
];
