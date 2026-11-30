import { accountService } from "../../../users/accounts/index.js";

const fullName = user => [user.firstName, user.lastName].filter(Boolean).join(" ");

/* Who did something, by name: withUserNames(ctx, rows, ["receivedBy"]) gives each row
   receivedByName ("Ada Admin"; null when the id is unset). One lookup for all the rows;
   people whose accounts were deactivated keep their names. */
export const withUserNames = async (ctx, rows, fields) => {
  const ids = [...new Set(rows.flatMap(row => fields.map(field => row[field])).filter(Boolean))];
  const names = new Map((await accountService.findAnyByIds(ctx, ids)).map(user => [user.id, fullName(user)]));
  return rows.map(row => ({
    ...row,
    ...Object.fromEntries(fields.map(field => [`${field}Name`, names.get(row[field]) ?? null]))
  }));
};

export const withUserName = async (ctx, row, fields) => (await withUserNames(ctx, [row], fields))[0];
